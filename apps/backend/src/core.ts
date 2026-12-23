// ============================================================
// Chlenix Backend API — Main Entry Point
// Node.js 22 + Hono + Prisma + PostgreSQL
// Все данные приложения хранятся в серверной БД PostgreSQL.
// ============================================================

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { z } from 'zod';

// ============================================================
// Типы
// ============================================================
export type Env = {
  Variables: {
    user: {
      userId: string;
      email: string;
      role: string;
      fullName: string;
      organizationId: string | null;
    };
  };
};

// ============================================================
// Инициализация
// ============================================================
export const app = new Hono<Env>();
export const prisma = new PrismaClient();

// Структурированное операционное логирование
export const log = {
  info: (msg: string) => console.info(`[${new Date().toISOString()}] INFO  ${msg}`),
  warn: (msg: string, err?: unknown) => console.warn(`[${new Date().toISOString()}] WARN  ${msg}`, err ?? ''),
  error: (msg: string, err?: unknown) => console.error(`[${new Date().toISOString()}] ERROR ${msg}`, err ?? ''),
};

export const JWT_SECRET_RAW = process.env.JWT_SECRET;
if (!JWT_SECRET_RAW && process.env.NODE_ENV === 'production') {
  console.error('Ошибка запуска: в production обязателен JWT_SECRET.');
  console.error('   Задайте его в .env (генерация: openssl rand -base64 48).');
  process.exit(1);
}
export const JWT_SECRET = new TextEncoder().encode(JWT_SECRET_RAW || 'dev_only_secret_do_not_use_in_production');
export const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
// CORS: '*' (по умолчанию) либо список точных origins через запятую.
// Запросы идут через nginx с тем же origin, что и фронтенд, поэтому
// значение по умолчанию безопасно для same-site депоя за прокси.
export const CORS_ORIGIN_RAW = process.env.CORS_ORIGIN || '*';
export const corsOrigins = CORS_ORIGIN_RAW.split(',').map((s) => s.trim()).filter(Boolean);

// ============================================================
// Middleware
// ============================================================
app.use('*', logger());
app.use('/api/*', cors({
  origin: corsOrigins.includes('*') ? '*' : corsOrigins,
  credentials: !corsOrigins.includes('*'),
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

// Глобальный обработчик необработанных reject'ов: Node.js >=15 завершает
// процесс по умолчанию — это приводило к рестартам backend и «плавающим»
// 502 Bad Gateway на /api/auth/register. Логируем и живём дальше.
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection (process kept alive)', reason);
});
process.on('uncaughtException', (err) => {
  log.error('Uncaught exception (process kept alive)', err);
});

// Ошибка с HTTP-статусом для маршрутов (по умолчанию onError отдаёт 500,
// но отдельные места хотят вернуть понятный клиенту код и текст).
export class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

// Единая обработка ошибок (не отдаём внутренние детали клиенту)
app.onError((err, c) => {
  log.error('Unhandled error', err);
  if (err instanceof HttpError) {
    return c.json({ error: err.message }, err.status as any);
  }
  return c.json({ error: 'Внутренняя ошибка сервера' }, 500);
});

// Middleware для аутентификации
export const authMiddleware = async (c: any, next: any) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  try {
    const token = authHeader.split(' ')[1];
    const { payload } = await jwtVerify(token, JWT_SECRET);
    // Принудительный разлогин при переносе в другую организацию: токен несёт
    // версию (tv), актуальная версия хранится в БД. Если пользователь был
    // перемещён администратором (или исключён из организации) — tv не совпадёт,
    // все старые сессии гаснут, и при следующем входе он попадёт в новую организацию.
    const tv = Number((payload as any).tv ?? 0);
    const account = await prisma.user.findUnique({
      where: { id: (payload as any).userId },
      select: { tokenVersion: true, isActive: true, organizationId: true },
    });
    if (!account) {
      return c.json({ error: 'Сессия недействительна. Войдите заново.' }, 401);
    }
    // Блокировка учётной записи гасит ВСЕ её сессии мгновенно (п.4): версия
    // токена поднимается при блокировке, поэтому здесь возвращаем понятную
    // причину, а не общее «Сессия недействительна».
    if (!account.isActive) {
      return c.json({ error: 'Ваша учётная запись заблокирована. Обратитесь к администратору.' }, 401);
    }
    if (account.tokenVersion !== tv) {
      return c.json({ error: 'Сессия недействительна. Войдите заново.' }, 401);
    }
    // Активная организация всегда берётся из БД — актуальная из последней сессии
    c.set('user', { ...(payload as any), organizationId: account.organizationId ?? null });
    await next();
  } catch {
    return c.json({ error: 'Invalid token' }, 401);
  }
};

// ============================================================
// Роли и матрица прав (синхронизировано с UI: src/store/authStore.tsx)
// ============================================================
export const ALL_ROLES = ['admin', 'hr_specialist', 'sysadmin', 'materially_responsible', 'viewer'] as const;
type AppRole = (typeof ALL_ROLES)[number];

// Middleware для проверки роли
export const requireRole = (roles: string[]) => {
  return async (c: any, next: any) => {
    const user = c.get('user');
    if (!user || !roles.includes(user.role)) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    await next();
  };
};

/** Все роли, кроме «Пользователь» (viewer) — т.е. любые права на запись. */
export const EDITOR_ROLES = ALL_ROLES.filter((r) => r !== 'viewer');
/** Право создавать организации: администратор системы и специалист по кадрам. */
export const ORG_CREATE_ROLES: string[] = ['admin', 'hr_specialist'];
/** Полное управление сотрудниками (CRUD): admin + HR. */
export const EMPLOYEE_MANAGE_ROLES: string[] = ['admin', 'hr_specialist'];
/** Право менять активную организацию (switch-organization): admin + HR.
 *  Решение от 2026-11: МОЛ, системный администратор и пользователь — без такого права. */
export const ORG_SWITCH_ROLES: string[] = ['admin', 'hr_specialist'];
/** Редактирование карточек оборудования: admin + HR (МОЛ — только связка assign/unassign). */
export const EQUIPMENT_MANAGE_ROLES: string[] = ['admin', 'hr_specialist'];
/**
 * Создание нового оборудования: только admin (+ sysadmin — инфраструктурная
 * техника, см. isInfraEquipment). Решение от 2026-11: специалист по кадрам
 * оборудование НЕ добавляет (ни в «Оборудовании», ни где-либо ещё);
 * редактирование существующих карточек за HR сохранено.
 */
export const EQUIPMENT_CREATE_ROLES: string[] = ['admin'];
/**
 * Инфраструктурная техника (роль в виртуализации задана): её заводит системный
 * администратор (уточняя данные у МОЛ), поэтому sysadmin допущен к create/update
 * таких карточек. Обычное офисное оборудование (роль не задана) sysadmin
 * не создаёт и не правит — проверка isInfraEquipment в обработчиках /api/equipment.
 */
export const isInfraEquipment = (serverRole?: string | null) => Boolean(serverRole);
/** Связка «сотрудник ↔ оборудование»: admin, HR, МОЛ. */
export const ASSIGN_ROLES: string[] = ['admin', 'hr_specialist', 'materially_responsible'];
/** Серверные разделы (физические серверы / ВМ / платформы виртуализации): admin + системный администратор. */
export const SERVER_ROLES: string[] = ['admin', 'sysadmin'];

/** Роль пользователя из JWT-payload (c.get('user').role). */
export const roleOf = (c: any): string => c.get('user')?.role ?? '';

/**
 * Права на справочники (отделы/должности/филиалы/ЦОД/виды деятельности) по ролям:
 * - admin          — всё;
 * - hr_specialist  — отделы/должности/филиалы/виды деятельности (полностью), ЦОД — только просмотр;
 * - sysadmin       — ЦОД (полностью), остальные — только просмотр;
 * - остальные      — только просмотр.
 * Справочник «Виды деятельности» (activityType): создание/удаление/редактирование
 * разрешены только администратору и специалисту по кадрам (решение от 2026-11).
 * Внутренние справочники (customDirectory): создаются/редактируются/удаляются
 * только администратором (решение от 2026-11); остальные роли — только просмотр.
 */
export function canEditDirectory(role: string, model: string): boolean {
  if (role === 'admin') return true;
  // Внутренние справочники — эксклюзив администратора (иначе hr_specialist
  // получил бы их через ветку «всё кроме ЦОД» ниже).
  if (model === 'customDirectory') return false;
  if (role === 'hr_specialist') return model !== 'dataCenter';
  if (role === 'sysadmin') return model === 'dataCenter';
  return false;
}

// ============================================================
// Вспомогательные функции: аудит и история изменений
// ============================================================
type Ctx = { userId: string; fullName: string };

export async function writeAudit(ctx: Ctx, action: string, entityType: string, entityId: string | null, entityName: string | null, details: string, ipAddress?: string | null) {
  await prisma.auditLog.create({
    data: {
      userId: ctx.userId,
      userName: ctx.fullName,
      action: action as any,
      entityType,
      entityId,
      entityName,
      details,
      ipAddress: ipAddress ?? null,
    },
  });
}

const HISTORY_FIELD_LABELS: Record<string, string> = {
  name: 'наименование',
  hostname: 'hostname',
  os: 'ОС',
  type: 'тип',
  status: 'статус',
  cpuCores: 'CPU (ядер)',
  ramGB: 'RAM (ГБ)',
  diskGB: 'диск (ГБ)',
  serialNumber: 'серийный номер',
  inventoryNumber: 'инвентарный номер',
  brand: 'бренд',
  model: 'модель',
  condition: 'статус',
  defectNote: 'дефект/причина ограничений',
  category: 'категория',
  floor: 'этаж',
  room: 'кабинет',
  notes: 'примечания',
  firstName: 'имя',
  lastName: 'фамилия',
  middleName: 'отчество',
  email: 'email',
  workPhone: 'рабочий телефон',
  internalPhone: 'внутренний телефон',
  personalPhone: 'личный телефон',
  hireDate: 'дата приёма',
  isEmployed: 'статус работы',
  positionId: 'должность',
  departmentId: 'отдел',
  branchId: 'филиал',
  hostServerId: 'хост-сервер',
  serverRole: 'роль в виртуализации',
  hypervisorName: 'гипервизор',
  clusterName: 'кластер',
  hypervisorVersion: 'версия гипервизора',
  storageType: 'тип СХД',
  storageProtocol: 'протокол СХД',
  storageCapacityGB: 'объём СХД, ГБ',
  parentClusterId: 'кластер (родитель)',
  provisionedOn: 'назначенный хост',
  responsibleEmployeeId: 'ответственный (инфраструктура)',
  serviceResponsibleEmployeeId: 'ответственный (сервисы)',
  materiallyResponsibleEmployeeId: 'МОЛ (мат. ответственное лицо)',
  // Примечание: для оборудования branchId/dataCenterId объединяются в одну
  // запись «место размещения» (см. locationLabel в applyUpdate); здесь
  // остаются базовые подписи для остальных моделей (сотрудник, ЦОД и т.п.).
  owner: 'владелец/эксплуатирующая организация',
  birthDate: 'дата рождения',
  userId: 'привязанный пользователь',
  description: 'описание',
  address: 'адрес',
  shortName: 'краткое наименование',
  legalForm: 'ОКФ',
  inn: 'ИНН',
  kpp: 'КПП',
  ogrn: 'ОГРН',
  legalAddress: 'юридический адрес',
  actualAddress: 'фактический адрес',
  postalCode: 'почтовый индекс',
  city: 'город',
  phone: 'телефон',
  website: 'сайт',
  // Руководитель организации — выбор карточки сотрудника; в историю
  // изменений попадает как «руководитель» по денормализованному ФИО.
  directorEmployeeId: 'руководитель',
  directorName: 'руководитель',
  directorPosition: 'должность руководителя',
  bankName: 'банк',
  checkingAccount: 'расчётный счёт',
  correspondentAccount: 'корр. счёт',
  bik: 'БИК',
  taxSystem: 'система налогообложения',
  okved: 'ОКВЭД',
  isMain: 'является основным видом деятельности',
  employeeCount: 'штатная численность',
  foundedDate: 'дата основания',
  logo: 'логотип',
  avatar: 'аватар',
  fullName: 'ФИО',
  role: 'роль',
  isActive: 'активность',
  organizationId: 'организация',
  theme: 'тема оформления',
  password: 'пароль',
  version: 'версия',
  port: 'порт',
  macAddress: 'MAC-адрес',
  ipAddress: 'IP-адрес',
  isPublic: 'публичный IP',
  purchaseDate: 'дата покупки',
  writeOffDate: 'дата списания',
  dataCenterId: 'ЦОД',
  // Физические серверы (Equipment) и виртуальные машины (VirtualMachine):
  // без этих подписей diff молча пропускал поля (TRACKED_KEYS строится из ключей).
  locationType: 'тип размещения',
  vmClusterId: 'кластер (виртуальный)',
};

