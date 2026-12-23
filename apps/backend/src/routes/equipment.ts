// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================
import { ASSIGN_ROLES, EQUIPMENT_CREATE_ROLES, EQUIPMENT_MANAGE_ROLES, SERVER_ROLES, app, applyUpdate, authMiddleware, createHistoryEntry, equipmentVisibilityWhere, getMyEmployeeInfo, getUserOrgScope, isInfraEquipment, prisma, publicEquipmentBrief, publicHistory, requireRole, resolveRef, roleOf, writeAudit, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: equipment
// ============================================================

// ============================================================
// Equipment Routes
// ============================================================
// Косяк 5: пустые строки и строковые "null"/"undefined" из форм превращаем в null,
// иначе zod отклоняет весь объект с невнятной ошибкой «Некорректные данные».
const emptyToNull = (v: any) => {
  if (typeof v === 'string' && (v.trim() === '' || v === 'null' || v === 'undefined')) return null;
  return v;
};
const numOrEmpty = (schema: any) =>
  z.preprocess((v) => (emptyToNull(v) === null ? undefined : v), schema.optional().nullable());
const strOrEmpty = (schema: any) =>
  z.preprocess(emptyToNull, schema.optional().nullable());

// Кластер виртуализации — логическая сущность: у него нет физической инвентарной
// карточки (серийного/инвентарного номера), поэтому для этой роли они необязательны.
const CLUSTER_ROLE = 'cluster';
const equipmentSchema = z.object({
  name: z.string().min(1, 'Укажите наименование'),
  category: z.enum(['computer', 'monitor', 'peripheral', 'furniture', 'server', 'storage', 'virtual_machine', 'network', 'phone', 'other']),
  serialNumber: strOrEmpty(z.string()),
  inventoryNumber: strOrEmpty(z.string()),
  brand: strOrEmpty(z.string()),
  model: strOrEmpty(z.string()),
  purchaseDate: z.preprocess((v) => (emptyToNull(v) === null ? undefined : v), z.coerce.date().optional().nullable()),
  writeOffDate: z.preprocess((v) => (emptyToNull(v) === null ? undefined : v), z.coerce.date().optional().nullable()),
  // Совместимость со старыми данными (миграция переносит значения позже):
  // API принимает и старые, и новые значения; нормализация — в normalizeCondition.
  condition: z.enum([
    'exploitation', 'exploitation_restricted', 'reserve', 'repair', 'removed_from_register', 'lost_stolen', 'unfit', 'for_writeoff',
    // legacy-значения (до миграции 20261104_equipment_status_model)
    'new', 'good', 'satisfactory', 'needs_repair', 'written_off',
  ]).optional(),
  // Дефект/причина ограничений: обязателен при статусе «Эксплуатация с ограничениями»
  // (проверка обязательности — на уровне маршрутов create/update, см. defectRequiredError).
  defectNote: strOrEmpty(z.string()),
  assignedToEmployeeId: strOrEmpty(z.string()),
  // МОЛ (материально ответственное лицо) — сотрудник, на подотчёте которого
  // числится это оборудование
  materiallyResponsibleEmployeeId: strOrEmpty(z.string()),
  // Место размещения: филиал (branchId) или ЦОД (dataCenterId).
  // Для физической техники обязателен филиал; для кластеров допустим ЦОД
  // (арендованные/облачные мощности) — проверка «ровно одного из двух» ниже по serverRole.
  branchId: strOrEmpty(z.string()),
  dataCenterId: strOrEmpty(z.string()),
  locationType: strOrEmpty(z.enum(['branch', 'data_center'])),
  floor: strOrEmpty(z.string()),
  room: strOrEmpty(z.string()),
  serverRole: z.enum(['hypervisor_host', 'storage', 'management_console', 'standalone', 'cluster']).optional().nullable(),
  hypervisorName: strOrEmpty(z.string()),
  clusterName: strOrEmpty(z.string()),
  hypervisorVersion: strOrEmpty(z.string()),
  storageType: z.enum(['san', 'nas', 'hci']).optional().nullable(),
  storageProtocol: z.enum(['iscsi', 'fc', 'fcoe', 'nfs', 'smb', 'sas', 'nvmeof', 'vsan', 'ceph']).optional().nullable(),
  // Объёмы хранятся в ГБ; дробные значения (ввод через запятую) допускаются
  storageCapacityGB: numOrEmpty(z.number().min(0)),
  cpuCores: numOrEmpty(z.number().int().min(0)),
  ramGB: numOrEmpty(z.number().min(0)),
  diskGB: numOrEmpty(z.number().min(0)),
  /** Кластер-сервер, внутрь которого помещается этот сервер/СХД (косяк 11) */
  parentClusterId: strOrEmpty(z.string()),
  notes: strOrEmpty(z.string()),
  // Организация — только для администраторов (используется на странице
  // «Статистика», где сводка собирается по всем организациям сразу).
  // Обычный поток UI организацию не передаёт; для не-админов поле вырезается.
  organizationId: z.string().uuid().optional().nullable(),
});

const equipmentInclude = { assignedToEmployee: true, materiallyResponsibleEmployee: true, branch: true, dataCenter: true } as const;

// Переходный период деплоя: контейнер backend может подняться раньше, чем к
// БД применится новая CHECK-конструкция/миграция переноса (или db push на
// старой колонке без defect_note). Чтобы POST/PUT не падали с 500 из-за
// legacy-значений состояния, нормализуем их в новую статусную модель —
// так же, как это делает миграция 20261104_equipment_status_model.
const LEGACY_CONDITION_MAP: Record<string, string> = {
  new: 'exploitation',
  good: 'exploitation',
  satisfactory: 'exploitation_restricted',
  needs_repair: 'repair',
  written_off: 'for_writeoff',
};
function normalizeCondition(value: string | null | undefined): string | null | undefined {
  if (!value) return value;
  return LEGACY_CONDITION_MAP[value] ?? value;
}

// Статусная модель оборудования: «Эксплуатация с ограничениями» требует указать
// дефект или причину ограничений (defectNote). Возвращает текст ошибки либо null.
function defectRequiredError(condition: string | null | undefined, defectNote: string | null | undefined): string | null {
  if (condition === 'exploitation_restricted' && !String(defectNote ?? '').trim()) {
    return 'Для статуса «Эксплуатация с ограничениями» укажите дефект или причину ограничений';
  }
  return null;
}

// ============================================================
// Серверы виртуализации: роли, кластеры и проверки целостности
// ============================================================
const VIRT_ROLES = ['hypervisor_host', 'storage', 'management_console', 'cluster'];

/** Жёсткой привязки ВМ к гипервизору нет: ВМ может жить на любом сервере —
 *  хосте кластера, автономном сервере без роли («как обычный компьютер, на
 *  котором подняли пару виртуалок»). Запрещены только заведомо неподходящие
 *  сущности: сам кластер (логическая сущность), СХД и консоль управления. */
async function assertVmHostIsHypervisor(hostServerId: string | null | undefined): Promise<string | null> {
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
class VmHostError extends Error {}

/** Родительский объект должен быть кластером-СУЩНОСТЬЮ (serverRole === 'cluster'
 *  без собственного parentClusterId). Хосты кластера (тоже роль 'cluster', но
 *  с parentClusterId) родителем быть не могут. */
async function assertClusterEntity(id: string, what = 'Кластер'): Promise<void> {
  const cl = await prisma.equipment.findUnique({ where: { id }, select: { serverRole: true, parentClusterId: true } });
  if (!cl || cl.serverRole !== 'cluster' || cl.parentClusterId) {
    throw new VmHostError(`${what} должен быть кластером виртуализации (сущностью «Кластер»).`);
  }
}

/** Кластер-сущность не может быть помещён внутрь другого кластера; хосты
 *  кластера (сущности «Хост», тоже роль 'cluster') допускаются как члены:
 *  вложенность запрещена только для кластеров-сущностей (без parentClusterId). */
async function validateParentCluster(id: string | null | undefined, selfId?: string): Promise<string | null> {
  if (!id || id.trim() === '') return null;
  if (selfId && id === selfId) throw new VmHostError('Кластер не может включать сам себя.');
  const pc = await prisma.equipment.findUnique({ where: { id }, select: { serverRole: true, parentClusterId: true } });
  if (!pc) return null;
  if (pc.serverRole !== 'cluster') throw new VmHostError('Родительский кластер должен иметь роль «Кластер виртуализации».');
  if (pc.parentClusterId) throw new VmHostError('Вложенность кластеров не поддерживается: выбранный родительский кластер сам входит в другой кластер.');
  if (selfId) {
    const child = await prisma.equipment.findUnique({ where: { id: selfId }, select: { serverRole: true, parentClusterId: true } });
    // Сущность-кластер не может становиться членом другого кластера
    if (child && child.serverRole === 'cluster' && !child.parentClusterId) {
      throw new VmHostError('Кластер-сущность не может входить в другой кластер — внутрь кластера помещаются только хосты, СХД и консоли управления.');
    }
    // Хост кластера не может становиться родителем этого же кластера — цикл
    if (child && child.parentClusterId === id) throw new VmHostError('Нельзя поместить кластер внутрь его же члена — циклическая вложенность.');
  }
  return id;
}

function normalizeDateField(v: any) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return v instanceof Date ? v : new Date(v);
}

/** Состав кластера из ClusterForm (__members): выбранные хосты/СХД/консоли
 *  управления получают parentClusterId, снятые участники — отвязываются.
 *  Применяется после создания/обновления кластера в одной транзакции. */
async function applyClusterMembers(clusterId: string, orgId: string | null, membersRaw: unknown) {
  const memberIds = Array.from(new Set(Array.isArray(membersRaw) ? membersRaw.filter((x): x is string => typeof x === 'string' && !!x) : []));
  // В выборку попадают только единицы оборудования той же организации с «кластерной» ролью
  await prisma.$transaction(async (tx) => {
    if (memberIds.length > 0) {
      const valid = await tx.equipment.findMany({
        where: { id: { in: memberIds }, organizationId: orgId, serverRole: { in: ['cluster', 'hypervisor_host', 'storage', 'management_console'] } },
        select: { id: true, parentClusterId: true },
      });
      // Привязываем только свободные железо и текущих участников этого кластера.
      // Единицы из ДРУГОГО кластера не перетягиваем молча — иначе состав чужого
      // кластера изменился бы без ведома его владельца («перехват» железа).
      const transferableIds = valid.filter((v) => !v.parentClusterId || v.parentClusterId === clusterId).map((v) => v.id);
      const skipped = valid.length - transferableIds.length;
      if (transferableIds.length > 0) {
        await tx.equipment.updateMany({ where: { id: { in: transferableIds } }, data: { parentClusterId: clusterId } });
      }
      if (skipped > 0) {
        throw new VmHostError(`Некоторые выбранные единицы уже состоят в другом кластере — освободите их в карточке того кластера (или через форму другого кластера), затем повторите сохранение.`);
      }
    }
    // Бывшие участники, которые были сняты галочкой в форме, отвязываются от кластера
    await tx.equipment.updateMany({
      where: { parentClusterId: clusterId, ...(memberIds.length > 0 ? { id: { notIn: memberIds } } : {}) },
      data: { parentClusterId: null },
    });
  });
}

app.get('/api/equipment', authMiddleware, async (c) => {
  const scope = await getUserOrgScope(c.get('user').userId);
  const where: any = {};
  if (scope.orgId) where.organizationId = scope.orgId; else where.organizationId = null;
  // Иерархия видимости: обычный сотрудник — только своё закреплённое оборудование,
  // начальник отдела — всё оборудование отдела, «Руководство» — всё оборудование организации.
  const vis = await equipmentVisibilityWhere(c.get('user').userId, scope.role, scope.orgId);
  if (vis) Object.assign(where, vis);
  // Фильтр по МОЛ (?molEmployeeId=<id>): материально ответственные лица могут
  // отобрать в общем списке только подотчётное им оборудование. Значение
  // 'me' — текущий сотрудник (для ролей без карточек other-фильтрация не применяется).
  const molParam = c.req.query('molEmployeeId');
  if (molParam) {
    let molId = molParam === 'me' ? null : molParam;
    if (molParam === 'me') {
      const meEmp = await getMyEmployeeInfo(c.get('user').userId, scope.orgId);
      molId = meEmp?.id ?? null;
    }
    if (molId) where.materiallyResponsibleEmployeeId = molId;
  }
  const items = await prisma.equipment.findMany({ where, include: equipmentInclude, orderBy: { createdAt: 'desc' } });
  return c.json(items.map(publicEquipmentBrief));
});

app.get('/api/equipment/:id', authMiddleware, async (c) => {
  const scope = await getUserOrgScope(c.get('user').userId);
  const item = await prisma.equipment.findUnique({ where: { id: c.req.param('id') }, include: equipmentInclude });
  if (!item) return c.json({ error: 'Not found' }, 404);
  if (item.organizationId && item.organizationId !== scope.orgId && scope.role !== 'admin') {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }
  // Иерархия видимости: карточка доступна только тем, кто видит единицу в списке
  const vis = await equipmentVisibilityWhere(c.get('user').userId, scope.role, scope.orgId);
  if (vis) {
    const ids = (vis as any).OR[0].assignedToEmployeeId.in as string[];
    const linked = (item.assignedToEmployeeId && ids.includes(item.assignedToEmployeeId))
      || (item.materiallyResponsibleEmployeeId && ids.includes(item.materiallyResponsibleEmployeeId));
    if (!linked) return c.json({ error: 'Оборудование не закреплено за вами или вашим отделом' }, 403);
  }
  return c.json(publicEquipmentBrief(item));
});

app.get('/api/equipment/:id/history', authMiddleware, async (c) => {
  const history = await prisma.historyRecord.findMany({
    where: { entityType: 'equipment', entityId: c.req.param('id') },
    orderBy: { createdAt: 'desc' },
  });
  return c.json(history.map(publicHistory));
});

// Создание оборудования: admin + sysadmin (инфраструктурная техника).
// Специалист по кадрам новых карточек не создаёт (EQUIPMENT_CREATE_ROLES).
app.post('/api/equipment', authMiddleware, requireRole([...EQUIPMENT_CREATE_ROLES, 'sysadmin']), async (c) => {
  const body = await c.req.json().catch(() => null);
  // ClusterForm передаёт состав кластера служебным полем __members — извлекаем его
  // до валидации схемы (в equipmentSchema его нет).
  let requestedMembers: string[] | null = Array.isArray(body?.__members) ? body.__members : null;
  if (body && '__members' in body) delete body.__members;
  // Хосты кластера (сущности «Хост», роль 'cluster') помещаются внутрь кластера-
  // сущности через parentClusterId. Кластер-сущность (без parentClusterId) внутрь
  // другого кластера не пускаем — иначе он бы исчез из верхнего уровня списка.
  if (Array.isArray(body?.__hostIds)) {
    const hostIds: string[] = body.__hostIds.filter((x: unknown): x is string => typeof x === 'string' && !!x);
    if (hostIds.length > 0) {
      const hosts = await prisma.equipment.findMany({
        where: { id: { in: hostIds }, serverRole: 'cluster', parentClusterId: null },
        select: { id: true },
      });
      if (hosts.length > 0) {
        requestedMembers = [...(requestedMembers ?? []), ...hosts.map((h) => h.id)];
      }
    }
    delete body.__hostIds;
  }
  const parsed = equipmentSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message && first.message !== 'Invalid input' ? `Некорректные данные оборудования: ${first.message}` : 'Некорректные данные оборудования' }, 400);
  }
  const currentUser = c.get('user');
  const data = parsed.data;
  const scope = await getUserOrgScope(currentUser.userId);

  // sysadmin может заводить карточки инфраструктурной техники (серверы/кластеры/СХД),
  // уточняя данные у МОЛ; офисное оборудование (serverRole не задан) ему недоступно.
  if (!EQUIPMENT_CREATE_ROLES.includes(roleOf(c)) && !isInfraEquipment(data.serverRole)) {
    return c.json({ error: 'Недостаточно прав: системному администратору доступно только создание серверов и кластеров' }, 403);
  }

  // Разграничение двух сущностей с кодом роли 'cluster' (см. PUT): кластер-
  // СУЩНОСТЬ создаётся без parentClusterId (логический агрегатор); «Хост» —
  // физическая инвентарная карточка, создаётся сразу внутри кластера
  // (parentClusterId задан). Определяем по переданному родителю до валидации.
  const createParentRef = await resolveRef('equipment', data.parentClusterId ?? undefined).catch(() => null);
  const isCreateClusterEntity = data.serverRole === CLUSTER_ROLE && !createParentRef;

  // Серийный/инвентарный номера обязательны для физической техники;
  // кластер виртуализации — логическая сущность, у него их может не быть.
  if (!isCreateClusterEntity) {
    if (!data.serialNumber?.trim()) return c.json({ error: 'Укажите серийный номер' }, 400);
    if (!data.inventoryNumber?.trim()) return c.json({ error: 'Укажите инвентарный номер' }, 400);
  }

  // Статус «Эксплуатация с ограничениями» требует указать дефект/причину ограничений.
  {
    const defectErr = defectRequiredError(normalizeCondition(data.condition) ?? 'exploitation', data.defectNote);
    if (defectErr) return c.json({ error: defectErr }, 400);
  }

  // Место размещения: филиал ИЛИ ЦОД. В ЦОД (арендованные/облачные мощности)
  // может размещаться любая инфраструктурная техника: и кластеры, и физические
  // серверы (хосты, СХД, консоли управления), поэтому роль здесь не ограничиваем.
  let branchId: string | null = null;
  let dataCenterId: string | null = null;
  let locationType: string | null = null;
  const hasBranch = !!data.branchId?.trim();
  const hasDC = !!data.dataCenterId?.trim();
  if (hasBranch && hasDC) return c.json({ error: 'Выберите что-то одно: филиал или ЦОД' }, 400);
  if (hasDC) {
    dataCenterId = await resolveRef('dataCenter', data.dataCenterId!);
    if (!dataCenterId) return c.json({ error: 'ЦОД выбран некорректно' }, 400);
    locationType = 'data_center';
  } else if (hasBranch) {
    branchId = await resolveRef('branch', data.branchId!);
    if (!branchId) return c.json({ error: 'Филиал выбран некорректно' }, 400);
    locationType = 'branch';
  } else if (data.serverRole === CLUSTER_ROLE) {
    return c.json({ error: 'Выберите место размещения: филиал или ЦОД' }, 400);
  } else {
    return c.json({ error: 'Выберите филиал' }, 400);
  }
  const assignedToEmployeeId = await resolveRef('employee', data.assignedToEmployeeId);
  // Кластер — логическая сущность (совокупность другого оборудования и консоли
  // управления), не материальный объект учёта: МОЛ, инвентарный и серийный
  // номера у него отсутствуют гарантированно на уровне API.
  const materiallyResponsibleEmployeeId = data.serverRole === CLUSTER_ROLE
    ? null
    : await resolveRef('employee', data.materiallyResponsibleEmployeeId);
  if (data.serverRole === CLUSTER_ROLE) {
    data.serialNumber = null;
    data.inventoryNumber = null;
  }

  const duplicate = data.inventoryNumber ? await prisma.equipment.findUnique({ where: { inventoryNumber: data.inventoryNumber } }) : null;
  if (duplicate) {
    return c.json({ error: 'Инвентарный номер уже используется' }, 409);
  }

  // Кластер (serverRole === 'cluster') не может быть помещён внутрь другого кластера,
  // не может включать сам себя и не может находиться внутри собственного члена.
  if (data.serverRole === CLUSTER_ROLE) data.parentClusterId = null;
  let parentClusterId: string | null = null;
  try {
    parentClusterId = await validateParentCluster(await resolveRef('equipment', data.parentClusterId));
  } catch (e) {
    if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
    throw e;
  }

  const item = await prisma.equipment.create({
    data: {
      organizationId: scope.orgId,
      name: data.name,
      category: data.category,
      serialNumber: data.serialNumber ?? null,
      inventoryNumber: data.inventoryNumber ?? null,
      brand: data.brand ?? null,
      model: data.model ?? null,
      condition: normalizeCondition(data.condition) ?? 'exploitation',
      defectNote: data.defectNote ?? null,
      floor: data.floor ?? null,
      room: data.room ?? null,
      serverRole: data.serverRole ?? null,
      hypervisorName: data.hypervisorName ?? null,
      clusterName: data.clusterName ?? null,
      hypervisorVersion: data.hypervisorVersion ?? null,
      storageType: data.storageType ?? null,
      storageProtocol: data.storageProtocol ?? null,
      storageCapacityGB: data.storageCapacityGB ?? null,
      parentClusterId,
      cpuCores: data.cpuCores ?? null,
      ramGB: data.ramGB ?? null,
      diskGB: data.diskGB ?? null,
      notes: data.notes ?? null,
      branchId,
      dataCenterId,
      locationType,
      assignedToEmployeeId,
      materiallyResponsibleEmployeeId,
      purchaseDate: normalizeDateField(data.purchaseDate),
      writeOffDate: normalizeDateField(data.writeOffDate),
      updatedById: currentUser.userId,
    },
    include: equipmentInclude,
  });

  await createHistoryEntry('equipment', item.id, currentUser.fullName);
  // Состав кластера (ClusterForm): привязка выбранных хостов/СХД/консолей управления
  if (requestedMembers !== null && item.serverRole === CLUSTER_ROLE) {
    try {
      await applyClusterMembers(item.id, item.organizationId, requestedMembers);
    } catch (e) {
      if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
      console.error('applyClusterMembers(create) failed:', e);
      return c.json({ error: 'Не удалось применить состав кластера' }, 400);
    }
  }
  // У логических сущностей (кластеров) инвентарного номера может не быть —
  // не печатаем в аудите «инв. null».
  const invLabel = item.inventoryNumber ? ` (инв. ${item.inventoryNumber})` : '';
  await writeAudit(currentUser, 'create', 'equipment', item.id, item.name, `Добавлено оборудование "${item.name}"${invLabel}`, c.req.header('x-forwarded-for'));

  return c.json(publicEquipmentBrief(item), 201);
});

