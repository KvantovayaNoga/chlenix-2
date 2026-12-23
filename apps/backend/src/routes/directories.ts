// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================
import { app, applyUpdate, authMiddleware, canEditDirectory, createHistoryEntry, isoDate, prisma, publicDirectory, requireRole, roleOf, writeAudit, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: directories
// ============================================================

// ============================================================
// Directories Routes (Departments, Positions, Branches)
// ============================================================
interface DirConfig {
  model: 'department' | 'position' | 'branch' | 'dataCenter';
  route: string;
  label: string;
  requiredBranchAddress?: boolean;
}

const directoryConfigs: DirConfig[] = [
  { model: 'department', route: 'departments', label: 'Отдел' },
  { model: 'position', route: 'positions', label: 'Должность' },
  { model: 'branch', route: 'branches', label: 'Филиал' },
  { model: 'dataCenter', route: 'data-centers', label: 'ЦОД' },
];

for (const cfg of directoryConfigs) {
  app.get(`/api/${cfg.route}`, authMiddleware, async (c) => {
    // Мультиорганизационность: справочник принадлежит активной организации.
    // Показываем записи только текущей организации + старые глобальные записи без
    // привязки (organizationId = null) — для совместимости с данными до миграции.
    const me = await prisma.user.findUnique({ where: { id: c.get('user').userId }, select: { organizationId: true } });
    const items: any[] = await (prisma as any)[cfg.model].findMany({
      // Активная организация + старые глобальные записи (organizationId = null)
      where: me?.organizationId
        ? { OR: [{ organizationId: me.organizationId }, { organizationId: null }] }
        : {},
      orderBy: { name: 'asc' },
    });
    return c.json(items.map(publicDirectory));
  });

  // RBAC: право на запись в справочник определяется canEditDirectory
  // (admin — всё; hr_specialist — кадры+справочники кроме ЦОД; sysadmin — только ЦОД).
  app.post(`/api/${cfg.route}`, authMiddleware, async (c) => {
    if (!canEditDirectory(roleOf(c), cfg.model)) return c.json({ error: 'Недостаточно прав' }, 403);
    const schema = z.object({
      name: z.string().min(1),
      description: z.string().optional().nullable(),
      organizationId: z.union([z.string().uuid(), z.null()]).optional(),
      ...(cfg.model === 'branch' ? { address: z.string().min(1) } : {}),
      ...(cfg.model === 'dataCenter' ? { owner: z.string().min(1), address: z.string().optional().nullable() } : {}),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

    const currentUser = c.get('user');
    // Активная организация пользователя — источник скоупа справочника.
    // organizationId из тела запроса учитывается только если он пустой/отсутствует.
    const dbUser = await prisma.user.findUnique({ where: { id: currentUser.userId }, select: { organizationId: true } });
    const orgId = dbUser?.organizationId ?? parsed.data.organizationId ?? null;

    const orgWhere: any = { name: parsed.data.name };
    if (orgId) orgWhere.organizationId = orgId;
    const exists = await (prisma as any)[cfg.model].findFirst({ where: orgWhere });
    if (exists) return c.json({ error: `Запись «${parsed.data.name}» уже существует` }, 409);

    const item = await (prisma as any)[cfg.model].create({
      data: {
        name: parsed.data.name.trim(),
        description: parsed.data.description ?? null,
        ...(cfg.model === 'branch' ? { address: parsed.data.address } : {}),
        ...(cfg.model === 'dataCenter' ? { owner: parsed.data.owner, address: parsed.data.address ?? null } : {}),
        organizationId: orgId,
        updatedById: currentUser.userId,
      },
    });

    await createHistoryEntry(cfg.model, item.id, currentUser.fullName);
    await writeAudit(currentUser, 'create', cfg.model, item.id, item.name, `Создан справочник: ${cfg.label.toLowerCase()} «${item.name}»`, c.req.header('x-forwarded-for'));
    return c.json(item, 201);
  });

  app.put(`/api/${cfg.route}/:id`, authMiddleware, async (c) => {
    if (!canEditDirectory(roleOf(c), cfg.model)) return c.json({ error: 'Недостаточно прав' }, 403);
    const { id } = c.req.param();
    const parsed = z.object({
      name: z.string().min(1).optional(),
      description: z.string().optional().nullable(),
      ...(cfg.model === 'branch' ? { address: z.string().min(1).optional() } : {}),
      ...(cfg.model === 'dataCenter' ? { owner: z.string().min(1).optional(), address: z.string().optional().nullable() } : {}),
    }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

    const currentUser = c.get('user');
    const old: any = await (prisma as any)[cfg.model].findUnique({ where: { id } });
    if (!old) return c.json({ error: 'Not found' }, 404);

    if (parsed.data.name && parsed.data.name !== old.name) {
      const clashWhere: any = { name: parsed.data.name };
      if (old.organizationId) clashWhere.organizationId = old.organizationId;
      const clash = await (prisma as any)[cfg.model].findFirst({ where: clashWhere });
      if (clash) return c.json({ error: `Запись «${parsed.data.name}» уже существует` }, 409);
    }

    const newData: any = { ...parsed.data, updatedById: currentUser.userId };
    const item: any = await (prisma as any)[cfg.model].update({ where: { id }, data: newData });

    await applyUpdate({
      ctx: currentUser,
      ipAddress: c.req.header('x-forwarded-for'),
      entityType: cfg.model,
      entityId: id,
      entityName: item.name,
      oldObj: old,
      newData,
    });

    return c.json(item);
  });

  app.delete(`/api/${cfg.route}/:id`, authMiddleware, async (c) => {
    if (!canEditDirectory(roleOf(c), cfg.model)) return c.json({ error: 'Недостаточно прав' }, 403);
    const { id } = c.req.param();
    const currentUser = c.get('user');
    const old: any = await (prisma as any)[cfg.model].findUnique({ where: { id } });
    if (!old) return c.json({ error: 'Not found' }, 404);

    // Защита от нарушения ссылочной целостности
    const usageChecks: Array<{ model: string; field: string }> = cfg.model === 'branch'
      ? [{ model: 'employee', field: 'branchId' }, { model: 'equipment', field: 'branchId' }]
      : cfg.model === 'department'
        ? [{ model: 'employee', field: 'departmentId' }]
        : [{ model: 'employee', field: 'positionId' }];

    for (const check of usageChecks) {
      const used = await (prisma as any)[check.model].count({ where: { [check.field]: id } });
      if (used > 0) {
        return c.json({ error: `Запись используется (${used} раз) — удаление запрещено` }, 409);
      }
    }

    await (prisma as any)[cfg.model].delete({ where: { id } });
    await writeAudit(currentUser, 'delete', cfg.model, id, old.name, `Удалён справочник: ${cfg.label.toLowerCase()} «${old.name}»`, c.req.header('x-forwarded-for'));
    return c.json({ success: true });
  });
}

// ============================================================
// Справочник «Виды деятельности» (ОКВЭД)
// ============================================================
// Две логические сущности: основной вид деятельности (isMain=true, ровно один)
// и дополнительные виды (isMain=false). Права на создание/редактирование/удаление —
// только у администратора и специалиста по кадрам (canEditDirectory(role,'activityType')).
// Формат ОКВЭД: максимум 6 цифр и два разделителя-точки, напр. «62.01.1».
const OKVED_RE = /^\d{1,2}(\.\d{1,2}){0,2}$/;

function validateOkved(raw: string): string | null {
  const s = raw.trim();
  if (!OKVED_RE.test(s)) return 'Некорректный ОКВЭД: максимум 6 цифр и две точки (например, 62.01.1)';
  if (s.replace(/\D/g, '').length > 6) return 'Некорректный ОКВЭД: максимум 6 цифр';
  return null;
}

function publicActivityType(a: any): any {
  return { ...a, createdAt: isoDate(a.createdAt), updatedAt: isoDate(a.updatedAt) };
}

app.get('/api/activity-types', authMiddleware, async (c) => {
  // Скоуп по активной организации + старые глобальные записи (organizationId = null).
  // Основной вид деятельности всегда идёт первым, далее — по наименованию.
  const me = await prisma.user.findUnique({ where: { id: c.get('user').userId }, select: { organizationId: true } });
  const items: any[] = await prisma.activityType.findMany({
    where: me?.organizationId
      ? { OR: [{ organizationId: me.organizationId }, { organizationId: null }] }
      : {},
    orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
  });
  return c.json(items.map(publicActivityType));
});

app.post('/api/activity-types', authMiddleware, async (c) => {
  // Только admin и hr_specialist (canEditDirectory); sysadmin и остальные — без доступа.
  if (!canEditDirectory(roleOf(c), 'activityType')) return c.json({ error: 'Недостаточно прав' }, 403);
  const parsed = z.object({
    okved: z.string().min(1),
    name: z.string().min(1),
    isMain: z.boolean().optional().default(false),
    organizationId: z.union([z.string().uuid(), z.null()]).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const okvedErr = validateOkved(parsed.data.okved);
  if (okvedErr) return c.json({ error: okvedErr }, 400);

  const currentUser = c.get('user');
  const dbUser = await prisma.user.findUnique({ where: { id: currentUser.userId }, select: { organizationId: true } });
  const orgId = dbUser?.organizationId ?? parsed.data.organizationId ?? null;

  const okvedNorm = parsed.data.okved.trim();
  const clashWhere: any = { okved: okvedNorm };
  if (orgId) clashWhere.organizationId = orgId;
  const exists = await prisma.activityType.findFirst({ where: clashWhere });
  if (exists) return c.json({ error: `Вид деятельности «${okvedNorm}» уже существует` }, 409);

  const item = await prisma.$transaction(async (tx: any) => {
    // Основной вид в справочнике может быть только один: предыдущий становится дополнительным.
    if (parsed.data.isMain) {
      await tx.activityType.updateMany({ where: { isMain: true, ...(orgId ? { organizationId: orgId } : {}) }, data: { isMain: false } });
    }
    return tx.activityType.create({
      data: {
        okved: okvedNorm,
        name: parsed.data.name.trim(),
        isMain: Boolean(parsed.data.isMain),
        organizationId: orgId,
        updatedById: currentUser.userId,
      },
    });
  });

  await createHistoryEntry('activityType', item.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'activityType', item.id, item.name, `Создан справочник: вид деятельности «${item.okved} ${item.name}»`, c.req.header('x-forwarded-for'));
  return c.json(publicActivityType(item), 201);
});

app.put('/api/activity-types/:id', authMiddleware, async (c) => {
  if (!canEditDirectory(roleOf(c), 'activityType')) return c.json({ error: 'Недостаточно прав' }, 403);
  const { id } = c.req.param();
  const parsed = z.object({
    okved: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    isMain: z.boolean().optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const currentUser = c.get('user');
  const old: any = await prisma.activityType.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  if (parsed.data.okved !== undefined) {
    const err = validateOkved(parsed.data.okved);
    if (err) return c.json({ error: err }, 400);
    const clashWhere: any = { okved: parsed.data.okved.trim(), id: { not: id } };
    if (old.organizationId) clashWhere.organizationId = old.organizationId;
    const clash = await prisma.activityType.findFirst({ where: clashWhere });
    if (clash) return c.json({ error: `Вид деятельности «${parsed.data.okved.trim()}» уже существует` }, 409);
  }

  const newData: any = {};
  if (parsed.data.okved !== undefined) newData.okved = parsed.data.okved.trim();
  if (parsed.data.name !== undefined) newData.name = parsed.data.name.trim();
  if (parsed.data.isMain !== undefined) newData.isMain = parsed.data.isMain;
  newData.updatedById = currentUser.userId;

  const item: any = await prisma.$transaction(async (tx: any) => {
    // Разрешаем ровно один основной вид: при назначении основного прежнему снимаем флаг.
    if (newData.isMain === true) {
      await tx.activityType.updateMany({ where: { isMain: true, id: { not: id }, ...(old.organizationId ? { organizationId: old.organizationId } : {}) }, data: { isMain: false } });
    }
    return tx.activityType.update({ where: { id }, data: newData });
  });

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'activityType',
    entityId: id,
    entityName: item.name,
    oldObj: old,
    newData,
  });

  return c.json(publicActivityType(item));
});

app.delete('/api/activity-types/:id', authMiddleware, async (c) => {
  if (!canEditDirectory(roleOf(c), 'activityType')) return c.json({ error: 'Недостаточно прав' }, 403);
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old: any = await prisma.activityType.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  await prisma.activityType.delete({ where: { id } });
  await writeAudit(currentUser, 'delete', 'activityType', id, old.name, `Удалён справочник: вид деятельности «${old.okved} ${old.name}»`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// ============================================================
// Внутренние справочники (подкатегория «Справочники → Внутренние справочники»)
// ============================================================
// Администратор может создавать во внутреннюю подкатегорию произвольные
// справочники (наименование + набор записей) — они будут использоваться в
// дальнейшем. Права на создание/удаление/редактирование — только у admin
// (canEditDirectory(role, 'customDirectory')); остальные роли видят список
// и используют значения в своих карточках.
function publicCustomDirectory(d: any): any {
  const { items, ...rest } = d;
  return {
    ...rest,
    createdAt: isoDate(d.createdAt),
    updatedAt: isoDate(d.updatedAt),
    items: (items ?? [])
      .slice()
      .sort((a: any, b: any) => a.value.localeCompare(b.value))
      .map((i: any) => ({ id: i.id, value: i.value, createdAt: isoDate(i.createdAt), updatedAt: isoDate(i.updatedAt) })),
  };
}

async function customDirectoryScopeOrgId(c: any): Promise<string | null> {
  const me = await prisma.user.findUnique({ where: { id: c.get('user').userId }, select: { organizationId: true } });
  return me?.organizationId ?? null;
}

app.get('/api/custom-directories', authMiddleware, async (c) => {
  // Скоуп по активной организации + старые глобальные записи (organizationId = null).
  const orgId = await customDirectoryScopeOrgId(c);
  const items: any[] = await prisma.customDirectory.findMany({
    where: orgId ? { OR: [{ organizationId: orgId }, { organizationId: null }] } : {},
    include: { items: true },
    orderBy: { name: 'asc' },
  });
  return c.json(items.map(publicCustomDirectory));
});

app.post('/api/custom-directories', authMiddleware, async (c) => {
  if (!canEditDirectory(roleOf(c), 'customDirectory')) return c.json({ error: 'Недостаточно прав' }, 403);
  const parsed = z.object({
    name: z.string().min(1),
    description: z.string().nullable().optional(),
    items: z.array(z.string().min(1)).optional().default([]),
    organizationId: z.union([z.string().uuid(), z.null()]).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const currentUser = c.get('user');
  const orgId = (await customDirectoryScopeOrgId(c)) ?? parsed.data.organizationId ?? null;
  const name = parsed.data.name.trim();
  if (!name) return c.json({ error: 'Наименование справочника обязательно' }, 400);

  const clashWhere: any = { name };
  if (orgId) clashWhere.organizationId = orgId;
  const exists = await prisma.customDirectory.findFirst({ where: clashWhere });
  if (exists) return c.json({ error: `Внутренний справочник «${name}» уже существует` }, 409);

  const values = [...new Set(parsed.data.items.map((v) => v.trim()).filter(Boolean))];
  const item: any = await prisma.customDirectory.create({
    data: {
      name,
      description: parsed.data.description?.trim() || null,
      organizationId: orgId,
      updatedById: currentUser.userId,
      items: { create: values.map((value) => ({ value })) },
    },
    include: { items: true },
  });

  await createHistoryEntry('customDirectory', item.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'customDirectory', item.id, item.name, `Создан внутренний справочник: «${item.name}» (${values.length} записей)`, c.req.header('x-forwarded-for'));
  return c.json(publicCustomDirectory(item), 201);
});

app.put('/api/custom-directories/:id', authMiddleware, async (c) => {
  if (!canEditDirectory(roleOf(c), 'customDirectory')) return c.json({ error: 'Недостаточно прав' }, 403);
  const { id } = c.req.param();
  const parsed = z.object({
    name: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    items: z.array(z.string().min(1)).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const currentUser = c.get('user');
  const old: any = await prisma.customDirectory.findUnique({ where: { id }, include: { items: true } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  const newData: any = {};
  if (parsed.data.name !== undefined) {
    const name = parsed.data.name.trim();
    if (!name) return c.json({ error: 'Наименование справочника обязательно' }, 400);
    const clashWhere: any = { name, id: { not: id } };
    if (old.organizationId) clashWhere.organizationId = old.organizationId;
    const clash = await prisma.customDirectory.findFirst({ where: clashWhere });
    if (clash) return c.json({ error: `Внутренний справочник «${name}» уже существует` }, 409);
    newData.name = name;
  }
  if (parsed.data.description !== undefined) newData.description = parsed.data.description?.trim() || null;
  newData.updatedById = currentUser.userId;

  const values = parsed.data.items !== undefined
    ? [...new Set(parsed.data.items.map((v) => v.trim()).filter(Boolean))]
    : null;

  const item: any = await prisma.$transaction(async (tx: any) => {
    const updated: any = await tx.customDirectory.update({ where: { id }, data: newData });
    if (values) {
      // Полная замена набора записей справочника (значения уникальны внутри справочника)
      await tx.customDirectoryItem.deleteMany({ where: { directoryId: id } });
      if (values.length) await tx.customDirectoryItem.createMany({ data: values.map((value) => ({ directoryId: id, value })) });
    }
    return updated;
  });

  const withItems: any = await prisma.customDirectory.findUnique({ where: { id }, include: { items: true } });

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'customDirectory',
    entityId: id,
    entityName: withItems.name,
    oldObj: old,
    newData,
  });
  await writeAudit(currentUser, 'update', 'customDirectory', id, withItems.name, `Обновлён внутренний справочник: «${withItems.name}»`, c.req.header('x-forwarded-for'));
  return c.json(publicCustomDirectory(withItems));
});

app.delete('/api/custom-directories/:id', authMiddleware, async (c) => {
  if (!canEditDirectory(roleOf(c), 'customDirectory')) return c.json({ error: 'Недостаточно прав' }, 403);
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old: any = await prisma.customDirectory.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  await prisma.customDirectory.delete({ where: { id } }); // items удаляются каскадно
  await writeAudit(currentUser, 'delete', 'customDirectory', id, old.name, `Удалён внутренний справочник: «${old.name}»`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

