// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================
import { VmHostError, SERVER_ROLES, app, applyUpdate, assertVmHostIsHypervisor, authMiddleware, createHistoryEntry, getUserOrgScope, historyDisplayValue, prisma, publicHistory, publicVM, requireRole, resolveRef, writeAudit, writeHistoryBatch, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: virtualization
// ============================================================

// ============================================================
// Virtual Machines Routes
// ============================================================
const vmSchema = z.object({
  name: z.string().trim().min(1, 'Укажите имя ВМ'),
  hostname: z.string().trim().min(1, 'Укажите hostname'),
  type: z.enum(['virtual', 'container', 'cloud']).optional(),
  hostServerId: z.string().optional().nullable(),
  os: z.string().optional().nullable(),
  cpuCores: z.number().int().min(0).optional(),
  // RAM/диск допускают дробные значения (ввод через запятую, косяк 10)
  ramGB: z.number().min(0).optional(),
  diskGB: z.number().min(0).optional(),
  responsibleEmployeeId: z.string().optional().nullable(),
  serviceResponsibleEmployeeId: z.string().optional().nullable(),
  // МОЛ убран из ВМ (виртуальная машина — логическая сущность, не может
  // числиться на материальном подотчёте). Поле принимается, но игнорируется.
  status: z.enum(['running', 'stopped', 'maintenance', 'decommissioned']).optional(),
  // Пустая строка / null = «роль не назначена» (автономный сервер без роли в
  // виртуализации тоже может быть хостом для ВМ) — нормализуем в null, чтобы
  // zod не падал с «Invalid enum value ... received ''».
  serverRole: z.preprocess(
    (v) => (v === '' || v == null ? null : v),
    z.enum(['hypervisor_host', 'storage', 'management_console', 'standalone']).nullable().optional(),
  ),
  provisionedOn: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

const vmInclude = {
  hostServer: true,
  responsibleEmployee: true,
  serviceResponsibleEmployee: true,
  networkInterfaces: true,
  services: true,
  databases: true,
} as const;

// Кластер ВМ определяется автоматически по хост-серверу: ВМ размещается на
// хосте, а хост (если входит в кластер) имеет parentClusterId -> кластер.
async function resolveVmClusterIds(vmList: any[]): Promise<void> {
  const hostIds = Array.from(new Set(vmList.map((v) => v.hostServerId).filter(Boolean)));
  if (hostIds.length === 0) return;
  const hosts = await prisma.equipment.findMany({
    where: { id: { in: hostIds } },
    select: { id: true, parentClusterId: true },
  });
  const byHost = new Map(hosts.map((h) => [h.id, h.parentClusterId ?? null]));
  for (const v of vmList) {
    v.vmClusterId = v.hostServerId ? byHost.get(v.hostServerId) ?? null : null;
  }
}

app.get('/api/virtual-machines', authMiddleware, async (c) => {
  const scope = await getUserOrgScope(c.get('user').userId);
  const where: any = {};
  if (scope.orgId) where.organizationId = scope.orgId; else where.organizationId = null;
  const vms = await prisma.virtualMachine.findMany({ where, include: vmInclude, orderBy: { createdAt: 'desc' } });
  await resolveVmClusterIds(vms);
  return c.json(vms.map(publicVM));
});

app.get('/api/virtual-machines/:id', authMiddleware, async (c) => {
  const vm = await prisma.virtualMachine.findUnique({ where: { id: c.req.param('id') }, include: vmInclude });
  if (!vm) return c.json({ error: 'Not found' }, 404);
  await resolveVmClusterIds([vm]);
  return c.json(publicVM(vm));
});

app.get('/api/virtual-machines/:id/history', authMiddleware, async (c) => {
  const history = await prisma.historyRecord.findMany({
    where: { entityType: 'virtualmachine', entityId: c.req.param('id') },
    orderBy: { createdAt: 'desc' },
  });
  return c.json(history.map(publicHistory));
});

app.post('/api/virtual-machines', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const parsed = vmSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message && first.message !== 'Invalid input' ? `Некорректные данные ВМ: ${first.message}` : 'Некорректные данные ВМ' }, 400);
  }
  const currentUser = c.get('user');
  const data = parsed.data;
  const scope = await getUserOrgScope(currentUser.userId);

  const hostServerId = await resolveRef('equipment', data.hostServerId);
  const responsibleEmployeeId = await resolveRef('employee', data.responsibleEmployeeId);
  const serviceResponsibleEmployeeId = await resolveRef('employee', data.serviceResponsibleEmployeeId);
  // МОЛ убран из ВМ (п.2): виртуальная машина — логическая сущность.
  // Хост обязателен: без него ВМ «нигде не живёт» и её нельзя ни разместить,
  // ни отнести к кластеру (кластер определяется автоматически по хосту).
  if (!hostServerId) {
    return c.json({ error: 'Не выбран хост-сервер. Укажите физический сервер-хост гипервизора, на котором размещена ВМ — без хоста создать ВМ нельзя.' }, 400);
  }
  const hostExists = await prisma.equipment.findUnique({ where: { id: hostServerId }, select: { id: true, name: true } });
  if (!hostExists) {
    return c.json({ error: 'Выбранный хост-сервер не найден (возможно, удалён). Обновите страницу и выберите существующий хост.' }, 400);
  }
  try {
    await assertVmHostIsHypervisor(hostServerId);
  } catch (e) {
    if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
    throw e;
  }

  const vm = await prisma.virtualMachine.create({
    data: {
      organizationId: scope.orgId,
      name: data.name,
      hostname: data.hostname,
      type: data.type ?? 'virtual',
      os: data.os ?? null,
      status: data.status ?? 'running',
      serverRole: data.serverRole ?? null,
      provisionedOn: data.provisionedOn ?? null,
      notes: data.notes ?? null,
      cpuCores: data.cpuCores ?? 2,
      ramGB: data.ramGB ?? 4,
      diskGB: data.diskGB ?? 50,
      hostServerId,
      responsibleEmployeeId,
      serviceResponsibleEmployeeId,
      updatedById: currentUser.userId,
    },
    include: vmInclude,
  });
  await resolveVmClusterIds([vm]);

  await createHistoryEntry('virtualmachine', vm.id, currentUser.fullName);
  await writeAudit(currentUser, 'create', 'virtualmachine', vm.id, vm.name, `Добавлена ВМ "${vm.name}" (${vm.hostname})`, c.req.header('x-forwarded-for'));

  return c.json(publicVM(vm), 201);
});