// sysadmin допускается (см. проверку isInfraEquipment ниже): может править карточки серверов/кластеров
app.put('/api/equipment/:id', authMiddleware, requireRole([...EQUIPMENT_MANAGE_ROLES, 'sysadmin']), async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => null);
  // ClusterForm передаёт состав кластера служебным полем __members — извлекаем до валидации
  let requestedMembers: string[] | null = Array.isArray(body?.__members) ? body.__members : null;
  if (body && '__members' in body) delete body.__members;
  // Хосты кластера (сущности «Хост», роль 'cluster') — как в POST: добавляются в состав
  if (Array.isArray(body?.__hostIds)) {
    const hostIds: string[] = body.__hostIds.filter((x: unknown): x is string => typeof x === 'string' && !!x);
    if (hostIds.length > 0) {
      requestedMembers = [...(requestedMembers ?? []), ...hostIds];
    }
    delete body.__hostIds;
  }
  const parsed = equipmentSchema.partial().safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message && first.message !== 'Invalid input' ? `Некорректные данные: ${first.message}` : 'Некорректные данные' }, 400);
  }
  const currentUser = c.get('user');

  const old = await prisma.equipment.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  // sysadmin может править только инфраструктурную технику (серверы/кластеры/СХД —
  // роль в виртуализации задана у текущего ИЛИ запрашиваемого значения);
  // офисное оборудование остаётся за admin+HR.
  const resultingServerRole = 'serverRole' in parsed.data ? parsed.data.serverRole : old.serverRole;
  if (!EQUIPMENT_MANAGE_ROLES.includes(roleOf(c)) && !isInfraEquipment(old.serverRole) && !isInfraEquipment(resultingServerRole)) {
    return c.json({ error: 'Недостаточно прав: системному администратору доступно только редактирование серверов и кластеров' }, 403);
  }

  const newData: any = { ...parsed.data };

  // Разграничение двух сущностей с кодом роли 'cluster':
  //  • кластер-сущность (без собственного parentClusterId) — логический
  //    агрегатор без инвентарной карточки: МОЛ/серийник/инвентарник обнуляются;
  //  • «Хост» (роль 'cluster' с parentClusterId) — физическая инвентарная
  //    карточка внутри кластера: сохраняет серийник/инвентарник/МОЛ и ресурсы.
  const resultingParentClusterId = (() => {
    if ('parentClusterId' in newData) {
      const raw = typeof newData.parentClusterId === 'string' ? newData.parentClusterId.trim() : newData.parentClusterId;
      return raw || null;
    }
    return old.parentClusterId || null;
  })();
  const isClusterEntityRole = resultingServerRole === CLUSTER_ROLE && !resultingParentClusterId;
  // Нормализация legacy-значений состояния в новую статусную модель (см. normalizeCondition).
  if ('condition' in newData) newData.condition = normalizeCondition(newData.condition);
  // Статус «Эксплуатация с ограничениями» требует дефект/причину ограничений.
  // Учитываем, что PATCH может менять только одно из двух полей.
  if ('condition' in newData || 'defectNote' in newData) {
    const effectiveCondition = 'condition' in newData ? newData.condition : normalizeCondition(old.condition);
    const effectiveDefect = 'defectNote' in newData ? newData.defectNote : old.defectNote;
    const defectErr = defectRequiredError(effectiveCondition, effectiveDefect);
    if (defectErr) return c.json({ error: defectErr }, 400);
  }
  // Место размещения (филиал/ЦОД): нормализуем пустые строки в null и синхронизируем locationType.
  // Значения undefined означают «поле не передавалось» — старое размещение сохраняется.
  if ('branchId' in newData || 'dataCenterId' in newData) {
    let nextBranchId: string | null | undefined;
    let nextDataCenterId: string | null | undefined;
    if ('branchId' in newData) {
      const rawBranch = typeof newData.branchId === 'string' && newData.branchId.trim() ? newData.branchId : null;
      nextBranchId = rawBranch === null ? null : await resolveRef('branch', rawBranch) ?? old.branchId;
    }
    if ('dataCenterId' in newData) {
      const rawDc = typeof newData.dataCenterId === 'string' && newData.dataCenterId.trim() ? newData.dataCenterId : null;
      nextDataCenterId = rawDc === null ? null : await resolveRef('dataCenter', rawDc, undefined) ?? old.dataCenterId;
    }
    if (nextBranchId && nextDataCenterId) return c.json({ error: 'Выберите что-то одно: филиал или ЦОД' }, 400);
    // Размещение в ЦОД разрешено любой инфраструктурной технике (кластерам и
    // физическим серверам на арендованных/облачных мощностях) — ограничение по роли снято.
    if ('branchId' in newData) newData.branchId = nextBranchId ?? null;
    if ('dataCenterId' in newData) newData.dataCenterId = nextDataCenterId ?? null;
    newData.locationType = newData.dataCenterId ? 'data_center' : newData.branchId ? 'branch' : null;
  }
  if ('assignedToEmployeeId' in newData) newData.assignedToEmployeeId = await resolveRef('employee', newData.assignedToEmployeeId);
  // МОЛ: пустой выбор/несуществующий сотрудник => null (снятие МОЛ), а не
  // undefined — иначе запись «не обновляется», и история молчит о снятии МОЛ.
  if ('materiallyResponsibleEmployeeId' in newData) newData.materiallyResponsibleEmployeeId = await resolveRef('employee', newData.materiallyResponsibleEmployeeId) ?? null;
  // Итоговая роль (после применения PATCH): кластер-СУЩНОСТЬ (без родителя) —
  // логическая сущность, не материальный объект учёта: принудительно обнуляем
  // МОЛ/серийник/инвентарник, включая снятие ранее ошибочно назначенного МОЛ.
  // «Хост» (роль 'cluster' с parentClusterId) — физическая карточка: поля сохраняются.
  if (isClusterEntityRole) {
    newData.materiallyResponsibleEmployeeId = null;
    newData.serialNumber = null;
    newData.inventoryNumber = null;
  }
  if ('purchaseDate' in newData) newData.purchaseDate = normalizeDateField(newData.purchaseDate);
  if ('writeOffDate' in newData) newData.writeOffDate = normalizeDateField(newData.writeOffDate);
  if ('serverRole' in newData) newData.serverRole = newData.serverRole || null;
  if ('hypervisorName' in newData) newData.hypervisorName = newData.hypervisorName || null;
  if ('clusterName' in newData) newData.clusterName = newData.clusterName || null;
  if ('hypervisorVersion' in newData) newData.hypervisorVersion = newData.hypervisorVersion || null;
  if ('storageType' in newData) newData.storageType = newData.storageType || null;
  if ('storageProtocol' in newData) newData.storageProtocol = newData.storageProtocol || null;
  if ('parentClusterId' in newData) {
    try {
      newData.parentClusterId = await validateParentCluster(await resolveRef('equipment', newData.parentClusterId), id);
    } catch (e) {
      if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
      throw e;
    }
  }
  // Кластер-СУЩНОСТЬ не может сам находиться внутри кластера — снимаем привязку
  // при смене роли. «Хост» (роль 'cluster' с parentClusterId) остаётся внутри кластера.
  if (newData.serverRole === CLUSTER_ROLE && !resultingParentClusterId) newData.parentClusterId = null;
  // Смена роли: если сервер перестал быть кластером, его члены нельзя «вешать в никуда» —
  // отвязываем их, иначе на странице платформы хосты останутся «в несуществующем кластере»
  if ('serverRole' in newData && old.serverRole === 'cluster' && newData.serverRole !== 'cluster') {
    await prisma.equipment.updateMany({ where: { parentClusterId: id }, data: { parentClusterId: null } });
  }
  if ('inventoryNumber' in newData && newData.inventoryNumber !== old.inventoryNumber) {
    const dup = await prisma.equipment.findUnique({ where: { inventoryNumber: newData.inventoryNumber } });
    if (dup) return c.json({ error: 'Инвентарный номер уже используется' }, 409);
  }
  newData.updatedById = currentUser.userId;

  const item = await prisma.equipment.update({ where: { id }, data: newData, include: equipmentInclude });

  // Состав кластера (ClusterForm): привязка/отвязка хостов, СХД и консолей управления.
  // До применения — снимок текущего состава, после — новый: разница попадёт в историю.
  let clusterMembersBefore: string[] | undefined;
  let clusterMembersAfter: string[] | undefined;
  if (requestedMembers !== null && item.serverRole === CLUSTER_ROLE) {
    clusterMembersBefore = (await prisma.equipment.findMany({
      where: { parentClusterId: id }, select: { id: true },
    })).map((m) => m.id);
    try {
      await applyClusterMembers(item.id, item.organizationId, requestedMembers);
    } catch (e) {
      if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
      console.error('applyClusterMembers(update) failed:', e);
      return c.json({ error: 'Не удалось применить состав кластера' }, 400);
    }
    clusterMembersAfter = (await prisma.equipment.findMany({
      where: { parentClusterId: id }, select: { id: true },
    })).map((m) => m.id);
  }

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'equipment',
    entityId: id,
    entityName: item.name,
    oldObj: old as any,
    newData,
    clusterMembersBefore,
    clusterMembersAfter,
  });

  return c.json(publicEquipmentBrief(item));
});

