// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================
import { EMPLOYEE_MANAGE_ROLES, app, applyUpdate, authMiddleware, briefEmp, createHistoryEntry, employeeInclude, getUserOrgScope, isoDate, prisma, publicEmployee, requireRole, resolveRef, resolveRefOrNull, writeAudit, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: employees
// ============================================================

// ============================================================
// Employees Routes
// ============================================================
const employeeSchema = z.object({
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
function publicEquipmentBrief(eq: any): any {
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
function publicVM(vm: any): any {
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

async function syncEmployeeUserLink(employeeId: string): Promise<void> {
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

