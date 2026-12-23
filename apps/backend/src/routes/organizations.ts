// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================
import { HttpError, ORG_CREATE_ROLES, app, applyUpdate, authMiddleware, createHistoryEntry, ensureMemberships, getAccessibleOrgs, issueToken, prisma, publicHistory, publicUser, requireRole, writeAudit, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: organizations
// ============================================================

// ============================================================
// Organizations Routes
// ============================================================
// Свободные текстовые поля организации (ОПФ вводится вручную, главный бухгалтер упразднён)
const orgText = z.preprocess(
  (v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v ?? null),
  z.string().max(500).nullable().optional(),
);

// Руководитель организации — карточка сотрудника из штатного расписания.
// Пустая строка => null (поле необязательное).
const directorEmployeeRef = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().uuid().nullable().optional(),
);

// ФИО руководителя по карточке сотрудника (Фамилия Имя Отчество)
function employeeFullName(e: { lastName: string; firstName: string; middleName?: string | null } | null | undefined): string {
  if (!e) return '';
  return [e.lastName, e.firstName, e.middleName].filter(Boolean).join(' ').trim();
}

/**
 * Синхронизация руководителя организации с выбранной карточкой сотрудника:
 * денормализуем ФИО/должность в организацию (для шапки карточки и списка
 * организаций без доп. запросов). Валидация: сотрудник должен существовать
 * и принадлежать этой же организации. Возвращает текст ошибки или null.
 */
async function syncOrgDirector(orgId: string, employeeId: string | null | undefined): Promise<string | null> {
  if (employeeId == null || employeeId === '') {
    await prisma.organization.update({
      where: { id: orgId },
      data: { directorEmployeeId: null, directorName: null, directorPosition: null },
    });
    return null;
  }
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { id: true, organizationId: true, lastName: true, firstName: true, middleName: true, position: { select: { name: true } } },
  });
  if (!emp) return 'Выбранный руководитель не найден среди сотрудников';
  if (emp.organizationId !== orgId) return 'Руководитель должен быть сотрудником этой организации';
  await prisma.organization.update({
    where: { id: orgId },
    data: { directorEmployeeId: emp.id, directorName: employeeFullName(emp), directorPosition: emp.position?.name ?? null },
  });
  return null;
}

/**
 * Является ли пользователь руководителем организации (золотая звёздочка
 * наследуется привязанной учётной записью). Проверяет и активную
 * организацию, и все организации членства пользователя.
 */
async function isHeadUser(userId: string): Promise<boolean> {
  const emp = await prisma.employee.findFirst({
    where: { userId },
    select: { id: true, organizationId: true },
  });
  if (!emp) return false;
  const memberOrgIds = (await prisma.userOrganization.findMany({ where: { userId }, select: { organizationId: true } })).map((m) => m.organizationId);
  const orgIds = [...new Set([emp.organizationId, ...memberOrgIds].filter(Boolean))] as string[];
  if (!orgIds.length) return false;
  const cnt = await prisma.organization.count({ where: { id: { in: orgIds }, directorEmployeeId: emp.id } });
  return cnt > 0;
}

/** Карта userId -> является ли руководителем организации (для списков пользователей). */
async function headFlagsByUserId(userIds: string[]): Promise<Map<string, boolean>> {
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
const organizationSchema = z.object({
  name: z.string().min(2),           // Полное наименование
  legalForm: orgText,          // ОПФ — произвольный текст (вводится руками)
  shortName: z.string().trim().min(2, 'Укажите краткое наименование'), // Краткое наименование — обязательно
  inn: z.string().min(4),
  kpp: orgText,
  ogrn: z.string().min(4),
  legalAddress: z.string().min(5),   // юридический адрес обязателен
  postalCode: z.string().regex(/^\d{6}$/, 'Почтовый индекс — 6 цифр'),
  actualAddress: orgText,
  city: orgText,
  phone: orgText,
  email: z.string().email().nullable().optional().or(z.literal('')),
  website: orgText,
  // Руководитель — необязательный выбор карточки сотрудника из штатного
  // расписания (выпадающий список в UI). ФИО/должность синхронизирует бэкенд.
  directorEmployeeId: directorEmployeeRef,
  accountantName: orgText,     // устаревшее поле (главный бухгалтер берётся из штатного расписания)
  bankName: orgText,
  checkingAccount: orgText,
  correspondentAccount: orgText,
  bik: orgText,
  taxSystem: orgText,
  employeeCount: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.number().int().nullable().optional()),
  // Дата основания — значение <input type="date">. В БД колонка строковая,
  // но пустая дата нормализуем в null ('' больше не попадает в запись).
  foundedDate: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v ?? null),
    z.string().max(10).nullable().optional(),
  ),
  logo: z.string().nullable().optional(),
  notes: orgText,
}).strict();