// Человекочитаемые переводы значений enum-полей (в базе значения хранятся по-английски).
const VALUE_TRANSLATIONS: Record<string, Record<string, string>> = {
  // Синхронно с enum Condition (prisma) и statusLabels на фронтенде
  // (src/utils/equipmentStatus.ts). Старые значения оставлены для чтения
  // истории, записанной до миграции 20261104_equipment_status_model.
  condition: {
    exploitation: 'эксплуатация',
    exploitation_restricted: 'эксплуатация с ограничениями',
    reserve: 'резерв',
    repair: 'ремонт',
    removed_from_register: 'снято с учета',
    lost_stolen: 'утерян/украдено',
    unfit: 'непригодно к эксплуатации',
    for_writeoff: 'для списания',
    new: 'новый',
    good: 'хорошее',
    satisfactory: 'удовлетворительное',
    needs_repair: 'требует ремонта',
    written_off: 'списано',
  },
  // Синхронно с enum EquipmentCategory.
  category: {
    computer: 'компьютер',
    monitor: 'монитор',
    peripheral: 'периферия',
    furniture: 'мебель',
    server: 'сервер',
    storage: 'СХД',
    virtual_machine: 'виртуальная машина',
    network: 'сетевое оборудование',
    phone: 'телефон',
    other: 'прочее',
  },
  // Роли в виртуализации (Equipment.serverRole / VirtualMachine.serverRole).
  serverRole: {
    hypervisor_host: 'хост гипервизора',
    storage: 'СХД',
    management_console: 'консоль управления',
    standalone: 'автономный сервер',
    cluster: 'кластер',
  },
  // Статус ВМ (enum VMStatus).
  status: {
    running: 'запущена',
    stopped: 'остановлена',
    maintenance: 'в обслуживании',
    decommissioned: 'выведена из эксплуатации',
  },
  // Тип ВМ (enum VMType).
  type: {
    virtual: 'виртуальная машина',
    container: 'контейнер',
    cloud: 'облачная',
  },
  // Роли пользователей системы — синхронно с enum Role и ROLE_LABELS фронтенда.
  role: {
    admin: 'Администратор',
    hr_specialist: 'Специалист по кадрам',
    sysadmin: 'Системный администратор',
    materially_responsible: 'Мат. ответственное лицо',
    viewer: 'Пользователь',
  },
  // Тема оформления профиля.
  theme: {
    light: 'светлая',
    dark: 'тёмная',
    system: 'системная',
  },
  // Тип СХД (Equipment.storageType).
  storageType: {
    san: 'SAN',
    nas: 'NAS',
    hci: 'HCI',
  },
  // Протокол СХД (Equipment.storageProtocol).
  storageProtocol: {
    iscsi: 'iSCSI',
    fc: 'Fibre Channel',
    fcoe: 'FCoE',
    nfs: 'NFS',
    smb: 'SMB',
    sas: 'SAS',
    nvmeof: 'NVMe-oF',
    vsan: 'vSAN',
    ceph: 'Ceph',
  },
  // Тип местоположения (Equipment.locationType).
  locationType: {
    branch: 'филиал',
    data_center: 'ЦОД',
  },
};

// Поля, где uuid может встречаться и вне реестра REF_FIELD_MODELS (например,
// «удалённый» филиал у сотрудника): в историю такие ID писать нельзя.
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function displayValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (v instanceof Date) return v.toISOString().split('T')[0];
  if (typeof v === 'string') {
    const tr = VALUE_TRANSLATIONS[key]?.[v];
    if (tr) return tr;
    // UUID никогда не пишем в историю как значение — только служебную пометку.
    if (UUID_RE.test(v)) return 'запись удалена';
  }
  return String(v);
}

// Вычисляет diff по белому списку отслеживаемых полей и пишет историю + аудит
export const TRACKED_KEYS = Object.keys(HISTORY_FIELD_LABELS);

// Ссылочные поля (внешние ключи): в историю пишем человекочитаемые значения —
// ФИО сотрудников, названия филиалов/ЦОД/отделов/должностей/организаций, а не uuid.
type RefModel = 'employee' | 'branch' | 'dataCenter' | 'department' | 'position' | 'organization' | 'equipment';
// Примечание: 'user' добавлен union-ом ниже, чтобы поддерживать userId в карточке сотрудника.
const REF_FIELD_MODELS: Record<string, RefModel | 'user' | (RefModel | 'user')[]> = {
  assignedToEmployeeId: 'employee',
  materiallyResponsibleEmployeeId: 'employee',
  responsibleEmployeeId: 'employee',
  serviceResponsibleEmployeeId: 'employee',
  branchId: 'branch',
  dataCenterId: 'dataCenter',
  departmentId: 'department',
  positionId: 'position',
  organizationId: 'organization',
  parentClusterId: 'equipment',
  hostServerId: 'equipment',
  // Привязка учётной записи в карточке сотрудника: пишем ФИО пользователя, а не uuid.
  userId: 'user',
};

// Краткая человекочитаемая подпись записи по имени модели справочника.
export async function refDisplayName(model: RefModel | 'user', id: string): Promise<string | null> {
  const rec: any = await (prisma as any)[model].findUnique({ where: { id } });
  if (!rec) return null;
  if (model === 'employee') {
    const fio = [rec.lastName, rec.firstName, rec.middleName].filter(Boolean).join(' ');
    return fio || rec.name || 'сотрудник (удалён)';
  }
  if (model === 'user') return rec.fullName || 'пользователь (без имени)';
  if (model === 'equipment') return rec.name || 'оборудование (без имени)';
  return rec.name || rec.shortName || null;
}

export async function historyDisplayValue(key: string, value: any): Promise<string> {
  if (value === null || value === undefined || value === '') return '—';
  const models = REF_FIELD_MODELS[key];
  if (models && typeof value === 'string' && UUID_RE.test(value)) {
    for (const model of Array.isArray(models) ? models : [models]) {
      try {
        const name = await refDisplayName(model, value);
        if (name) return name;
      } catch { /* запись недоступна — пробуем следующего кандидата */ }
    }
    return 'запись удалена';
  }
  return displayValue(key, value);
}

// Человекочитаемое «место размещения» оборудования: филиал ИЛИ ЦОД одной
// строкой («филиал: Северный», «ЦОД: Москва-1»), иначе история показывала бы
// два отдельных изменения с «—» и название без указания типа.
export async function locationLabel(oldObj: Record<string, any>, newObj: Record<string, any>): Promise<string | null> {
  const resolve = async (obj: Record<string, any>): Promise<string> => {
    if (obj.dataCenterId) {
      const name = await historyDisplayValue('dataCenterId', obj.dataCenterId);
      return `ЦОД: ${name}`;
    }
    if (obj.branchId) {
      const name = await historyDisplayValue('branchId', obj.branchId);
      return `филиал: ${name}`;
    }
    return '—';
  };
  const before = await resolve(oldObj);
  const after = await resolve(newObj);
  if (before === after) return null;
  return `${before} → ${after}`;
}

// Поля с бинарными/большими данными (data-URL аватара/логотипа): в историю
// пишем только факт изменения («Загружен/изменён/удалён аватар»), сами base64
// хеши в diff не попадают.
const MEDIA_FIELDS: Record<string, string> = {
  avatar: 'аватар',
  logo: 'логотип',
};

export async function applyUpdate(opts: {
  ctx: Ctx;
  ipAddress?: string | null;
  entityType: string;
  entityId: string;
  entityName: string;
  oldObj: Record<string, any>;
  newData: Record<string, any>;
  // Состав кластера «до/после» (списки id членов) — для записи изменений
  // состава в историю (кластер редактируется отдельным механизмом __members).
  clusterMembersBefore?: string[];
  clusterMembersAfter?: string[];
  // Дополнительно к diff по полям: готовые изменения (например, смена пароля,
  // значение которого не пишется в историю). Попадают в ту же группу batchId.
  extraChanges?: { field: string; oldValue: string; newValue: string; summary: string }[];
}) {
  // Все изменения одного сохранения группируются в одну запись истории:
  // «запись-заголовок» (краткий список затронутых полей) + детальные записи
  // «поле: было X → стало Y», объединённые общим batchId. Фронтенд
  // (HistoryLog) показывает заголовок, а детали раскрывает по клику.
  type ChangeItem = { field: string; oldValue: string; newValue: string; summary: string };
  const items: ChangeItem[] = [];
  // Краткая подпись для заголовка группы: до 30 символов, многострочные и
  // длинные значения («добавлен: …») сокращаются до первого слова/строки.
  const brief = (s: string) => {
    const firstLine = s.split('\n')[0].trim();
    const short = firstLine.split(' ')[0] || firstLine;
    const pick = short.length <= 24 ? short : firstLine;
    return pick.length > 30 ? pick.slice(0, 29) + '…' : pick;
  };
  const norm = (v: any) => {
    if (v instanceof Date) return v.toISOString();
    if (v === undefined || v === null || v === '') return '';
    return String(v);
  };
  // Добавляет изменение в группу (без записи в БД — всё запишем одним
  // батчем после обхода полей; сбой БД не должен отменять сохранение).
  const recordChange = (fieldName: string, oldValue: string, newValue: string) => {
    items.push({ field: fieldName, oldValue, newValue, summary: `${fieldName}: "${oldValue}" → "${newValue}"` });
  };
  if (opts.extraChanges?.length) items.push(...opts.extraChanges);
  for (const key of TRACKED_KEYS) {
    if (!(key in opts.newData)) continue;
    // «Место размещения» обрабатывается ниже одной объединённой записью
    // (филиал ИЛИ ЦОД), пропускаем его ключи в обычном diff.
    if (opts.entityType === 'equipment' && (key === 'branchId' || key === 'dataCenterId' || key === 'locationType')) continue;
    // Кластер ВМ определяется автоматически по хост-серверу (vmClusterId —
    // вычисляемое поле): отдельной записью в истории не нужен, изменение
    // размещения и так фиксируется строкой «хост-сервер».
    if (key === 'vmClusterId') continue;
    // locationType — производное от branchId/dataCenterId поле: отдельной
    // записью не нужен, размещение и так фиксируется строкой «место размещения».
    if (key === 'locationType') continue;
    const nv = opts.newData[key];
    // null означает «значение сброшено» и должно попадать в diff;
    // undefined — поле не передавалось, пропускаем.
    if (nv === undefined) continue;
    const ov = opts.oldObj[key];

    // Унификация типов перед сравнением: числа из БД (Int/Float) приходят как
    // number, а из формы строками ('16'), null и '' — одно и то же «пустое»
    // значение. Без этого изменения числовых полей (этаж, кабинет, RAM…)
    // молча терялись: сравнение строк считало их «равными».
    const coerce = (v: any): any => {
      if (v === undefined || v === null || v === '') return null;
      if (typeof v === 'string') {
        const t = v.trim();
        if (/^-?\d+(?:[.,]\d+)?$/.test(t)) return parseFloat(t.replace(',', '.'));
      }
      return v;
    };
    const same = (a: any, b: any) => {
      const ca = coerce(a);
      const cb = coerce(b);
      if (ca === cb) return true;
      if (typeof ca === 'number' && typeof cb === 'number') return Number.isNaN(ca) && Number.isNaN(cb) ? true : ca === cb;
      if (ca instanceof Date || cb instanceof Date) return norm(a) === norm(b);
      if (ca === null || cb === null) return false;
      if (typeof ca === 'boolean' || typeof cb === 'boolean') return Boolean(ca) === Boolean(cb);
      return String(ca) === String(cb);
    };
    if (!same(ov, nv)) {
      // Медиа-поля (аватар/логотип): без содержимого — только человекочитаемый факт.
      const mediaLabel = MEDIA_FIELDS[key];
      if (mediaLabel) {
        const hadOld = norm(ov) !== '';
        const hasNew = norm(nv) !== '';
        const verb = !hadOld && hasNew ? `Загружен ${mediaLabel}`
          : hadOld && !hasNew ? `Удалён ${mediaLabel}`
            : `Изменён ${mediaLabel}`;
        items.push({
          field: mediaLabel,
          oldValue: hadOld ? 'присутствовал' : '—',
          newValue: hasNew ? 'присутствует' : '—',
          summary: verb,
        });
        continue;
      }
      const oldLabel = await historyDisplayValue(key, ov);
      const newLabel = await historyDisplayValue(key, nv);
      recordChange(HISTORY_FIELD_LABELS[key], oldLabel, newLabel);
    }
  }

  // Место размещения оборудования одной понятной строкой: «филиал: X → ЦОД: Y».
  if (opts.entityType === 'equipment' && ('branchId' in opts.newData || 'dataCenterId' in opts.newData)) {
    const merged = await locationLabel(opts.oldObj, { ...opts.oldObj, ...opts.newData });
    if (merged) {
      const [before, ...rest] = merged.split(' → ');
      recordChange('место размещения', before, rest.join(' → '));
    }
  }

  // Состав кластера: ClusterForm меняет parentClusterId у членов кластера прямым
  // запросом (applyClusterMembers), мимо diff по полям. Если состав передавался
  // явно — сравниваем его со старым и дописываем в историю понятные строки
  // «добавлен/исключён» с названиями оборудования (без uuid).
  if (opts.entityType === 'equipment' && opts.clusterMembersBefore === undefined
      && 'parentClusterId' in opts.newData) {
    // Отвязка/привязка через карточку самого члена кластера (поле «кластер
    // (родитель)»): фиксируем событие и в истории кластера, иначе изменение
    // состава было бы видно только в истории сервера, а не кластера.
    const beforeCid = opts.oldObj.parentClusterId ?? null;
    const afterCid = opts.newData.parentClusterId ?? null;
    if (beforeCid !== afterCid) {
      const selfName = await historyDisplayValue('parentClusterId', opts.entityId);
      if (afterCid) {
        await writeHistoryBatch('equipment', String(afterCid), opts.ctx.fullName, [{
          field: 'состав кластера', oldValue: '—', newValue: `добавлен: ${selfName}`,
          summary: `состав кластера: "—" → "добавлен: ${selfName}"`,
        }]);
      }
      if (beforeCid) {
        await writeHistoryBatch('equipment', String(beforeCid), opts.ctx.fullName, [{
          field: 'состав кластера', oldValue: `исключён: ${selfName}`, newValue: '—',
          summary: `состав кластера: "исключён: ${selfName}" → "—"`,
        }]);
      }
    }
  }
  if (opts.entityType === 'equipment' && Array.isArray(opts.clusterMembersBefore)) {
    const beforeIds = opts.clusterMembersBefore;
    const afterIds = opts.clusterMembersAfter ?? [];
    const before = new Set(beforeIds);
    const after = new Set(afterIds);
    const added = afterIds.filter((id) => !before.has(id));
    const removed = beforeIds.filter((id) => !after.has(id));
    const changedIds = [...new Set([...added, ...removed])];
    const named = new Map<string, string>();
    if (changedIds.length > 0) {
      const items_ = await prisma.equipment.findMany({ where: { id: { in: changedIds } }, select: { id: true, name: true } });
      for (const it of items_) named.set(it.id, it.name || 'оборудование (без имени)');
    }
    for (const id of added) {
      recordChange('состав кластера', '—', `добавлен: ${named.get(id) ?? 'оборудование (удалено)'}`);
    }
    for (const id of removed) {
      recordChange('состав кластера', `исключён: ${named.get(id) ?? 'оборудование (удалено)'}`, '—');
    }
  }

  // Запись группы изменений в историю ОДНОЙ записью-заголовком + детализация
  // (см. writeHistoryBatch).
  if (items.length > 0) {
    await writeHistoryBatch(opts.entityType, opts.entityId, opts.ctx.fullName, items);
  }

  await writeAudit(
    opts.ctx,
    'update',
    opts.entityType,
    opts.entityId,
    opts.entityName,
    items.length > 0 ? `Обновлено: ${items.map((i) => i.summary).join('; ')}` : 'Обновлены данные',
    opts.ipAddress,
  );
}