app.put('/api/virtual-machines/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = vmSchema.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return c.json({ error: first?.message && first.message !== 'Invalid input' ? `Некорректные данные: ${first.message}` : 'Некорректные данные' }, 400);
  }
  const currentUser = c.get('user');

  const old = await prisma.virtualMachine.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  // Снимок кластера «до» (вычисляется по хост-серверу): чтобы история ВМ
  // показывала и перемещение между кластерами, а не только смену хоста.
  const clusterBefore = old.hostServerId
    ? await prisma.equipment.findUnique({ where: { id: old.hostServerId }, select: { parentClusterId: true } })
    : null;

  const newData: any = { ...parsed.data };
  if ('hostServerId' in newData) {
    newData.hostServerId = await resolveRef('equipment', newData.hostServerId);
    // Снять хост с существующей ВМ нельзя — она «повиснет» без размещения
    if (!newData.hostServerId) {
      return c.json({ error: 'Нельзя убрать хост-сервер у ВМ. Выберите хост, на котором размещена ВМ.' }, 400);
    }
    try {
      await assertVmHostIsHypervisor(newData.hostServerId);
    } catch (e) {
      if (e instanceof VmHostError) return c.json({ error: e.message }, 400);
      throw e;
    }
  } else if (!old.hostServerId) {
    return c.json({ error: 'У ВМ не задан хост-сервер. Выберите хост для сохранения.' }, 400);
  }
  if ('responsibleEmployeeId' in newData) newData.responsibleEmployeeId = await resolveRef('employee', newData.responsibleEmployeeId) ?? null;
  if ('serviceResponsibleEmployeeId' in newData) newData.serviceResponsibleEmployeeId = await resolveRef('employee', newData.serviceResponsibleEmployeeId) ?? null;
  // МОЛ убран из ВМ (п.2): поле игнорируется при обновлении.
  delete newData.materiallyResponsibleEmployeeId;
  if ('serverRole' in newData) newData.serverRole = newData.serverRole || null;
  if ('provisionedOn' in newData) newData.provisionedOn = newData.provisionedOn || null;
  newData.updatedById = currentUser.userId;

  const vm = await prisma.virtualMachine.update({ where: { id }, data: newData, include: vmInclude });
  await resolveVmClusterIds([vm]);

  // Кластер ВМ — производное поле (родитель хост-сервера): добавляем в diff
  // только при реальном перемещении между кластерами (applyUpdate пропускает
  // его ключ, если значение не изменилось).
  const clusterAfterId = vm.hostServerId
    ? await prisma.equipment.findUnique({ where: { id: vm.hostServerId }, select: { parentClusterId: true } })
    : null;
  const extraChanges: { field: string; oldValue: string; newValue: string; summary: string }[] = [];
  if ((clusterBefore?.parentClusterId ?? null) !== (clusterAfterId?.parentClusterId ?? null)) {
    const beforeLabel = clusterBefore?.parentClusterId
      ? await historyDisplayValue('parentClusterId', clusterBefore.parentClusterId) : '—';
    const afterLabel = clusterAfterId?.parentClusterId
      ? await historyDisplayValue('parentClusterId', clusterAfterId.parentClusterId) : '—';
    // Строка «кластер: X → Y» — про клики внутри ВМ (переезд на хост вне кластера).
    extraChanges.push({
      field: 'кластер (виртуальный)', oldValue: beforeLabel, newValue: afterLabel,
      summary: `кластер (виртуальный): "${beforeLabel}" → "${afterLabel}"`,
    });
    // И событие в истории самого кластера («добавлен/исключён ВМ …») — чтобы
    // перемещение ВМ было видно и со стороны кластеров.
    const selfLabel = `ВМ ${vm.name}`;
    if (clusterAfterId?.parentClusterId) {
      await writeHistoryBatch('equipment', clusterAfterId.parentClusterId, currentUser.fullName, [{
        field: 'состав кластера', oldValue: '—', newValue: `добавлен: ${selfLabel}`,
        summary: `состав кластера: "—" → "добавлен: ${selfLabel}"`,
      }]);
    }
    if (clusterBefore?.parentClusterId && clusterBefore.parentClusterId !== clusterAfterId?.parentClusterId) {
      await writeHistoryBatch('equipment', clusterBefore.parentClusterId, currentUser.fullName, [{
        field: 'состав кластера', oldValue: `исключён: ${selfLabel}`, newValue: '—',
        summary: `состав кластера: "исключён: ${selfLabel}" → "—"`,
      }]);
    }
  }

  await applyUpdate({
    ctx: currentUser,
    ipAddress: c.req.header('x-forwarded-for'),
    entityType: 'virtualmachine',
    entityId: id,
    entityName: vm.name,
    oldObj: old as any,
    newData,
    extraChanges,
  });

  return c.json(publicVM(vm));
});