// Из этих полей формы бэкенд собирает данные для записи в БД. Всё остальное
// (computed-поля клиента) вырезается до валидации — иначе PUT падал бы 400.
const ORG_WRITABLE_KEYS = [
  'name', 'legalForm', 'shortName', 'inn', 'kpp', 'ogrn', 'legalAddress', 'postalCode',
  'actualAddress', 'city', 'phone', 'email', 'website', 'directorEmployeeId',
  'accountantName', 'bankName', 'checkingAccount', 'correspondentAccount', 'bik',
  'taxSystem', 'employeeCount', 'foundedDate', 'logo', 'notes',
];

/** Возвращает тело запроса, очищенное только от записываемых полей организации. */
async function readOrgBody(c: any): Promise<any> {
  const raw = await c.req.json().catch(() => null);
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const key of ORG_WRITABLE_KEYS) {
    if (key in raw) out[key] = (raw as any)[key];
  }
  return out;
}

function publicOrganization(o: any) {
  return {
    ...o,
    createdAt: o.createdAt instanceof Date ? o.createdAt.toISOString() : o.createdAt,
    updatedAt: o.updatedAt instanceof Date ? o.updatedAt.toISOString() : o.updatedAt,
    createdBy: o.createdById,
    updatedBy: o.updatedById,
  };
}

app.get('/api/organizations', authMiddleware, async (c) => {
  const organizations = await prisma.organization.findMany({ orderBy: { createdAt: 'asc' } });
  return c.json(organizations.map((o) => ({ ...publicOrganization(o), directorEmployeeId: o.directorEmployeeId ?? null })));
});

// Публичный краткий список организаций — используется ТОЛЬКО на форме
// регистрации для выбора «Присоединиться к существующей организации».
// Отдаём исключительно id + краткое наименование: реквизиты (ИНН, адрес и
// т.п.) не раскрываются неаутентифицированному посетителю. Полные данные —
// через GET /api/organizations (authMiddleware).
app.get('/api/public/organizations', async (c) => {
  const orgs = await prisma.organization.findMany({
    orderBy: { name: 'asc' },
    select: { id: true, shortName: true, name: true },
  });
  // Есть ли в системе хотя бы одна активная учётная запись администратора —
  // клиент использует этот флаг, чтобы понять, первый ли пользователь
  // регистрируется (первый становится администратором и входит сразу).
  const adminCount = await prisma.user.count({ where: { role: 'admin', isActive: true } });
  return c.json({
    organizations: orgs.map((o) => ({ id: o.id, shortName: o.shortName || o.name })),
    hasAdmin: adminCount > 0,
  });
});

app.get('/api/organizations/:id', authMiddleware, async (c) => {
  const org = await prisma.organization.findUnique({ where: { id: c.req.param('id') } });
  if (!org) return c.json({ error: 'Not found' }, 404);
  return c.json({ ...publicOrganization(org), directorEmployeeId: org.directorEmployeeId ?? null });
});

app.get('/api/organizations/:id/history', authMiddleware, async (c) => {
  const history = await prisma.historyRecord.findMany({
    where: { entityType: 'organization', entityId: c.req.param('id') },
    orderBy: { createdAt: 'desc' },
  });
  return c.json(history.map(publicHistory));
});