// Пишет группу изменений одной записью-заголовком + детализацией:
//   главная запись: fieldName='изменения', newValue='Обновлено: поле1, поле2…';
//   детальные записи: по одному полю «было X → стало Y», тот же batchId.
// Фронтенд (HistoryLog) группирует по batchId: в списке виден только
// заголовок, детали раскрываются в модальном окне по клику.
// Используется и applyUpdate, и отдельными маршрутами (организации
// пользователя), чтобы весь журнал был в едином формате.
export async function writeHistoryBatch(
  entityType: string,
  entityId: string,
  changedBy: string,
  items: { field: string; oldValue?: string | null; newValue?: string | null; summary?: string }[],
): Promise<void> {
  if (items.length === 0) return;
  // Краткая подпись для заголовка группы: до 30 символов, многострочные и
  // длинные значения («добавлен: …») сокращаются до первого слова/строки.
  const brief = (s: string) => {
    const firstLine = s.split('\n')[0].trim();
    const short = firstLine.split(' ')[0] || firstLine;
    const pick = short.length <= 24 ? short : firstLine;
    return pick.length > 30 ? pick.slice(0, 29) + '…' : pick;
  };
  try {
    const batchId = crypto.randomUUID();
    const fieldNames = [...new Set(items.map((i) => i.field))];
    const headline = fieldNames.map((f) => brief(f)).join(', ');
    await prisma.historyRecord.create({
      data: {
        entityType,
        entityId,
        action: 'updated',
        fieldName: 'изменения',
        oldValue: null,
        newValue: `Обновлено: ${headline} (${items.length})`,
        changedBy,
        batchId,
      },
    });
    await prisma.historyRecord.createMany({
      data: items.map((i) => ({
        entityType,
        entityId,
        action: 'updated',
        fieldName: i.field,
        oldValue: i.oldValue ?? null,
        newValue: i.newValue ?? null,
        changedBy,
        batchId,
      })),
    });
  } catch (e) {
    // Сбой записи истории не должен отменять уже сохранённое обновление.
    console.error(`history write failed for ${entityType}:`, e);
  }
}

export async function createHistoryEntry(entityType: string, entityId: string, changedBy: string, action = 'created', fieldName = 'создано') {
  await prisma.historyRecord.create({
    data: { entityType, entityId, action, fieldName, changedBy },
  });
}

// Разрешает внешние ключи из строковых ID, возвращает null если записи нет.
// Для справочников (branch/department/position) дополнительно проверяет
// принадлежность организации: запись либо привязана к orgId, либо общая (null).
export async function resolveRef(model: 'employee' | 'branch' | 'department' | 'position' | 'equipment' | 'dataCenter', id: unknown, orgId?: string | null): Promise<string | null> {
  if (typeof id !== 'string' || id.trim() === '') return null;
  const where = { id };
  try {
    const found: any = await (prisma as any)[model].findUnique({ where, select: { id: true, organizationId: true } });
    if (!found) return null;
    if (orgId !== undefined && ['branch', 'department', 'position', 'dataCenter'].includes(model)) {
      if (found.organizationId && orgId && found.organizationId !== orgId) return null;
    }
    return found.id;
  } catch {
    return null;
  }
}

// Безопасно разрешает внешние ключи: undefined остаётся undefined (поле не меняется/не задаётся),
// пустое/несуществующее значение -> null
export async function resolveRefOrNull(model: 'employee' | 'branch' | 'department' | 'position' | 'equipment' | 'dataCenter', id: unknown, orgId?: string | null): Promise<string | null | undefined> {
  if (id === undefined) return undefined;
  return await resolveRef(model, id, orgId);
}

// ============================================================
// Мультиорганизационность: скоуп и смена активной организации
// ============================================================
// Активная организация пользователя: та, к которой привязан пользователь.
export async function getUserOrgScope(userId: string): Promise<{ orgId: string | null; role: string }> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { organizationId: true, role: true } });
  return { orgId: u?.organizationId ?? null, role: u?.role ?? 'viewer' };
}

// ============================================================
// Видимость оборудования по организационной иерархии
// - обычный пользователь видит только оборудование, закреплённое за ним;
// - «Начальник отдела» — всё оборудование своих подчинённых + своё;
// - отдел «Руководство» — всё оборудование организации целиком;
// - admin/sysadmin/hr_specialist/materially_responsible — без ограничений
//   (у МОЛ доступ к закреплённому за ним оборудованию уже есть).
// ============================================================
export const HEAD_POSITION_RE = /начальник|руководитель|заведующий|обозначение|ceo|cfo|cto|coo/i;
export const LEADERSHIP_DEPT_RE = /руководств|гендирекц|дирекц|правлен|совет/i;

/** Служебные роли видят всё оборудование организации без ограничений. */
export function roleExempt(role: string): boolean {
  return role === 'admin' || role === 'sysadmin' || role === 'hr_specialist' || role === 'materially_responsible';
}

type MeEmpInfo = { id: string; departmentId: string; positionName: string; departmentName: string } | null;

/** Карточка сотрудника, привязанного к учётной записи (в активной организации). */
export async function getMyEmployeeInfo(userId: string, orgId: string | null): Promise<MeEmpInfo> {
  const meEmp = await prisma.employee.findFirst({
    where: { userId, ...(orgId ? { organizationId: orgId } : {}) },
    select: {
      id: true, departmentId: true,
      position: { select: { name: true } },
      department: { select: { name: true } },
    },
  });
  if (!meEmp) return null;
  return {
    id: meEmp.id,
    departmentId: meEmp.departmentId,
    positionName: meEmp.position?.name ?? '',
    departmentName: meEmp.department?.name ?? '',
  };
}

/** Id сотрудников, видимых текущему пользователю по иерархии (включая его самого). */
export async function visibleEmployeeIdsFor(me: MeEmpInfo, orgId: string | null): Promise<string[]> {
  if (!me) return []; // нет карточки сотрудника — личного закрепления нет
  const ids = new Set<string>([me.id]);
  // Начальник отдела: все сотрудники того же отдела (подчинённые) + своё
  if (HEAD_POSITION_RE.test(me.positionName) && me.departmentId) {
    const deps = await prisma.employee.findMany({
      where: { departmentId: me.departmentId, ...(orgId ? { organizationId: orgId } : {}) },
      select: { id: true },
    });
    for (const d of deps) ids.add(d.id);
  }
  return Array.from(ids);
}

/** where-условие для выборки оборудования с учётом прав видимого набора сотрудников. */
export async function equipmentVisibilityWhere(userId: string, role: string, orgId: string | null): Promise<any | null> {
  // null => никаких дополнительных ограничений (служебные роли)
  if (role === 'admin' || role === 'sysadmin' || role === 'hr_specialist' || role === 'materially_responsible') return null;
  const me = await getMyEmployeeInfo(userId, orgId);
  // Руководство видит всё оборудование организации целиком
  if (me?.departmentName && LEADERSHIP_DEPT_RE.test(me.departmentName)) return null;
  const empIds = await visibleEmployeeIdsFor(me, orgId);
  return { OR: [{ assignedToEmployeeId: { in: empIds } }, { materiallyResponsibleEmployeeId: { in: empIds } }] };
}

// Где может работать пользователь: организации, участником которых он является
// (таблица user_organizations) + активная организация из последней сессии
// (users.organization_id) + (для админа) все организации системы.
export async function getAccessibleOrgs(userId: string): Promise<Array<{ id: string; name: string; isOwn: boolean; shortName?: string; legalAddress?: string; phone?: string; inn?: string; directorName?: string }>> {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { organizationId: true, role: true } });
  const memberOrgIds = await getUserOrgIds(userId);
  // Активная организация (последняя сессия) всегда доступна, даже если запись
  // членства ещё не создана (например, у данных, созданных до миграции).
  if (me?.organizationId && !memberOrgIds.includes(me.organizationId)) memberOrgIds.push(me.organizationId);
  // Краткие реквизиты нужны для карточек на странице «Сменить организацию»
  const all = await prisma.organization.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, shortName: true, legalAddress: true, phone: true, inn: true, directorName: true },
  });
  const brief = (o: (typeof all)[number], isOwn: boolean) => ({
    id: o.id,
    name: o.name,
    isOwn,
    shortName: o.shortName ?? '',
    legalAddress: o.legalAddress ?? '',
    phone: o.phone ?? '',
    inn: o.inn ?? '',
    directorName: o.directorName ?? '',
  });
  if (me?.role === 'admin') return all.map((o) => brief(o, o.id === me.organizationId || memberOrgIds.includes(o.id)));
  return all.filter((o) => memberOrgIds.includes(o.id)).map((o) => brief(o, o.id === me?.organizationId));
}

// Приводит дату (Date | ISO-строка) к ISO-формату для ответов API
export function isoDate(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? '');
}

// Преобразует запись истории БД в формат клиента
export function publicHistory(h: any): any {
  return {
    id: h.id,
    action: h.action,
    fieldName: h.fieldName,
    oldValue: h.oldValue,
    newValue: h.newValue,
    changedBy: h.changedBy,
    changedAt: isoDate(h.createdAt),
    // Группировка одного сохранения: записи с равными batchId — изменения,
    // внесённые разом; заголовок группы имеет fieldName === 'изменения'.
    batchId: h.batchId ?? null,
  };
}

// Справочник: даты в ISO-строки для клиента
export function publicDirectory(d: any): any {
  return { ...d, createdAt: isoDate(d.createdAt), updatedAt: isoDate(d.updatedAt) };
}

// Реэкспорты библиотек, используемых доменными модулями
export { z } from 'zod';
export { SignJWT, jwtVerify } from 'jose';
export { default as bcrypt } from 'bcryptjs';
export { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { sendEmail, codeEmailHtml, twoFactorHtml, isSmtpConfigured, getMailConfigView, applyRuntimeSettings } from './mailer.js';
export { sendEmail, codeEmailHtml, twoFactorHtml, isSmtpConfigured, getMailConfigView, applyRuntimeSettings };

// ============================================================
// Общие кросс-доменные хелперы
// ============================================================

export function hashToken(userId: string, purpose: string, raw: string): string {
  return crypto.createHash('sha256').update(`${userId}:${purpose}:${raw}`).digest('hex');
}


export const TWO_FACTOR_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;               // любой код подтверждения — 10 минут

export async function sendEmailCode(user: any, email: string, purpose: 'email_verify' | 'confirm_email'): Promise<boolean> {
  const code = String(crypto.randomInt(100000, 1000000));
  await prisma.verificationToken.deleteMany({
    where: { userId: user.id, purpose, usedAt: null },
  });
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      purpose,
      tokenHash: hashToken(user.id, purpose, code),
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
  });
  const title = purpose === 'confirm_email' ? 'Код подтверждения изменения данных' : 'Подтверждение адреса электронной почты';
  const why = purpose === 'confirm_email'
    ? 'Для сохранения изменённых данных профиля введите этот код в поле «Код проверки».'
    : 'Введите этот код в поле «Код проверки», чтобы подтвердить новый адрес электронной почты.';
  const mail = codeEmailHtml(user.fullName, code, title, why);
  try {
    await sendEmail(email, mail.subject, mail.html, mail.text);
    return true;
  } catch (e) {
    log.error(`Не удалось отправить код подтверждения (${purpose})`, e);
    return false;
  }
}