app.delete('/api/virtual-machines/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.virtualMachine.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);
  const scope = await getUserOrgScope(currentUser.userId);
  if (old.organizationId && old.organizationId !== scope.orgId) {
    return c.json({ error: 'Нет доступа к этой организации' }, 403);
  }

  await prisma.virtualMachine.delete({ where: { id } });
  await writeAudit(currentUser, 'delete', 'virtualmachine', id, old.name, `Удалена ВМ "${old.name}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// Network Interfaces
app.post('/api/virtual-machines/:vmId/network-interfaces', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { vmId } = c.req.param();
  const parsed = z.object({
    name: z.string().min(1),
    macAddress: z.string().min(1),
    ipAddress: z.string().min(1),
    isPublic: z.boolean().optional(),
    notes: z.string().optional().nullable(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные интерфейса' }, 400);

  const currentUser = c.get('user');
  const vm = await prisma.virtualMachine.findUnique({ where: { id: vmId } });
  if (!vm) return c.json({ error: 'ВМ не найдена' }, 404);

  const ni = await prisma.networkInterface.create({
    data: {
      name: parsed.data.name,
      macAddress: parsed.data.macAddress,
      ipAddress: parsed.data.ipAddress,
      isPublic: parsed.data.isPublic ?? false,
      notes: parsed.data.notes ?? null,
      virtualMachineId: vmId,
      updatedById: currentUser.userId ?? undefined,
    },
  });

  // Каскадно «трогаем» ВМ: updatedAt/updatedBy на карточке должны отражать последнее изменение интерфейса
  await prisma.virtualMachine.update({ where: { id: vmId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'create', 'virtualmachine', vmId, vm.name, `Добавлен сетевой интерфейс "${ni.name}" (${ni.ipAddress})`, c.req.header('x-forwarded-for'));
  return c.json(ni, 201);
});

app.put('/api/network-interfaces/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = z.object({
    name: z.string().min(1).optional(),
    macAddress: z.string().min(1).optional(),
    ipAddress: z.string().min(1).optional(),
    isPublic: z.boolean().optional(),
    notes: z.string().optional().nullable(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);

  const currentUser = c.get('user');
  const old = await prisma.networkInterface.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  const ni = await prisma.networkInterface.update({
    where: { id },
    data: { ...parsed.data, updatedById: currentUser.userId ?? undefined },
  });

  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'update', 'virtualmachine', old.virtualMachineId, '', `Изменён сетевой интерфейс "${ni.name}"`, c.req.header('x-forwarded-for'));
  return c.json(ni);
});

app.delete('/api/network-interfaces/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.networkInterface.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  await prisma.networkInterface.delete({ where: { id } });
  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'delete', 'virtualmachine', old.virtualMachineId, '', `Удалён сетевой интерфейс "${old.name}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// Разбирает поле «порты»: принимает строку ("80, 443", "80/443", "80; 443"),
// число или null. Валидирует каждый порт (1..65535) и возвращает нормализованную
// строку "80, 443". undefined — поле не менялось; ошибка — некорректный порт.
function parsePorts(v: unknown): { value?: string | null; error?: string } {
  if (v === undefined) return {};
  if (v === null || v === '') return { value: null };
  const parts = String(v).split(/[,;\/\s]+/).filter(Boolean);
  if (parts.length === 0) return { value: null };
  const nums: number[] = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return { error: `Некорректный порт «${part}» (ожидается число 1–65535)` };
    nums.push(n);
  }
  const uniq = [...new Set(nums)];
  return { value: uniq.join(', ') };
}


// Чекбокс «Наличие URL» у сервиса: массив [{url, description}].
// undefined — поле не менялось; null/[] — URL убраны; иначе валидация и нормализация.
function parseServiceUrls(v: unknown): { value?: any[] | null; error?: string } {
  if (v === undefined) return {};
  if (v === null) return { value: null };
  if (!Array.isArray(v)) return { error: 'URL: ожидался список записей' };
  const out: { url: string; description: string | null }[] = [];
  for (const item of v) {
    const urlRaw = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!urlRaw) continue; // пустые строки игнорируются (незаполненные поля формы)
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/.+/.test(urlRaw) && !/^https?:\/\//i.test(urlRaw)) {
      return { error: `Некорректный URL «${urlRaw}». Ожидается адрес вида https://example.com/path` };
    }
    if (urlRaw.length > 2000) return { error: 'URL слишком длинный (до 2000 символов)' };
    const desc = typeof item?.description === 'string' ? item.description.trim() : '';
    out.push({ url: urlRaw, description: desc || null });
  }
  return { value: out.length ? out : null };
}