app.post('/api/organizations', authMiddleware, requireRole(ORG_CREATE_ROLES), async (c) => {
  const parsed = organizationSchema.safeParse(await readOrgBody(c));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message ? `Проверьте данные: ${first.message}` : 'Некорректные данные организации' }, 400);
  }
  const currentUser = c.get('user');

  // Мультиорганизационность: разрешено создавать несколько организаций.
  // Защита от дубликата ИНН в системе.
  const innDup = await prisma.organization.findFirst({ where: { inn: parsed.data.inn } });
  if (innDup) {
    return c.json({ error: `Организация с ИНН «${parsed.data.inn}» уже существует` }, 409);
  }

  const org = await prisma.organization.create({
    data: {
      name: parsed.data.name,
      legalForm: parsed.data.legalForm ?? null,
      shortName: parsed.data.shortName || parsed.data.name, // fallback для старых клиентов; UI требует краткое наименование
      inn: parsed.data.inn,
      ogrn: parsed.data.ogrn,
      legalAddress: parsed.data.legalAddress ?? null,
      kpp: parsed.data.kpp ?? null,
      actualAddress: parsed.data.actualAddress ?? null,
      postalCode: parsed.data.postalCode ?? null,
      city: parsed.data.city ?? null,
      phone: parsed.data.phone ?? null,
      email: typeof parsed.data.email === 'string' && parsed.data.email ? parsed.data.email : null,
      website: parsed.data.website ?? null,
      directorEmployeeId: parsed.data.directorEmployeeId ?? null,
      accountantName: parsed.data.accountantName ?? null,
      bankName: parsed.data.bankName ?? null,
      checkingAccount: parsed.data.checkingAccount ?? null,
      correspondentAccount: parsed.data.correspondentAccount ?? null,
      bik: parsed.data.bik ?? null,
      taxSystem: parsed.data.taxSystem ?? null,
      employeeCount: parsed.data.employeeCount ?? null,
      foundedDate: parsed.data.foundedDate ?? null,
      logo: parsed.data.logo ?? null,
      notes: parsed.data.notes ?? null,
      createdById: currentUser.userId,
      updatedById: currentUser.userId,
    },
  });

  // Синхронизация руководителя с карточкой сотрудника (ФИО/должность
  // денормализуются в организацию; сотрудник обязан принадлежать ей же).
  if (parsed.data.directorEmployeeId) {
    const dirErr = await syncOrgDirector(org.id, parsed.data.directorEmployeeId);
    if (dirErr) {
      await prisma.organization.delete({ where: { id: org.id } }).catch(() => {});
      return c.json({ error: dirErr }, 400);
    }
  }

  await createHistoryEntry('organization', org.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'organization', org.id, org.name, `Создана организация "${org.name}"`, c.req.header('x-forwarded-for'));

  // Создавший переключается на новую организацию.
  // ВАЖНО: пользователи без организации привязываются к ней только если это
  // ПЕРВАЯ организация в системе (первичная инициализация). Иначе создание
  // второй организации сбрасывало бы активную организацию у всех пользователей.
  const orgCount = await prisma.organization.count();
  if (orgCount <= 1) {
    await prisma.user.updateMany({ where: { organizationId: null }, data: { organizationId: org.id } });
    // «Мягкая миграция»: всем пользователям без членств фиксируем эту организацию
    await prisma.userOrganization.createMany({
      data: (await prisma.user.findMany({ select: { id: true } })).map((u) => ({ userId: u.id, organizationId: org.id })),
      skipDuplicates: true,
    }).catch(() => {});
  }
  await prisma.user.update({ where: { id: currentUser.userId }, data: { organizationId: org.id } });
  // Создавший становится участником новой организации
  await ensureMemberships(currentUser.userId, [org.id]);

  const updatedMe = await prisma.user.findUnique({ where: { id: currentUser.userId } });
  const token = await issueToken(updatedMe);

  // Клиенту возвращаем полный список доступных организаций — иначе после создания
  // второй организации переключатель «запоминал» только первую.
  const accessibleOrganizations = await getAccessibleOrgs(currentUser.userId);

  return c.json({ ...publicOrganization(org), token, user: { ...publicUser(updatedMe), accessibleOrganizations } }, 201);
});