export async function sendTwoFactorCode(user: any): Promise<boolean> {
  const code = String(crypto.randomInt(100000, 1000000));
  await prisma.verificationToken.deleteMany({
    where: { userId: user.id, purpose: 'two_factor', usedAt: null },
  });
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      purpose: 'two_factor',
      tokenHash: hashToken(user.id, 'two_factor', code),
      expiresAt: new Date(Date.now() + TWO_FACTOR_TTL_MS),
    },
  });
  const mail = twoFactorHtml(user.fullName, code);
  try {
    await sendEmail(user.email, mail.subject, mail.html, mail.text);
    return true;
  } catch (e) {
    log.error('Не удалось отправить код 2FA', e);
    return false;
  }
}

// Проверка одноразового токена: находит незакрытую запись по хешу, сверяет
// срок, помечает использованной. Возвращает userId либо null.

export async function consumeToken(userIdHint: string | null, purpose: 'email_verify' | 'two_factor' | 'confirm_email', raw: string): Promise<string | null> {
  const tokenHash = hashToken(userIdHint ?? '', purpose, raw);
  const row = await prisma.verificationToken.findFirst({
    where: { purpose, tokenHash, usedAt: null, expiresAt: { gt: new Date() }, ...(userIdHint ? { userId: userIdHint } : {}) },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return null;
  await prisma.verificationToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  return row.userId;
}


export async function issueToken(user: any) {
  return new SignJWT({
    userId: user.id,
    email: user.email,
    role: user.role,
    fullName: user.fullName,
    organizationId: user.organizationId ?? null,
    // Версия токена: инвалидация старых сессий при переносе между организациями
    tv: user.tokenVersion ?? 0,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRES_IN)
    .sign(JWT_SECRET);
}

// Вход. Возможные исходы:
// 1) включена 2FA по e-mail -> 200 { requires2fa: true, challenge }: второй
//    шаг входа с 6-значным кодом из письма;
// 2) иначе — мгновенный успех -> { token, user }. Подтверждение адреса при
//    входе НЕ требуется (убрано полностью).
// Challenge — короткоживущий JWT (15 минут), подписанный TWO_FACTOR_SECRET.

export async function makeAuthChallenge(userId: string): Promise<string> {
  return new SignJWT({ userId, kind: '2fa' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(TWO_FACTOR_SECRET);
}

app.post('/api/auth/login', async (c) => {
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные' }, 400);
  }

  const { email, password } = parsed.data;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    return c.json({ error: 'Неверный email или пароль' }, 401);
  }
  // Понятная ошибка вместо «Неверный email или пароль» для заблокированной учётки (п.3)
  if (!user.isActive) {
    // Отличаем новую регистрацию (заявка ещё не одобрена) от явной блокировки
    // администратором — подсказка пользователю должна быть точной.
    const hasPending = await prisma.joinRequest.findFirst({
      where: { applicantId: user.id, status: 'pending' },
      select: { id: true },
    });
    if (hasPending) {
      return c.json({ error: 'Ваша заявка на доступ к системе ещё не одобрена администратором. Попробуйте войти позже.' }, 403);
    }
    return c.json({ error: 'Пользователь заблокирован. Обратитесь к администратору.' }, 403);
  }

  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) {
    return c.json({ error: 'Неверный email или пароль' }, 401);
  }

  // Требование подтвердить e-mail перед входом ПОЛНОСТЬЮ УБРАНО: любой
  // активный пользователь входит сразу по логину и паролю. Адрес считается
  // валидным с момента регистрации; старые неподтверждённые аккаунты
  // помечаются подтверждёнными автоматически. Единственный дополнительный
  // шаг входа — включённая самим пользователем 2FA (6-значный код).
  if (!user.emailVerifiedAt) {
    await prisma.user.updateMany({
      where: { id: user.id, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }

  // Опциональная двухфакторная аутентификация по e-mail: вместо токена
  // возвращаем challenge, клиент запросит код (POST /auth/verify-2fa).
  if (user.twoFactorEnabled) {
    const sent = await sendTwoFactorCode(user);
    const challenge = await makeAuthChallenge(user.id);
    return c.json({
      requires2fa: true,
      challenge,
      smtpConfigured: isSmtpConfigured(),
      error: sent
        ? `Мы отправили шестизначный код входа на ${user.email}.`
        : 'Не удалось отправить код на почту. Повторите попытку позже или обратитесь к администратору.',
    }, sent ? 200 : 502);
  }

  const token = await issueToken(user);

  await writeAudit(
    { userId: user.id, fullName: user.fullName },
    'login',
    'user',
    user.id,
    user.fullName,
    'Вход в систему',
    c.req.header('x-forwarded-for') || c.req.header('x-real-ip'),
  );

  // При входе возвращаем и список организаций пользователя (актуальная —
  // organizationId, та, где он был в последней сессии).
  return c.json({ token, user: await withUserOrgs(user) });
});

// POST /api/auth/verify-2fa — второй шаг входа при включённой 2FA по e-mail.
// Принимает challenge из ответа /auth/login + 6-значный код из письма.
app.post('/api/auth/verify-2fa', async (c) => {
  const parsed = z.object({ challenge: z.string().min(10), code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  let userId: string;
  try {
    const { payload } = await jwtVerify(parsed.data.challenge, TWO_FACTOR_SECRET);
    if ((payload as any).kind !== '2fa') throw new Error('bad kind');
    userId = (payload as any).userId;
  } catch {
    return c.json({ error: 'Сеанс входа истёк. Начните вход заново.' }, 401);
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    return c.json({ error: 'Пользователь не найден или заблокирован' }, 401);
  }
  // Единственный сценарий второго шага входа — включённая пользователем 2FA:
  // одноразовый код purpose=two_factor при каждом входе. Требование
  // подтверждать e-mail перед входом убрано полностью.
  if (!user.emailVerifiedAt) {
    await prisma.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }

  if (!user.twoFactorEnabled) {
    return c.json({ error: 'Двухфакторная аутентификация отключена — войдите по логину и паролю' }, 401);
  }
  const matched = await consumeToken(userId, 'two_factor', parsed.data.code);
  if (!matched) {
    return c.json({ error: 'Неверный или просроченный код. Запросите новый.' }, 401);
  }

  const token = await issueToken(user);
  await writeAudit(
    { userId: user.id, fullName: user.fullName },
    'login',
    'user',
    user.id,
    user.fullName,
    'Вход в систему (подтверждено кодом 2FA по e-mail)',
    c.req.header('x-forwarded-for') || c.req.header('x-real-ip'),
  );
  return c.json({ token, user: await withUserOrgs(user) });
});

// POST /api/auth/resend-code — повторно отправить код подтверждения:
// - { challenge } — код второго шага входа (2FA либо подтверждение e-mail);
// - { email }     — код подтверждения адреса для ещё не подтверждённых аккаунтов.
app.post('/api/auth/resend-code', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email().optional(), challenge: z.string().optional() }).safeParse(body);
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  if (parsed.data.challenge) {
    let userId: string;
    try {
      const { payload } = await jwtVerify(parsed.data.challenge, TWO_FACTOR_SECRET);
      if ((payload as any).kind !== '2fa') throw new Error('bad kind');
      userId = (payload as any).userId;
    } catch {
      return c.json({ error: 'Сеанс входа истёк. Начните вход заново.' }, 401);
    }
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive) return c.json({ error: 'Пользователь не найден' }, 404);
    // Второй шаг входа — только код 2FA (подтверждение адреса больше не требуется).
    const sent = user.twoFactorEnabled ? await sendTwoFactorCode(user) : false;
    return c.json(sent ? { ok: true } : { error: 'Не удалось отправить код' }, sent ? 200 : 502);
  }

  // Повторная отправка по email больше не поддерживается: вход не требует
  // подтверждения адреса. Тихий ok для совместимости со старыми клиентами.
  return c.json({ ok: true });
});

// Регистрация: учётная запись создаётся сразу АКТИВНОЙ и СРАЗУ ПОДТВЕРЖДЁННОЙ —
// никаких ссылок из писем и ожидания подтверждения. Пользователь может войти в
// систему немедленно. Все последующие подтверждения (смена e-mail и т.п.) —
// только 6-значные цифровые коды на почту. Первый пользователь — администратор
// системы, остальные — «Пользователь» (viewer) БЕЗ организации. Организацию
// такой пользователь выбирает сам после входа: раздел «Организация» → заявка на
// вступление (POST /api/join-requests), которую одобряет администратор или
// специалист по кадрам.
app.post('/api/auth/register', async (c) => {
  const parsed = registerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные' }, 400);
  }

  const { email, password, fullName } = parsed.data;

  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser) {
    return c.json({ error: 'Пользователь с таким email уже существует' }, 400);
  }

  // Первый зарегистрированный пользователь — администратор системы
  const userCount = await prisma.user.count();
  const role = userCount === 0 ? 'admin' : 'viewer';

  const passwordHash = await bcrypt.hash(password, 12);

  const user = await prisma.user.create({
    data: {
      email,
      password: passwordHash,
      fullName,
      role,
      isActive: true,
      // Подтверждение по ссылке убрано: адрес считается валидным сразу
      emailVerifiedAt: new Date(),
    },
  });

  await createHistoryEntry('user', user.id, fullName);
  await writeAudit(
    { userId: user.id, fullName },
    'create',
    'user',
    user.id,
    fullName,
    'Зарегистрирован новый пользователь',
  );

  // Вход сразу: токен выдаётся в том же ответе
  const token = await issueToken(user);
  return c.json({
    token,
    user: await withUserOrgs(user),
    message: `Аккаунт создан — вы вошли в систему.`,
  });
});

app.get('/api/auth/me', authMiddleware, async (c) => {
  const currentUser = c.get('user');
  const user = await prisma.user.findUnique({ where: { id: currentUser.userId } });
  if (!user || !user.isActive) {
    return c.json({ error: 'Пользователь не найден или деактивирован' }, 401);
  }
  // Какие организации доступны пользователю (для переключателя в интерфейсе)
  const accessibleOrganizations = await getAccessibleOrgs(user.id);
  // Карточка сотрудника, привязанная к учётной записи (для иерархии видимости оборудования на UI)
  const meEmp = await getMyEmployeeInfo(user.id, user.organizationId ?? null);
  const visibleEmployeeIds = meEmp ? await visibleEmployeeIdsFor(meEmp, user.organizationId ?? null) : [];
  return c.json({
    ...(await withPendingProfile(publicUser(user))),
    accessibleOrganizations,
    employee: meEmp ? { id: meEmp.id, departmentName: meEmp.departmentName, positionName: meEmp.positionName } : null,
    equipmentVisibility: {
      // всё оборудование организации (служебные роли и «Руководство»)
      all: !meEmp ? false
        : (roleExempt(user.role) || LEADERSHIP_DEPT_RE.test(meEmp.departmentName)),
      // id сотрудников, чьё оборудование видно (своё + подчинённые для начальника отдела)
      employeeIds: meEmp && !LEADERSHIP_DEPT_RE.test(meEmp.departmentName) && !roleExempt(user.role)
        ? visibleEmployeeIds : null,
    },
  });
});

// ============================================================
// Мультиорганизационность: создание/смена активной организации
// ============================================================
// GET /api/auth/my-organizations — список организаций, где может работать пользователь
app.get('/api/auth/my-organizations', authMiddleware, async (c) => {
  return c.json(await getAccessibleOrgs(c.get('user').userId));
});

// POST /api/auth/switch-organization — сменить активную организацию и перевыпустить JWT.
// Администратор может переключаться между всеми организациями системы;
// обычный пользователь — только между своими.
app.post('/api/auth/switch-organization', authMiddleware, requireRole(ORG_SWITCH_ROLES), async (c) => {
  const parsed = z.object({ organizationId: z.string().uuid() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const me = c.get('user');
  const target = await prisma.organization.findUnique({ where: { id: parsed.data.organizationId } });
  if (!target) return c.json({ error: 'Организация не найдена' }, 404);

  const accessible = await getAccessibleOrgs(me.userId);
  if (!accessible.some((o) => o.id === target.id)) {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }

  const user = await prisma.user.update({
    where: { id: me.userId },
    data: { organizationId: target.id },
  });

  // Мультиорганизационность: переключение фиксирует членство в новой организации
  // (пользователь теперь состоит и в прежней, и в этой).
  await ensureMemberships(user.id, [user.organizationId]);

  // Перевыпускаем токен с новой организацией — клиент заменит его в localStorage.
  // ВАЖНО: вместе с пользователем возвращаем и accessibleOrganizations — иначе фронт
  // перезапишет currentUser без этого поля, и кнопка «Сменить организацию» в сайдбаре
  // исчезнет до перезагрузки страницы (страница /login тоже отдаёт это поле).
  const token = await issueToken(user);
  const accessibleOrganizations = await getAccessibleOrgs(user.id);
  await writeAudit(me, 'update', 'user', user.id, user.fullName, `Переключение на организацию «${target.name}»`, c.req.header('x-forwarded-for'));

  return c.json({ token, user: { ...publicUser(user), accessibleOrganizations } });
});

// Включение/отключение двухфакторной аутентификации по e-mail (добровольно,
// только для себя). Для включения адрес e-mail должен быть подтверждён.
app.patch('/api/auth/me/2fa', authMiddleware, async (c) => {
  const me = c.get('user');
  const parsed = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const user = await prisma.user.findUnique({ where: { id: me.userId } });
  if (!user) return c.json({ error: 'Пользователь не найден' }, 404);
  // Адрес больше не требует подтверждения перед включением 2FA; на всякий
  // случай помечаем его подтверждённым (старые аккаунты).
  if (!user.emailVerifiedAt) {
    await prisma.user.updateMany({
      where: { id: user.id, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }
  if (parsed.data.enabled === user.twoFactorEnabled) {
    return c.json({ ok: true, twoFactorEnabled: user.twoFactorEnabled });
  }
  await prisma.user.update({ where: { id: user.id }, data: { twoFactorEnabled: parsed.data.enabled } });
  await writeAudit(
    { userId: user.id, fullName: user.fullName },
    'update', 'user', user.id, user.fullName,
    parsed.data.enabled ? 'Включена двухфакторная аутентификация по e-mail' : 'Отключена двухфакторная аутентификация по e-mail',
    c.req.header('x-forwarded-for'),
  );
  return c.json({ ok: true, twoFactorEnabled: parsed.data.enabled });
});

// ============================================================
// Подтверждение СМЕНЫ ДАННЫХ профиля — 6-значным кодом на e-mail.
// Схема: PUT /api/users/:id с изменённым собственным e-mail НЕ применяет
// изменения сразу, а создаёт «заявку» (pending_profile) и отправляет код на
// НОВЫЙ адрес. Клиент показывает поле «Код проверки»;
// POST /api/users/me/confirm-profile с этим кодом применяет сохранённые данные.
// Администратор при смене чужого e-mail подтверждает новый адрес кодом на
// него же (POST /api/users/:id/confirm-email).
// ============================================================

export function publicUser(u: any) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    isActive: u.isActive,
    avatar: u.avatar ?? undefined,
    theme: u.theme ?? 'system',
    organizationId: u.organizationId ?? null,
    // Служебное поле. Требование подтверждения e-mail УБРАНО из логики входа;
    // любой активный пользователь входит сразу (emailVerified всегда true).
    emailVerified: true,
    emailVerifiedAt: u.emailVerifiedAt ?? null,
    // Добровольная двухфакторная аутентификация по e-mail
    twoFactorEnabled: !!u.twoFactorEnabled,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

// ============================================================
// Подтверждение e-mail и 2FA по почте — только 6-значные цифровые коды
// ============================================================
// Коды хранятся только в виде SHA-256 хеша (соль — userId + назначение),
// поэтому утечка таблицы не даёт использовать их, а перебор по хешам невозможен.

export function dedupeOrgs(u: any): any[] {
  const list = u.memberships?.map((m: any) => m.organization).filter(Boolean) ?? [];
  if (u.organizationId && !list.some((o: any) => o.id === u.organizationId)) {
    // не должно случаться (getAccessibleOrgs добавляет), но на всякий случай
    const own = u.memberships?.find((m: any) => m.organizationId === u.organizationId)?.organization;
    if (own) list.push(own);
  }
  const seen = new Set<string>();
  return list.filter((o: any) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
}

app.get('/api/users/:id', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  if (currentUser.role !== 'admin' && currentUser.userId !== id) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  const user = await prisma.user.findUnique({
    where: { id },
    include: { memberships: { include: { organization: true } } },
  });
  if (!user) return c.json({ error: 'Not found' }, 404);
  return c.json(await withUserOrgs(user, dedupeOrgs(user)));
});

// ============================================================
// Организации пользователя (мультиорганизационность)
// GET — все организации, в которых состоит пользователь
// PUT — администратор задаёт полный список: добавляет в новые,
//       исключает из удалённых; при переносе в другую организацию
//       активные сессии пользователя инвалидируются (разлогин),
//       и при следующем входе он попадёт в актуальную организацию.
// ============================================================
app.get('/api/users/:id/organizations', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const me = c.get('user');
  if (me.role !== 'admin' && me.userId !== id) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  const target = await prisma.user.findUnique({
    where: { id },
    include: { memberships: { include: { organization: true } } },
  });
  if (!target) return c.json({ error: 'Not found' }, 404);
  const full = await withUserOrgs(target, dedupeOrgs(target));
  return c.json({ organizationId: full.organizationId, organizationName: full.organizationName, organizations: full.organizations });
});

app.put('/api/users/:id/organizations', authMiddleware, requireRole(['admin']), async (c) => {
  const { id } = c.req.param();
  const me = c.get('user');

  const parsed = z
    .object({
      organizationIds: z.array(z.string().uuid()),
      activeOrganizationId: z.string().uuid().nullable().optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const target = await prisma.user.findUnique({
    where: { id },
    include: { memberships: { select: { organizationId: true } } },
  });
  if (!target) return c.json({ error: 'Not found' }, 404);

  const requested = [...new Set(parsed.data.organizationIds)];
  // Проверка существования организаций и человекочитаемые названия для истории
  const orgsById = new Map<string, { id: string; name: string; shortName: string | null }>();
  if (requested.length) {
    const found = await prisma.organization.findMany({
      where: { id: { in: requested } },
      select: { id: true, name: true, shortName: true },
    });
    for (const o of found) orgsById.set(o.id, o);
    const missing = requested.filter((oid) => !orgsById.has(oid));
    if (missing.length) return c.json({ error: 'Одна или несколько организаций не найдены' }, 400);
  }

  const existing = target.memberships.map((m) => m.organizationId);
  if (target.organizationId && !existing.includes(target.organizationId)) existing.push(target.organizationId);

  const toAdd = requested.filter((oid) => !existing.includes(oid));
  const toRemove = existing.filter((oid) => !requested.includes(oid));

  // Активная организация: переданная (должна быть в списке), иначе первая из
  // новых, иначе прежняя (если не исключена), иначе null.
  let active: string | null = parsed.data.activeOrganizationId ?? null;
  if (active && !requested.includes(active)) {
    return c.json({ error: 'Активная организация должна входить в список организаций пользователя' }, 400);
  }
  if (!active) {
    if (target.organizationId && requested.includes(target.organizationId)) active = target.organizationId;
    else if (toAdd.length > 0) active = toAdd[0];
    else active = requested[0] ?? null;
  }

  // Перенос в другую организацию (активная сменилась) — принудительный разлогин:
  // инкремент tokenVersion гасит все выданные JWT, при следующем входе пользователь
  // попадёт уже в актуальную организацию.
  const orgChanged = active !== (target.organizationId ?? null);

  await prisma.$transaction([
    ...(toRemove.length ? [prisma.userOrganization.deleteMany({ where: { userId: id, organizationId: { in: toRemove } } })] : []),
    ...(toAdd.length ? [prisma.userOrganization.createMany({ data: toAdd.map((organizationId) => ({ userId: id, organizationId })), skipDuplicates: true })] : []),
    prisma.user.update({ where: { id }, data: { organizationId: active, ...(orgChanged ? { tokenVersion: { increment: 1 } } : {}) } }),
  ]);

  // История изменений: имена организаций (для отображения в карточке/журнале)
  const orgLabel = (oid: string | null) =>
    oid ? (orgsById.get(oid)?.shortName || orgsById.get(oid)?.name || oid) : '—';
  const oldNames = existing.map(orgLabel).join(', ') || '—';
  const newNames = requested.map(orgLabel).join(', ') || '—';
  // Одна запись-заголовок + детализация по полям (тот же формат, что и у
  // applyUpdate): фронтенд группирует по batchId и раскрывает детали по клику.
  {
    const orgItems = [
      { field: 'организации', oldValue: oldNames, newValue: newNames },
      ...(orgChanged ? [{ field: 'активная организация', oldValue: orgLabel(target.organizationId ?? null), newValue: orgLabel(active) }] : []),
    ];
    await writeHistoryBatch('user', id, me.fullName, orgItems);
  }
  await writeAudit(
    me, 'update', 'user', id, target.fullName,
    `Организации пользователя обновлены: ${newNames}${orgChanged ? `; перенос в «${orgLabel(active)}» — сессия сброшена` : ''}`,
    c.req.header('x-forwarded-for'),
  );

  const updated = await prisma.user.findUnique({
    where: { id },
    include: { memberships: { include: { organization: true } } },
  });
  return c.json(await withUserOrgs(updated, dedupeOrgs(updated)));
});

app.get('/api/users/:id/history', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  if (currentUser.role !== 'admin' && currentUser.userId !== id) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  const history = await prisma.historyRecord.findMany({
    where: { entityType: 'user', entityId: id },
    orderBy: { createdAt: 'desc' },
  });
  return c.json(history.map(publicHistory));
});

app.post('/api/users', authMiddleware, requireRole(['admin']), async (c) => {
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(6),
    fullName: z.string().min(2),
    role: z.enum(ALL_ROLES),
    isActive: z.boolean().optional(),
    organizationId: z.string().uuid().optional().nullable(),
  });

  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные' }, 400);
  }

  const { email, password, fullName, role, isActive, organizationId } = parsed.data;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return c.json({ error: 'Пользователь с таким email уже существует' }, 400);
  }

  const currentUser = c.get('user');
  const passwordHash = await bcrypt.hash(password, 12);

  const user = await prisma.user.create({
    data: {
      email,
      password: passwordHash,
      fullName,
      role,
      isActive: isActive ?? true,
      organizationId: organizationId ?? null,
      updatedById: currentUser.userId,
    },
  });

  await createHistoryEntry('user', user.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'user', user.id, fullName, `Создан пользователь "${fullName}" (${role})`, c.req.header('x-forwarded-for'));

  return c.json(publicUser(user), 201);
});

app.put('/api/users/:id', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const isAdmin = currentUser.role === 'admin';

  // Пользователь может редактировать только себя, админ — всех
  if (!isAdmin && currentUser.userId !== id) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Некорректные данные' }, 400);
  }

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) return c.json({ error: 'Not found' }, 404);

  const updateData: any = {};
  let orgChangedByPatch = false; // перенос между организациями → разлогин всех сессий
  // Смена собственного e-mail подтверждается 6-значным кодом на НОВЫЙ адрес:
  // изменения не применяются сразу, а сохраняются в «заявку» (pending_profile).
  let selfEmailChange: string | null = null;
  // Смена чужого e-mail администратором — тоже через код на новый адрес.
  let adminEmailPending: string | null = null;
  const isSelfEdit = currentUser.userId === id;
  if (typeof body.fullName === 'string' && body.fullName.trim().length >= 2) updateData.fullName = body.fullName.trim();
  if (typeof body.email === 'string' && z.string().email().safeParse(body.email).success) {
    const newEmail = body.email.trim().toLowerCase();
    if (newEmail !== target.email) {
      const clash = await prisma.user.findUnique({ where: { email: newEmail } });
      if (clash) return c.json({ error: 'Email уже занят' }, 400);
      if (!isAdmin || isSelfEdit) {
        // Пользователь меняет свой адрес: письмо со ССЫЛКАМИ больше не
        // используется — на новый e-mail уходит 6-значный цифровой код.
        selfEmailChange = newEmail;
      } else {
        adminEmailPending = newEmail;
      }
    }
  }
  if (typeof body.avatar === 'string' || body.avatar === null) {
    // data-URL аватара хранится в TEXT-поле. Ограничение ~1.5 МБ base64
    // (256×256 JPEG от AvatarCropper ≈ 10–30 КБ; защита от загрузки оригинала целиком).
    if (body.avatar !== null && body.avatar.length > 2_000_000) {
      return c.json({ error: 'Аватар слишком большой (макс. ~1.5 МБ)' }, 413);
    }
    updateData.avatar = body.avatar === '' ? null : body.avatar;
  }
  if (body.theme !== undefined) {
    const t = z.enum(['light', 'dark', 'system']).safeParse(body.theme);
    if (t.success) updateData.theme = t.data;
  }
  // Привилегированные поля — только для администратора
  if (isAdmin) {
    if (body.role !== undefined) {
      const r = z.enum(ALL_ROLES).safeParse(body.role);
      if (r.success) updateData.role = r.data;
    }
    if (body.isActive !== undefined) {
      updateData.isActive = !!body.isActive;
      // П.4: блокировка моментально отзывает все права — гасим ВСЕ активные
      // сессии пользователя (старые JWT становятся недействительными), а не
      // только после перезагрузки страницы.
      if (!body.isActive && target.isActive) {
        updateData.tokenVersion = (target.tokenVersion ?? 0) + 1;
      }
    }
    if (body.organizationId !== undefined) {
      if (body.organizationId === null) {
        updateData.organizationId = null;
      } else {
        const foundOrg = typeof body.organizationId === 'string'
          ? await prisma.organization.findUnique({ where: { id: body.organizationId }, select: { id: true } })
          : null;
        updateData.organizationId = foundOrg ? foundOrg.id : target.organizationId;
      }
      // Перенос в другую организацию через обычное редактирование пользователя:
      // гасим все активные сессии (разлогин), при следующем входе пользователь
      // попадёт уже в новую актуальную организацию. Членство фиксируем в
      // таблице user_organizations.
      if (updateData.organizationId !== (target.organizationId ?? null)) {
        updateData.tokenVersion = (target.tokenVersion ?? 0) + 1;
        orgChangedByPatch = true;
      }
    }
  }
  if (typeof body.password === 'string' && body.password.length >= 6) {
    updateData.password = await bcrypt.hash(body.password, 12);
  }

  // --- Смена e-mail самим пользователем: НЕ применяем сразу. Сохраняем все
  // остальные изменения, а новые данные профиля (включая e-mail) кладём в
  // «заявку» и отправляем 6-значный код на НОВЫЙ адрес. Подтверждение —
  // POST /api/users/me/confirm-profile (поле «Код проверки» в профиле).
  if (selfEmailChange) {
    const pendingData: Record<string, any> = {};
    for (const key of ['fullName', 'avatar', 'theme', 'password']) {
      if (updateData[key] !== undefined) pendingData[key] = updateData[key];
    }
    pendingData.email = selfEmailChange;
    delete updateData.fullName;
    delete updateData.avatar;
    delete updateData.theme;
    delete updateData.password;

    if (Object.keys(updateData).length > 0 || adminEmailPending) {
      updateData.updatedById = currentUser.userId;
      const saved = await prisma.user.update({ where: { id }, data: updateData });
      await applyUpdate({
        ctx: currentUser,
        ipAddress: c.req.header('x-forwarded-for'),
        entityType: 'user',
        entityId: id,
        entityName: saved.fullName,
        oldObj: { ...target, password: undefined },
        newData: (() => { const s = { ...updateData }; delete s.updatedById; delete s.password; return s; })(),
        extraChanges: typeof updateData.password === 'string'
          ? [{ field: 'пароль', oldValue: '—', newValue: 'изменён', summary: 'пароль: изменён (значение не сохраняется)' }]
          : undefined,
      });
    }

    await createPendingProfileChange(id, pendingData);
    const fresh = await prisma.user.findUnique({ where: { id } });
    const sentOk = fresh ? await sendEmailCode(fresh, selfEmailChange, 'confirm_email') : false;
    return c.json({
      ...publicUser(fresh),
      emailChangePending: true,
      pendingEmail: selfEmailChange,
      message: sentOk
        ? `Мы отправили 6-значный код подтверждения на ${selfEmailChange}. Введите его в поле «Код проверки».`
        : 'Не удалось отправить код на новый адрес (проверьте настройки SMTP). Изменения сохранены — попробуйте отправить код повторно.',
    });
  }

  if (Object.keys(updateData).length === 0 && !adminEmailPending) {
    return c.json(publicUser(target));
  }

  updateData.updatedById = currentUser.userId;
  const user = await prisma.user.update({ where: { id }, data: updateData });

  // Блокировка администратором — аннулируем неподтверждённую заявку смены профиля
  if (updateData.isActive === false) await discardPendingProfile(id);

  // Перенесли в другую организацию — фиксируем членство в новой (мультиорганизационность)
  if (orgChangedByPatch) {
    await ensureMemberships(user.id, [user.organizationId]);
  }

  // История: без значения пароля. В diff не включаем служебные поля БД
  // (updatedById добавляется ниже) — иначе historyRecord.create падает с
  // неизвестным полем и клиент получал «Внутренняя ошибка сервера», хотя
  // изменения уже были сохранены (повторный клик давал «Роль уже назначена»).
  const safeOld: Record<string, any> = { ...target };
  delete safeOld.password;
  const safeNew: Record<string, any> = { ...updateData };
  delete safeNew.updatedById;
  // Смена пароля учитывается в той же группе изменений, что и остальные поля
  // (общий batchId), чтобы в истории обновление было одной записью.
  let passwordChanged = false;
  if ('password' in safeNew) {
    delete safeNew.password;
    passwordChanged = true;
  }
  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'user',
    entityId: id,
    entityName: user.fullName,
    oldObj: safeOld,
    newData: safeNew,
    extraChanges: passwordChanged
      ? [{ field: 'пароль', oldValue: '—', newValue: 'изменён', summary: 'пароль: изменён (значение не сохраняется)' }]
      : undefined,
  });

  // п.2: аватар пользователя — источник истины; при изменении/смене e-mail
  // пересинхронизируем привязанного сотрудника (включая автопривязку по новому e-mail)
  if ('avatar' in updateData || 'email' in updateData) {
    const linked = await prisma.employee.findFirst({ where: { OR: [{ userId: id }, (updateData.email ? { email: updateData.email as string } : { id: '__none__' })] } });
    if (linked) await syncEmployeeUserLink(linked.id);
  }

  // Смена адреса e-mail администратором (чужая учётная запись): подтверждение
  // не ссылкой, а 6-значным кодом на НОВЫЙ адрес — POST /api/users/:id/confirm-email.
  if (adminEmailPending) {
    await createPendingProfileChange(id, { email: adminEmailPending });
    const sentOk = await sendEmailCode(user, adminEmailPending, 'confirm_email');
    return c.json({
      ...publicUser(user),
      emailChangePending: true,
      pendingEmail: adminEmailPending,
      message: sentOk
        ? `Мы отправили 6-значный код подтверждения на ${adminEmailPending}. Введите его в поле «Код проверки».`
        : 'Не удалось отправить код на новый адрес (проверьте настройки SMTP). Заявка сохранена — попробуйте отправить код повторно.',
    });
  }

  return c.json(publicUser(user));
});