// Services on VMs
app.post('/api/virtual-machines/:vmId/services', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { vmId } = c.req.param();
  const parsed = z.object({
    name: z.string().min(1),
    version: z.string().optional().nullable(),
    description: z.string().optional().nullable(),
    status: z.enum(['active', 'inactive', 'maintenance']).optional(),
  }).passthrough().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные сервиса' }, 400);
  const ports = parsePorts((parsed.data as any).port);
  if (ports.error) return c.json({ error: ports.error }, 400);
  const urls = parseServiceUrls((parsed.data as any).urls);
  if (urls.error) return c.json({ error: urls.error }, 400);

  const currentUser = c.get('user');
  const vm = await prisma.virtualMachine.findUnique({ where: { id: vmId } });
  if (!vm) return c.json({ error: 'ВМ не найдена' }, 404);

  const service = await prisma.service.create({
    data: {
      name: parsed.data.name,
      version: parsed.data.version ?? null,
      port: ports.value ?? null,
      urls: (urls.value ?? null) as any,
      description: parsed.data.description ?? null,
      status: parsed.data.status ?? 'active',
      virtualMachineId: vmId,
      updatedById: currentUser.userId ?? undefined,
    },
  });

  await prisma.virtualMachine.update({ where: { id: vmId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'create', 'virtualmachine', vmId, vm.name, `Добавлен сервис "${service.name}"`, c.req.header('x-forwarded-for'));
  return c.json(service, 201);
});

app.put('/api/services/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = z.object({
    name: z.string().min(1).optional(),
    version: z.string().optional().nullable(),
    description: z.string().optional().nullable(),
    status: z.enum(['active', 'inactive', 'maintenance']).optional(),
  }).passthrough().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);
  const ports = parsePorts((parsed.data as any).port);
  if (ports.error) return c.json({ error: ports.error }, 400);
  const urls = parseServiceUrls((parsed.data as any).urls);
  if (urls.error) return c.json({ error: urls.error }, 400);

  const currentUser = c.get('user');
  const old = await prisma.service.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  const { port: _rawPort, urls: _rawUrls, ...restData } = parsed.data as any;
  const service = await prisma.service.update({
    where: { id },
    data: { ...restData, ...(ports.value !== undefined ? { port: ports.value } : {}), ...(urls.value !== undefined ? { urls: urls.value as any } : {}), updatedById: currentUser.userId ?? undefined },
  });

  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'update', 'virtualmachine', old.virtualMachineId, '', `Изменён сервис "${service.name}"`, c.req.header('x-forwarded-for'));
  return c.json(service);
});