app.put('/api/organizations/:id', authMiddleware, requireRole(['admin']), async (c) => {
  const { id } = c.req.param();
  // Тело формы содержит computed-поля клиента (directorName/directorPosition/
  // createdBy/createdAt и т.п.) — вырезаем их до строгой валидации.
  const parsed = organizationSchema.partial().safeParse(await readOrgBody(c));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message ? `Проверьте данные: ${first.message}` : 'Некорректные данные' }, 400);
  }
  const currentUser = c.get('user');

  const oldOrg = await prisma.organization.findUnique({ where: { id } });
  if (!oldOrg) return c.json({ error: 'Not found' }, 404);

  const newData: any = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v !== undefined) newData[k] = v;
  }
  // email: пустая строка => null (колонка уникальна/опциональна; '' ломает запись).
  if ('email' in newData && !newData.email) newData.email = null;
  newData.updatedById = currentUser.userId;

  // Руководитель выбирается карточкой сотрудника — ФИО/должность
  // денормализуем в организацию через syncOrgDirector (валидация: сотрудник
  // существует и принадлежит этой же организации). В историю изменений
  // попадает прежнее/новое значение directorName (подпись «руководитель»).
  let directorSynced = false;
  if ('directorEmployeeId' in parsed.data) {
    const dirErr = await syncOrgDirector(id, parsed.data.directorEmployeeId ?? null);
    if (dirErr) return c.json({ error: dirErr }, 400);
    directorSynced = true;
  }

  const org = await prisma.organization.update({ where: { id }, data: newData }).catch((e) => {
    // Прозрачная ошибка вместо зависания запроса (баг «бесконечное Сохранение…»):
    // любая rejected-ошибка Prisma превращается в ответ 400 с текстом причины.
    console.error('PUT /organizations update failed:', e);
    throw new HttpError(`Не удалось сохранить организацию: ${(e as Error)?.message || 'ошибка базы данных'}`, 400);
  });

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'organization',
    entityId: id,
    entityName: org.name,
    oldObj: oldOrg as any,
    newData,
  }).catch((e) => console.error('applyUpdate(organization) failed:', e));

  const fresh = directorSynced
    ? await prisma.organization.findUnique({ where: { id } })
    : org;

  return c.json(publicOrganization(fresh));
});

app.delete('/api/organizations/:id', authMiddleware, requireRole(['admin']), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const org = await prisma.organization.findUnique({ where: { id } });
  if (!org) return c.json({ error: 'Not found' }, 404);

  // Удаление организации со ВСЕМИ её данными (каскад подтверждается пользователем в UI).
  // Порядок важен из-за FK-связей: сетевые интерфейсы и сервисы удаляются вместе с ВМ
  // (onDelete: Cascade), истории передач — вместе с оборудованием.
  await prisma.$transaction(async (tx) => {
    const equipmentIds = (await tx.equipment.findMany({ where: { organizationId: id }, select: { id: true } })).map((e) => e.id);
    const vmIds = (await tx.virtualMachine.findMany({ where: { organizationId: id }, select: { id: true } })).map((v) => v.id);
    const employeeIds = (await tx.employee.findMany({ where: { organizationId: id }, select: { id: true } })).map((e) => e.id);
    const entityIds = [...equipmentIds, ...vmIds, ...employeeIds];

    // Справочники штатного расписания (FK сотрудников/оборудования снимаются ниже)
    await tx.department.deleteMany({ where: { organizationId: id } });
    await tx.position.deleteMany({ where: { organizationId: id } });
    await tx.branch.deleteMany({ where: { organizationId: id } });
    await tx.activityType.deleteMany({ where: { organizationId: id } });

    // Основные данные организации
    await tx.employee.deleteMany({ where: { organizationId: id } });
    await tx.equipment.deleteMany({ where: { organizationId: id } });
    await tx.virtualMachine.deleteMany({ where: { organizationId: id } });

    // История изменений объектов организации
    if (entityIds.length > 0) {
      await tx.historyRecord.deleteMany({ where: { entityId: { in: entityIds } } });
    }

    // Отвязываем пользователей, привязанных к этой организации
    await tx.user.updateMany({ where: { organizationId: id }, data: { organizationId: null } });

    // Карточка организации
    await tx.historyRecord.deleteMany({ where: { entityType: 'organization', entityId: id } });
    await tx.organization.delete({ where: { id } });
  });

  // Если удалили активную организацию — перевыпускаем JWT: на другую доступную
  // организацию пользователя либо без организации (UI отправит на создание).
  let token: string | null = null;
  let user: any = null;
  if (currentUser.organizationId === id) {
    const me = await prisma.user.findUnique({ where: { id: currentUser.userId } });
    if (me) {
      const accessible = await getAccessibleOrgs(me.id);
      if (accessible.length > 0) {
        const updated = await prisma.user.update({ where: { id: me.id }, data: { organizationId: accessible[0].id } });
        token = await issueToken(updated);
        user = publicUser(updated);
      } else {
        token = await issueToken(me);
        user = publicUser(me);
      }
    }
  }

  await writeAudit(currentUser, 'delete', 'organization', id, org.name, `Удалена организация "${org.name}" (со всеми данными)`, c.req.header('x-forwarded-for'));
  return c.json({ success: true, ...(token && user ? { token, user } : {}) });
});