// POST /api/users/:id/confirm-email — применить смену e-mail по 6-значному
// коду, отправленному на НОВЫЙ адрес. Доступно самому пользователю или
// администратору (для редактируемых им аккаунтов).
app.post('/api/users/:id/confirm-email', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const me = c.get('user');
  if (me.userId !== id && me.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);

  const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Введите 6-значный цифровой код' }, 400);

  const pending = await getPendingProfileChange(id);
  if (!pending || typeof pending.data.email !== 'string') {
    return c.json({ error: 'Нет неподтверждённой смены e-mail' }, 400);
  }
  if (Date.now() - new Date(pending.createdAt).getTime() > PENDING_PROFILE_TTL_MS) {
    await clearPendingProfileChange(id);
    return c.json({ error: 'Заявка устарела (30 минут). Измените e-mail заново.' }, 410);
  }
  const matched = await consumeToken(id, 'confirm_email', parsed.data.code);
  if (!matched) {
    return c.json({ error: 'Неверный или просроченный код. Запросите новый.' }, 401);
  }
  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) return c.json({ error: 'Пользователь не найден' }, 404);
  const newEmail = pending.data.email as string;
  if (newEmail !== target.email) {
    const clash = await prisma.user.findUnique({ where: { email: newEmail } });
    if (clash) {
      await clearPendingProfileChange(id);
      return c.json({ error: 'Email уже занят другим пользователем' }, 400);
    }
  }
  const user = await prisma.user.update({
    where: { id },
    data: { email: newEmail, emailVerifiedAt: new Date(), updatedById: me.userId },
  });
  await clearPendingProfileChange(id);
  await prisma.verificationToken.deleteMany({ where: { userId: id, purpose: 'confirm_email' } });
  await applyUpdate({
    ctx: me,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'user',
    entityId: id,
    entityName: user.fullName,
    oldObj: { ...target },
    newData: { email: newEmail },
  });
  const linked = await prisma.employee.findFirst({ where: { OR: [{ userId: id }, { email: newEmail }] } });
  if (linked) await syncEmployeeUserLink(linked.id);
  await writeAudit(me, 'update', 'user', id, user.fullName, 'Смена e-mail подтверждена кодом из письма', c.req.header('x-forwarded-for'));
  return c.json(publicUser(user));
});