app.delete('/api/equipment/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.equipment.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);
  const scope = await getUserOrgScope(currentUser.userId);
  if (old.organizationId && old.organizationId !== scope.orgId) {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }

  await prisma.equipment.delete({ where: { id } });
  const invLabelDel = old.inventoryNumber ? ` (инв. ${old.inventoryNumber})` : '';
  await writeAudit(currentUser, 'delete', 'equipment', id, old.name, `Удалено оборудование "${old.name}"${invLabelDel}`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// Assign / unassign equipment to employee
app.post('/api/equipment/:id/assign', authMiddleware, requireRole(ASSIGN_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = z.object({ employeeId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const currentUser = c.get('user');
  const item = await prisma.equipment.findUnique({ where: { id } });
  if (!item) return c.json({ error: 'Not found' }, 404);

  const employeeId = await resolveRef('employee', parsed.data.employeeId);
  if (!employeeId) return c.json({ error: 'Сотрудник не найден' }, 400);

  const employee = await prisma.employee.findUnique({ where: { id: employeeId } });
  const oldEmployee = item.assignedToEmployeeId
    ? await prisma.employee.findUnique({ where: { id: item.assignedToEmployeeId } })
    : null;

  const empName = (e: any) => (e ? `${e.lastName} ${e.firstName}${e.middleName ? ' ' + e.middleName : ''}` : 'не закреплено');

  const updated = await prisma.equipment.update({
    where: { id },
    data: { assignedToEmployeeId: employeeId, updatedById: currentUser.userId },
    include: equipmentInclude,
  });

  await prisma.equipmentAssignment.create({
    data: { equipmentId: id, employeeId, assignedBy: currentUser.userId },
  });

  await prisma.historyRecord.create({
    data: {
      entityType: 'equipment',
      entityId: id,
      action: 'assigned',
      fieldName: 'закреплено за',
      oldValue: empName(oldEmployee),
      newValue: empName(employee),
      changedBy: currentUser.fullName,
    },
  });
  await writeAudit(currentUser, 'assign', 'equipment', id, item.name, `Закреплено за сотрудником "${empName(employee)}"`, c.req.header('x-forwarded-for'));

  return c.json(publicEquipmentBrief(updated));
});

app.post('/api/equipment/:id/unassign', authMiddleware, requireRole(ASSIGN_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const item = await prisma.equipment.findUnique({ where: { id } });
  if (!item) return c.json({ error: 'Not found' }, 404);
  if (!item.assignedToEmployeeId) {
    return c.json({ error: 'Оборудование не закреплено ни за кем' }, 400);
  }

  const oldEmployee = await prisma.employee.findUnique({ where: { id: item.assignedToEmployeeId } });
  const empName = oldEmployee ? `${oldEmployee.lastName} ${oldEmployee.firstName}${oldEmployee.middleName ? ' ' + oldEmployee.middleName : ''}` : '—';

  const updated = await prisma.equipment.update({
    where: { id },
    data: { assignedToEmployeeId: null, updatedById: currentUser.userId },
    include: equipmentInclude,
  });

  await prisma.equipmentAssignment.updateMany({
    where: { equipmentId: id, returnedDate: null },
    data: { returnedDate: new Date() },
  });

  await prisma.historyRecord.create({
    data: {
      entityType: 'equipment',
      entityId: id,
      action: 'unassigned',
      fieldName: 'откреплено',
      oldValue: empName,
      changedBy: currentUser.fullName,
    },
  });
  await writeAudit(currentUser, 'unassign', 'equipment', id, item.name, `Откреплено от сотрудника "${empName}"`, c.req.header('x-forwarded-for'));

  return c.json(publicEquipmentBrief(updated));
});