app.delete('/api/services/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.service.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  await prisma.service.delete({ where: { id } });
  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'delete', 'virtualmachine', old.virtualMachineId, '', `Удалён сервис "${old.name}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

// ============================================================
// СУБД на ВМ (по аналогии с сервисами; см. модель VmDatabase)
// ============================================================
const dbSchema = z.object({
  name: z.string().min(1, 'Укажите название СУБД'),
  version: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
}).passthrough();

app.post('/api/virtual-machines/:vmId/databases', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { vmId } = c.req.param();
  const parsed = dbSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные СУБД' }, 400);
  const ports = parsePorts((parsed.data as any).port);
  if (ports.error) return c.json({ error: ports.error }, 400);

  const currentUser = c.get('user');
  const vm = await prisma.virtualMachine.findUnique({ where: { id: vmId } });
  if (!vm) return c.json({ error: 'ВМ не найдена' }, 404);

  const database = await prisma.vmDatabase.create({
    data: {
      name: parsed.data.name,
      version: parsed.data.version ?? null,
      port: ports.value ?? null,
      description: parsed.data.description ?? null,
      virtualMachineId: vmId,
      updatedById: currentUser.userId ?? undefined,
    },
  });

  await prisma.virtualMachine.update({ where: { id: vmId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'create', 'virtualmachine', vmId, vm.name, `Добавлена СУБД "${database.name}"`, c.req.header('x-forwarded-for'));
  return c.json(database, 201);
});

app.put('/api/vm-databases/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const parsed = dbSchema.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);
  const ports = parsePorts((parsed.data as any).port);
  if (ports.error) return c.json({ error: ports.error }, 400);

  const currentUser = c.get('user');
  const old = await prisma.vmDatabase.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  const { port: _rawPort, ...restData } = parsed.data as any;
  const database = await prisma.vmDatabase.update({
    where: { id },
    data: { ...restData, ...(ports.value !== undefined ? { port: ports.value } : {}), updatedById: currentUser.userId ?? undefined },
  });

  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'update', 'virtualmachine', old.virtualMachineId, '', `Изменена СУБД "${database.name}"`, c.req.header('x-forwarded-for'));
  return c.json(database);
});

app.delete('/api/vm-databases/:id', authMiddleware, requireRole(SERVER_ROLES), async (c) => {
  const { id } = c.req.param();
  const currentUser = c.get('user');
  const old = await prisma.vmDatabase.findUnique({ where: { id } });
  if (!old) return c.json({ error: 'Not found' }, 404);

  await prisma.vmDatabase.delete({ where: { id } });
  await prisma.virtualMachine.update({ where: { id: old.virtualMachineId }, data: { updatedById: currentUser.userId ?? undefined } });
  await writeAudit(currentUser, 'delete', 'virtualmachine', old.virtualMachineId, '', `Удалена СУБД "${old.name}"`, c.req.header('x-forwarded-for'));
  return c.json({ success: true });
});