// POST /api/users/:id/resend-email-code — повторно отправить код подтверждения
// смены e-mail (по активной заявке). Самому пользователю либо администратору.
app.post('/api/users/:id/resend-email-code', authMiddleware, async (c) => {
  const { id } = c.req.param();
  const me = c.get('user');
  if (me.userId !== id && me.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  const pending = await getPendingProfileChange(id);
  if (!pending || typeof pending.data.email !== 'string') {
    return c.json({ error: 'Нет неподтверждённой смены e-mail' }, 400);
  }
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) return c.json({ error: 'Пользователь не найден' }, 404);
  const sent = await sendEmailCode(user, pending.data.email, 'confirm_email');
  return c.json(sent ? { ok: true } : { error: 'Не удалось отправить код на почту' }, sent ? 200 : 502);
});

app.delete('/api/users/:id', authMiddleware, requireRole(['admin']), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  if (currentUser.userId === id) {
    return c.json({ error: 'Нельзя удалить собственную учётную запись' }, 400);
  }
  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) return c.json({ error: 'Not found' }, 404);

  await prisma.historyRecord.deleteMany({ where: { entityType: 'user', entityId: id } });
  await discardPendingProfile(id); // не оставляем «зависших» заявок смены e-mail
  await prisma.user.delete({ where: { id } });
  await writeAudit(currentUser, 'delete', 'user', id, target.fullName, `Удалён пользователь "${target.fullName}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// ============================================================
// Organizations Routes
// ============================================================
// Свободные текстовые поля организации (ОПФ вводится вручную, главный бухгалтер упразднён)

export async function withUserOrgs(u: any, orgs?: any[] | null) {
  let list = orgs;
  if (list == null) {
    const ids = await getUserOrgIds(u.id);
    if (u.organizationId && !ids.includes(u.organizationId)) ids.push(u.organizationId);
    list = ids.length
      ? await prisma.organization.findMany({ where: { id: { in: ids } }, orderBy: { name: 'asc' } })
      : [];
  }
  return {
    ...publicUser(u),
    // Актуальная организация — та, где пользователь был в последней сессии
    organizationName: u.organizationId
      ? (list.find((o: any) => o.id === u.organizationId)?.shortName
         || list.find((o: any) => o.id === u.organizationId)?.name
         || null)
      : null,
    organizations: list.map((o: any) => ({
      id: o.id,
      name: o.name,
      shortName: o.shortName ?? null,
      inn: o.inn ?? '',
      isActive: o.id === u.organizationId,
    })),
  };
}


export const PENDING_PROFILE_TTL_MS = 30 * 60 * 1000; // заявка живёт 30 минут

// Очистка «заявки» пользователя, если админ заблокировал/удалил аккаунт.

export async function createPendingProfileChange(userId: string, data: Record<string, any>): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: `pending_profile:${userId}` },
    update: { value: JSON.stringify({ data, createdAt: new Date().toISOString() }) },
    create: { key: `pending_profile:${userId}`, value: JSON.stringify({ data, createdAt: new Date().toISOString() }) },
  });
}


export async function getPendingProfileChange(userId: string): Promise<{ data: Record<string, any>; createdAt: string } | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: `pending_profile:${userId}` } });
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value);
    if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
    return parsed;
  } catch {
    return null;
  }
}

// Ответ GET /auth/me: если у пользователя есть активная (не просроченная)
// заявка смены данных/e-mail — добавляем emailChangePending/pendingEmail,
// чтобы профиль показал поле «Код проверки» даже после перезагрузки страницы.

export async function clearPendingProfileChange(userId: string): Promise<void> {
  await prisma.appSetting.deleteMany({ where: { key: `pending_profile:${userId}` } });
}

// POST /api/users/me/confirm-profile — применить смену данных по коду из письма.
// Тело: { code: '123456' }. Код выдаётся purpose='confirm_email' и привязан к
// пользователю, поэтому чужой код не примется.
app.post('/api/users/me/confirm-profile', authMiddleware, async (c) => {
  const me = c.get('user');
  const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Введите 6-значный цифровой код' }, 400);

  const pending = await getPendingProfileChange(me.userId);
  if (!pending) {
    return c.json({ error: 'Нет неподтверждённых изменений профиля. Измените данные и введите присланный код.' }, 400);
  }
  if (Date.now() - new Date(pending.createdAt).getTime() > PENDING_PROFILE_TTL_MS) {
    await clearPendingProfileChange(me.userId);
    return c.json({ error: 'Заявка устарела (30 минут). Измените данные заново.' }, 410);
  }

  const matched = await consumeToken(me.userId, 'confirm_email', parsed.data.code);
  if (!matched) {
    return c.json({ error: 'Неверный или просроченный код. Запросите новый.' }, 401);
  }

  const target = await prisma.user.findUnique({ where: { id: me.userId } });
  if (!target) return c.json({ error: 'Пользователь не найден' }, 404);

  const data = pending.data;
  const updateData: Record<string, any> = {};
  for (const key of ['fullName', 'avatar', 'theme']) {
    if (typeof data[key] === 'string') updateData[key] = data[key];
  }
  if (typeof data.email === 'string' && data.email !== target.email) {
    const clash = await prisma.user.findUnique({ where: { email: data.email } });
    if (clash) {
      await clearPendingProfileChange(me.userId);
      return c.json({ error: 'Email уже занят другим пользователем' }, 400);
    }
    updateData.email = data.email;
    // Новый адрес подтверждён кодом из письма на него же
    updateData.emailVerifiedAt = new Date();
  }
  if (typeof data.password === 'string' && data.password.length >= 6) {
    updateData.password = await bcrypt.hash(data.password, 12);
  }
  if (Object.keys(updateData).length === 0) {
    await clearPendingProfileChange(me.userId);
    return c.json(publicUser(target));
  }

  updateData.updatedById = me.userId;
  const user = await prisma.user.update({ where: { id: me.userId }, data: updateData });

  await clearPendingProfileChange(me.userId);
  await prisma.verificationToken.deleteMany({ where: { userId: me.userId, purpose: 'confirm_email' } });

  // История изменений (без значения пароля), как в обычном PUT /users/:id
  const safeOld: Record<string, any> = { ...target };
  delete safeOld.password;
  const safeNew: Record<string, any> = { ...updateData };
  delete safeNew.updatedById;
  let passwordChanged = false;
  if ('password' in safeNew) {
    delete safeNew.password;
    passwordChanged = true;
  }
  await applyUpdate({
    ctx: me,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'user',
    entityId: user.id,
    entityName: user.fullName,
    oldObj: safeOld,
    newData: safeNew,
    extraChanges: passwordChanged
      ? [{ field: 'пароль', oldValue: '—', newValue: 'изменён', summary: 'пароль: изменён (значение не сохраняется)' }]
      : undefined,
  });

  // Смена e-mail: пересинхронизация привязки к карточке сотрудника
  if ('email' in updateData || 'avatar' in updateData) {
    const linked = await prisma.employee.findFirst({
      where: { OR: [{ userId: user.id }, (updateData.email ? { email: updateData.email as string } : { id: '__none__' })] },
    });
    if (linked) await syncEmployeeUserLink(linked.id);
  }

  await writeAudit(
    me, 'update', 'user', user.id, user.fullName,
    'Изменения профиля подтверждены кодом из письма',
    c.req.header('x-forwarded-for'),
  );

  return c.json(publicUser(user));
});

// POST /api/users/me/resend-profile-code — повторно отправить код подтверждения
// смены данных профиля (по активной заявке).
app.post('/api/users/me/resend-profile-code', authMiddleware, async (c) => {
  const me = c.get('user');
  const pending = await getPendingProfileChange(me.userId);
  if (!pending || typeof pending.data.email !== 'string') {
    return c.json({ error: 'Нет неподтверждённых изменений профиля' }, 400);
  }
  const user = await prisma.user.findUnique({ where: { id: me.userId } });
  if (!user) return c.json({ error: 'Пользователь не найден' }, 404);
  const sent = await sendEmailCode(user, pending.data.email, 'confirm_email');
  return c.json(sent ? { ok: true } : { error: 'Не удалось отправить код на почту' }, sent ? 200 : 502);
});

// Сохранение выбора темы оформления в БД (light | dark | system)
app.patch('/api/users/me/theme', authMiddleware, async (c) => {
  const currentUser = c.get('user');
  const parsed = z.object({ theme: z.enum(['light', 'dark', 'system']) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные' }, 400);
  }
  const prev = await prisma.user.findUnique({ where: { id: currentUser.userId }, select: { theme: true } });
  const user = await prisma.user.update({
    where: { id: currentUser.userId },
    data: { theme: parsed.data.theme },
  });
  // Тема — отслеживаемое поле: пишем смену в историю (в человекочитаемом виде).
  if (prev && prev.theme !== parsed.data.theme) {
    await applyUpdate({
      ctx: currentUser,
      ipAddress: c.req.header('x-forwarded-for'),
      entityType: 'user',
      entityId: currentUser.userId,
      entityName: user.fullName,
      oldObj: { theme: prev.theme },
      newData: { theme: parsed.data.theme },
    });
  }
  return c.json(publicUser(user));
});

// ============================================================
// Users Routes
// ============================================================
app.get('/api/users', authMiddleware, requireRole(['admin']), async (c) => {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    include: { memberships: { include: { organization: true } } },
  });
  // Золотая звезда руководителя наследуется привязанной учётной записью.
  const headFlags = await headFlagsByUserId(users.map((u: any) => u.id));
  // Столбец «Организация»: активная (из последней сессии) + все организации,
  // в которых состоит пользователь.
  return c.json(await Promise.all(users.map(async (u: any) => ({
    ...publicUser(u),
    isHeadEmployee: headFlags.get(u.id) ?? false,
    organizationName: u.memberships.find((m: any) => m.organizationId === u.organizationId)?.organization?.shortName
      || u.memberships.find((m: any) => m.organizationId === u.organizationId)?.organization?.name
      || null,
    organizations: dedupeOrgs(u).map((o: any) => ({
      id: o.id,
      name: o.name,
      shortName: o.shortName ?? null,
      inn: o.inn ?? '',
      isActive: o.id === u.organizationId,
    })),
  }))));
});

// Членства + активная организация (может существовать без записи членства на
// данных до миграции) — единый список организаций пользователя.

export async function discardPendingProfile(userId: string): Promise<void> {
  try {
    await prisma.appSetting.deleteMany({ where: { key: `pending_profile:${userId}` } });
    await prisma.verificationToken.deleteMany({ where: { userId, purpose: 'confirm_email' } });
  } catch (e) {
    log.error('Не удалось очистить заявку смены профиля', e);
  }
}


export async function withPendingProfile(userPub: any) {
  try {
    const pending = await getPendingProfileChange(userPub.id);
    if (pending && typeof pending.data.email === 'string'
        && Date.now() - new Date(pending.createdAt).getTime() <= PENDING_PROFILE_TTL_MS) {
      return { ...userPub, emailChangePending: true, pendingEmail: pending.data.email };
    }
  } catch { /* не критично */ }
  return userPub;
}


export const employeeSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  middleName: z.string().optional().nullable(),
  positionId: z.string().min(1),
  departmentId: z.string().min(1),
  // Филиал необязателен (создавать филиалы не обязательно — сотрудник может быть без филиала)
  branchId: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().uuid().nullable().optional()),
  email: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().email().nullable().optional()),
  workPhone: z.string().optional().nullable(),
  internalPhone: z.string().optional().nullable(),
  personalPhone: z.string().optional().nullable(),
  hireDate: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? new Date() : v),
    z.coerce.date(),
  ),
  birthDate: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? null : v),
    z.coerce.date().nullable().optional(),
  ),
  userId: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().uuid().nullable().optional()),
  // Организация сотрудника — администратор и специалист по кадрам могут
  // привязать карточку к любой организации через редактирование.
  organizationId: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().uuid().nullable().optional()),
  isEmployed: z.boolean().optional(),
  floor: z.string().optional().nullable(),
  room: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

// Приводит записи к клиентскому формату: даты в ISO, связанные сущности — краткие объекты

export function publicEquipmentBrief(eq: any): any {
  if (!eq) return eq;
  const out: any = { ...eq };
  if (out.purchaseDate !== undefined) out.purchaseDate = out.purchaseDate ? isoDate(out.purchaseDate) : null;
  if (out.writeOffDate !== undefined) out.writeOffDate = out.writeOffDate ? isoDate(out.writeOffDate) : null;
  out.createdAt = isoDate(out.createdAt);
  out.updatedAt = isoDate(out.updatedAt);
  if ('assignedToEmployee' in out) out.assignedToEmployee = briefEmp(out.assignedToEmployee);
  // МОЛ — материально ответственное лицо, на подотчёте которого числится оборудование
  if ('materiallyResponsibleEmployee' in out) out.materiallyResponsibleEmployee = briefEmp(out.materiallyResponsibleEmployee);
  if ('branch' in out && out.branch) out.branch = { id: out.branch.id, name: out.branch.name };
  if ('dataCenter' in out && out.dataCenter) out.dataCenter = { id: out.dataCenter.id, name: out.dataCenter.name };
  delete out.assignedToEmployeeIdRaw;
  return out;
}

export function briefEmp(e: any) {
  if (!e) return null;
  return { id: e.id, firstName: e.firstName, lastName: e.lastName, middleName: e.middleName };
}

export function publicEmployee(e: any): any {
  return {
    ...e,
    hireDate: isoDate(e.hireDate),
    birthDate: e.birthDate ? isoDate(e.birthDate) : null,
    avatar: e.avatar ?? null,
    userId: e.userId ?? null,
    createdAt: isoDate(e.createdAt),
    updatedAt: isoDate(e.updatedAt),
    position: e.position ? { id: e.position.id, name: e.position.name } : undefined,
    department: e.department ? { id: e.department.id, name: e.department.name } : undefined,
    branch: e.branch ? { id: e.branch.id, name: e.branch.name } : undefined,
    // Организация карточки сотрудника (для формы редактирования и отображения)
    organizationId: e.organizationId ?? null,
    organization: e.organization ? { id: e.organization.id, name: e.organization.name, shortName: e.organization.shortName ?? null } : undefined,
    equipment: Array.isArray(e.equipment) ? e.equipment.map(publicEquipmentBrief) : undefined,
  };
}

export async function attachHeadFlags(list: any[]): Promise<any[]> {
  const orgIds = [...new Set(list.map((e: any) => e.organizationId).filter(Boolean))] as string[];
  if (!orgIds.length) return list;
  const orgs = await prisma.organization.findMany({
    where: { id: { in: orgIds }, directorEmployeeId: { not: null } },
    select: { directorEmployeeId: true },
  });
  const headEmpIds = new Set(orgs.map((o) => o.directorEmployeeId as string));
  return list.map((e: any) => ({ ...e, isHeadEmployee: headEmpIds.has(e.id) }));
}


export async function attachEmployeeOrgs(list: any[]) {
  const userIds = [...new Set(list.map((e: any) => e.userId).filter(Boolean))] as string[];
  const byUser = new Map<string, { organizationId: string | null; organizationName: string | null }>();
  if (userIds.length) {
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true, organizationId: true,
        memberships: { include: { organization: { select: { name: true, shortName: true } } } },
      },
    });
    for (const u of users as any[]) {
      const m = u.memberships?.find((x: any) => x.organizationId === u.organizationId)?.organization;
      byUser.set(u.id, {
        organizationId: u.organizationId ?? null,
        organizationName: m ? (m.shortName || m.name) : null,
      });
    }
  }
  return list.map((e: any) => {
    const own = e.organization ? { organizationId: e.organization.id, organizationName: e.organization.shortName || e.organization.name } : null;
    const fromUser = e.userId ? (byUser.get(e.userId) ?? null) : null;
    return { ...e, userOrganization: own ?? fromUser };
  });
}

app.get('/api/employees', authMiddleware, async (c) => {
  const scope = await getUserOrgScope(c.get('user').userId);
  const where: any = {};
  if (scope.orgId) where.organizationId = scope.orgId; else where.organizationId = null;
  const employees = await prisma.employee.findMany({ where, include: employeeInclude, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] });
  // Руководитель организации — на первом месте списка сотрудников
  const withFlags = await attachHeadFlags(await attachEmployeeOrgs(employees.map(publicEmployee)));
  withFlags.sort((a: any, b: any) => (b.isHeadEmployee ? 1 : 0) - (a.isHeadEmployee ? 1 : 0));
  return c.json(withFlags);
});

app.get('/api/employees/:id', authMiddleware, async (c) => {
  const scope = await getUserOrgScope(c.get('user').userId);
  const employee = await prisma.employee.findUnique({ where: { id: c.req.param('id') }, include: employeeInclude });
  if (!employee) return c.json({ error: 'Not found' }, 404);
  // Мультиорганизационность: чужую организацию не показываем (админу — все)
  if (employee.organizationId && employee.organizationId !== scope.orgId && scope.role !== 'admin') {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }
  // Карточка сотрудника: все организации привязанной учётной записи
  // (активная — где пользователь был в последний раз)
  const [enriched] = await attachHeadFlags(await attachEmployeeOrgs([publicEmployee(employee)]));
  if (employee.userId) {
    const acc = await prisma.user.findUnique({
      where: { id: employee.userId },
      include: { memberships: { include: { organization: true } } },
    });
    if (acc) {
      const full = await withUserOrgs(acc, dedupeOrgs(acc));
      (enriched as any).userOrganizations = full.organizations;
    }
  }
  return c.json(enriched);
});

app.get('/api/employees/:id/history', authMiddleware, async (c) => {
  const history = await prisma.historyRecord.findMany({
    where: { entityType: 'employee', entityId: c.req.param('id') },
    orderBy: { createdAt: 'desc' },
  });
  return c.json(history.map(publicHistory));
});


export const employeeInclude = { position: true, department: true, branch: true, equipment: true, organization: { select: { id: true, name: true, shortName: true } }, linkedUser: { select: { id: true, fullName: true, email: true } } } as const;

// Столбец «Организация» в списке сотрудников: приоритет — организация, к которой
// привязана карточка сотрудника (employee.organizationId); если карточка без
// организации и есть учётная запись — актуальная организация из её последней сессии.
/** Помечает сотрудников, выбранных руководителями организации: золотая
 * звёздочка в UI + подъём на первое место в списке сотрудников. */

export async function syncEmployeeUserLink(employeeId: string): Promise<void> {
  const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!emp) return;
  let userId: string | null = emp.userId ?? null;
  // привязка сохранена, но пользователь исчез — чистим висячую ссылку
  if (userId && !(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
    userId = null;
    await prisma.employee.update({ where: { id: emp.id }, data: { userId: null } }).catch(() => {});
  }
  if (!userId && emp.email) {
    const user = await prisma.user.findFirst({ where: { email: emp.email } });
    if (user) {
      const taken = await prisma.employee.findFirst({ where: { userId: user.id, id: { not: emp.id } } });
      if (!taken) {
        userId = user.id;
        await prisma.employee.update({ where: { id: emp.id }, data: { userId: user.id } });
      }
    }
  }
  if (userId) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { avatar: true } });
    if (user && (emp.avatar ?? null) !== (user.avatar ?? null)) {
      await prisma.employee.update({ where: { id: emp.id }, data: { avatar: user.avatar ?? null } });
    }
  }
}

app.post('/api/employees', authMiddleware, requireRole(EMPLOYEE_MANAGE_ROLES), async (c) => {
  const parsed = employeeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные сотрудника' }, 400);
  }
  const currentUser = c.get('user');
  const data = parsed.data;
  const scope = await getUserOrgScope(currentUser.userId);

  // Организация сотрудника: admin/hr_specialist могут явно указать любую
  // существующую организацию; по умолчанию — активная организация автора.
  let targetOrgId: string | null = scope.orgId;
  if (data.organizationId) {
    const org = await prisma.organization.findUnique({ where: { id: data.organizationId }, select: { id: true } });
    if (!org) return c.json({ error: 'Выбранная организация не найдена' }, 400);
    targetOrgId = org.id;
  }

  // Справочники должны принадлежать целевой организации (или быть общими)
  const positionId = await resolveRef('position', data.positionId, targetOrgId);
  const departmentId = await resolveRef('department', data.departmentId, targetOrgId);
  // Филиал необязателен: пустое/некорректное значение => null (сотрудник без филиала)
  const branchId = await resolveRefOrNull('branch', data.branchId ?? undefined, targetOrgId) ?? null;
  if (!positionId || !departmentId) {
    return c.json({ error: 'Справочники (должность/отдел) выбраны некорректно для выбранной организации' }, 400);
  }

  const employee = await prisma.employee.create({
    data: {
      organizationId: targetOrgId,
      firstName: data.firstName,
      lastName: data.lastName,
      middleName: data.middleName ?? null,
      email: data.email ?? null,
      workPhone: data.workPhone ?? null,
      internalPhone: data.internalPhone ?? null,
      personalPhone: data.personalPhone ?? null,
      hireDate: data.hireDate,
      birthDate: data.birthDate ?? null,
      userId: data.userId ?? null,
      isEmployed: data.isEmployed ?? true,
      floor: data.floor ?? null,
      room: data.room ?? null,
      notes: data.notes ?? null,
      positionId,
      departmentId,
      branchId,
      updatedById: currentUser.userId,
    },
    include: employeeInclude,
  });

  const name = `${employee.lastName} ${employee.firstName} ${employee.middleName || ''}`.trim();
  await createHistoryEntry('employee', employee.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'employee', employee.id, name, `Создан сотрудник "${name}"`, c.req.header('x-forwarded-for'));

  // п.1: автопривязка к пользователю по e-mail + автосинхронизация аватара (п.2)
  await syncEmployeeUserLink(employee.id);

  return c.json(publicEmployee(await prisma.employee.findUnique({ where: { id: employee.id }, include: employeeInclude })), 201);
});

app.put('/api/employees/:id', authMiddleware, requireRole(EMPLOYEE_MANAGE_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = employeeSchema.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Некорректные данные' }, 400);
  }
  const currentUser = c.get('user');

  const old = await prisma.employee.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  const scope = await getUserOrgScope(currentUser.userId);
  if (old.organizationId && old.organizationId !== scope.orgId && scope.role !== 'admin') {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }

  const newData: any = { ...parsed.data };
  if (newData.hireDate && !(newData.hireDate instanceof Date)) newData.hireDate = new Date(newData.hireDate);
  if ('birthDate' in newData && newData.birthDate && !(newData.birthDate instanceof Date)) newData.birthDate = new Date(newData.birthDate);
  // п. привязка сотрудника к организации (admin / hr_specialist):
  // проверяем существование; справочники подбираем под целевую организацию.
  let targetOrgId: string | null = old.organizationId ?? scope.orgId;
  if ('organizationId' in newData) {
    if (newData.organizationId) {
      const org = await prisma.organization.findUnique({ where: { id: newData.organizationId }, select: { id: true } });
      if (!org) return c.json({ error: 'Выбранная организация не найдена' }, 400);
      targetOrgId = org.id;
      newData.organizationId = org.id;
    } else {
      // Явно выбрано «Без организации» — отвязываем карточку от организации
      targetOrgId = null;
      newData.organizationId = null;
    }
  } else {
    delete newData.organizationId;
  }
  // п.1: проверка привязки пользователя (нельзя занять чужую; несуществующий => null)
  if ('userId' in newData && newData.userId) {
    const targetUser = await prisma.user.findUnique({ where: { id: newData.userId }, select: { id: true } });
    if (!targetUser) return c.json({ error: 'Выбранный пользователь не найден' }, 400);
    const takenBy = await prisma.employee.findFirst({ where: { userId: newData.userId, id: { not: id } }, select: { id: true, lastName: true, firstName: true } });
    if (takenBy) return c.json({ error: `Этот пользователь уже привязан к сотруднику ${takenBy.lastName} ${takenBy.firstName}` }, 400);
  }
  if ('positionId' in newData) newData.positionId = await resolveRef('position', newData.positionId, targetOrgId) ?? old.positionId;
  if ('departmentId' in newData) newData.departmentId = await resolveRef('department', newData.departmentId, targetOrgId) ?? old.departmentId;
  if ('branchId' in newData) newData.branchId = await resolveRefOrNull('branch', newData.branchId ?? undefined, targetOrgId) ?? null;
  newData.updatedById = currentUser.userId;

  const employee = await prisma.employee.update({ where: { id }, data: newData, include: employeeInclude });

  // п.1/п.2: автопривязка по e-mail и синхронизация аватара сотрудника с пользователем
  await syncEmployeeUserLink(id);

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'employee',
    entityId: id,
    entityName: `${employee.lastName} ${employee.firstName}`,
    oldObj: old as any,
    newData,
  });

  return c.json(publicEmployee(employee));
});

app.delete('/api/employees/:id', authMiddleware, requireRole(EMPLOYEE_MANAGE_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.employee.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);
  const scope = await getUserOrgScope(currentUser.userId);
  if (old.organizationId && old.organizationId !== scope.orgId && scope.role !== 'admin') {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }

  await prisma.employee.delete({ where: { id } });
  await writeAudit(currentUser, 'delete', 'employee', id, `${old.lastName} ${old.firstName}`, `Удалён сотрудник "${old.lastName} ${old.firstName}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// ============================================================
// Equipment Routes
// ============================================================
// Косяк 5: пустые строки и строковые "null"/"undefined" из форм превращаем в null,
// иначе zod отклоняет весь объект с невнятной ошибкой «Некорректные данные».

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

// Вход с 2FA: после успешной пары email+пароль выдаётся короткоживущий
// challenge-токен (5 минут), по которому подтверждается код из письма.

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  fullName: z.string().min(2),
});


export async function headFlagsByUserId(userIds: string[]): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (!userIds.length) return result;
  const emps = await prisma.employee.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, userId: true, organizationId: true },
  });
  const orgIds = [...new Set(emps.map((e) => e.organizationId).filter(Boolean))] as string[];
  if (!orgIds.length) return result;
  const heads = await prisma.organization.findMany({
    where: { id: { in: orgIds }, directorEmployeeId: { not: null } },
    select: { directorEmployeeId: true },
  });
  const headEmpIds = new Set(heads.map((h) => h.directorEmployeeId as string));
  for (const e of emps) result.set(e.userId as string, headEmpIds.has(e.id));
  return result;
}

// ВАЖНО (баг «бесконечное Сохранение…»): схема должна быть строгой — любые
// лишние поля (например, computed-поля GET /organizations: directorName,
// directorPosition, createdBy, updatedBy, createdAt, updatedAt) отклоняются с
// понятной клиентской ошибкой 400 вместо «тихого» падения на Prisma
// (Unknown argument → unhandled rejection → HTTP-запрос зависает навсегда).

export async function getUserOrgIds(userId: string): Promise<string[]> {
  const rows = await prisma.userOrganization.findMany({ where: { userId }, select: { organizationId: true } });
  return rows.map((r) => r.organizationId);
}

// Гарантирует наличие записей членства пользователя в списке организаций
// (включая активную). Используется при самовступлении через переключение
// организации, а также как «мост» для данных, созданных до миграции:
// если у пользователя ещё нет ни одного членства, его текущая организация
// становится членством автоматически.

export async function ensureMemberships(userId: string, organizationIds: Array<string | null | undefined>): Promise<void> {
  const ids = [...new Set(organizationIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  await prisma.userOrganization.createMany({
    data: ids.map((organizationId) => ({ userId, organizationId })),
    skipDuplicates: true,
  }).catch(() => {});
}

// Организации, в которых пользователь был привязан исторически (до внедрения
// таблицы членства): собираем из журнала изменений поля «организация».
// Нужны для «мягкой миграции»: при первом обращении к карточке пользователя
// прежние организации становятся его членствами.

export const TWO_FACTOR_SECRET = new TextEncoder().encode(
  crypto.createHash('sha256').update(`${JWT_SECRET_RAW ?? 'dev_only_secret_do_not_use_in_production'}:2fa`).digest('hex'),
);
// Все подтверждения в системе — только 6-значные цифровые коды на e-mail
// (регистрация, смена данных профиля, вход при включённой 2FA). Ссылки-
// подтверждения из писем убраны.


export function publicVM(vm: any): any {
  return {
    ...vm,
    createdAt: isoDate(vm.createdAt),
    updatedAt: isoDate(vm.updatedAt),
    hostServer: vm.hostServer ? publicEquipmentBrief(vm.hostServer) : (vm.hostServer === null ? null : vm.hostServer),
    responsibleEmployee: briefEmp(vm.responsibleEmployee),
    serviceResponsibleEmployee: briefEmp(vm.serviceResponsibleEmployee),
    // МОЛ убран из ВМ: логическая сущность не может быть на мат. подотчёте
    materiallyResponsibleEmployee: undefined,
    materiallyResponsibleEmployeeId: undefined,
    networkInterfaces: (vm.networkInterfaces || []).map((ni: any) => ({ ...ni, createdAt: isoDate(ni.createdAt), updatedAt: isoDate(ni.updatedAt) })),
    services: (vm.services || []).map((sv: any) => ({ ...sv, createdAt: isoDate(sv.createdAt), updatedAt: isoDate(sv.updatedAt) })),
    databases: (vm.databases || []).map((db: any) => ({ ...db, createdAt: isoDate(db.createdAt), updatedAt: isoDate(db.updatedAt) })),
  };
}


export class VmHostError extends Error {}

export async function assertVmHostIsHypervisor(hostServerId: string | null | undefined): Promise<string | null> {
  if (!hostServerId) return hostServerId ?? null;
  const host = await prisma.equipment.findUnique({ where: { id: hostServerId }, select: { serverRole: true, category: true, name: true } });
  if (!host) {
    throw new VmHostError('Выбранный хост-сервер не найден (возможно, удалён). Обновите страницу и выберите существующий хост.');
  }
  // Явно запрещённые роли: кластер, СХД, консоль управления
  if (host.serverRole === 'cluster') {
    throw new VmHostError(`«${host.name}» — это кластер виртуализации, а не физический хост. ВМ размещаются на конкретных хостах, а принадлежность к кластеру определяется автоматически по хосту.`);
  }
  if (host.serverRole === 'storage') {
    throw new VmHostError(`«${host.name}» — СХД (система хранения), на ней нельзя разместить ВМ. Выберите сервер-хост.`);
  }
  if (host.serverRole === 'management_console') {
    throw new VmHostError(`«${host.name}» — консоль управления гипервизором, а не хост размещения. ВМ нельзя разместить на консоли — выберите сервер-хост.`);
  }
  // Оборудование не-серверного типа тоже не может быть хостом
  if (host.category !== 'server') {
    throw new VmHostError(`«${host.name}» не является сервером и не может быть хостом для ВМ. Выберите физический сервер.`);
  }
  return hostServerId;
}
