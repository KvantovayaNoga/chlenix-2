// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================
import { ALL_ROLES, ASSIGN_ROLES, HttpError, app, authMiddleware, isoDate, log, prisma, requireRole, writeAudit, writeHistoryBatch, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: joinrequests
// ============================================================

// ============================================================
// Администрирование системы: заявки на вступление в организации
// ============================================================
// Жёсткое соответствие UI↔бэкенду: все три эндпоинта доступны только
// администратору системы (requireRole(['admin'])); в интерфейсе раздел
// «Администрирование» скрыт для остальных ролей.
const JOIN_ROLE_LABELS: Record<string, string> = {
  admin: 'Администратор',
  hr_specialist: 'Специалист по кадрам',
  sysadmin: 'Системный администратор',
  materially_responsible: 'Мат. ответственное лицо',
  viewer: 'Пользователь',
};

// Роли, которые администратор системы может выдать при одобрении заявки.
// Все роли доступны, включая «Администратор» (в управлении пользователями
// ограничение отсутствовало — привели к единому поведению).
const ASSIGNABLE_JOIN_ROLES = ALL_ROLES;

function publicJoinRequest(r: any) {
  return {
    id: r.id,
    status: r.status as 'pending' | 'approved' | 'rejected',
    assignedRole: r.assignedRole ?? null,
    createdAt: isoDate(r.createdAt),
    updatedAt: isoDate(r.updatedAt),
    applicant: { id: r.applicant.id, fullName: r.applicant.fullName, email: r.applicant.email },
    organization: { id: r.organization.id, name: r.organization.name, shortName: r.organization.shortName },
    approver: r.approver ? { id: r.approver.id, fullName: r.approver.fullName } : null,
  };
}

const joinRequestInclude = {
  applicant: { select: { id: true, fullName: true, email: true } },
  organization: { select: { id: true, name: true, shortName: true } },
  approver: { select: { id: true, fullName: true } },
} as const;

// Заявки на вступление в организацию: список видят администратор системы и
// кадровый специалист (HR) — см. JOIN_APPROVE_ROLES ниже.
app.get('/api/join-requests', authMiddleware, requireRole(['admin', 'hr_specialist']), async (c) => {
  const status = c.req.query('status'); // pending | approved | rejected (опционально)
  const where = ['pending', 'approved', 'rejected'].includes(status ?? '') ? { status: status as any } : {};
  const requests = await prisma.joinRequest.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: joinRequestInclude,
  });
  return c.json(requests.map(publicJoinRequest));
});

// Свои заявки текущего пользователя (все статусы) — для раздела «Организация».
// ВАЖНО: маршрут объявлен ДО DELETE /api/join-requests/:id — Hono сопоставляет
// маршруты в порядке объявления, иначе «mine» воспринимался бы как :id.
app.get('/api/join-requests/mine', authMiddleware, async (c) => {
  const me = c.get('user');
  const requests = await prisma.joinRequest.findMany({
    where: { applicantId: me.userId },
    orderBy: { createdAt: 'desc' },
    include: joinRequestInclude,
  });
  return c.json(requests.map(publicJoinRequest));
});

// Заявка на вступление от текущего пользователя (раздел «Организация»):
// пользователь без организации выбирает организацию из списка и отправляет
// заявку. Одобрять её могут администратор системы и кадровый специалист
// (категория «Администрирование»). Повторные заявки в ту же организацию
// не создаются; вход в систему при этом остаётся доступным — заявка
// влияет только на привязку к организации.
app.post('/api/join-requests', authMiddleware, async (c) => {
  const me = c.get('user');
  const parsed = z
    .object({ organizationId: z.string().uuid() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Выберите организацию' }, 400);

  const org = await prisma.organization.findUnique({
    where: { id: parsed.data.organizationId },
    select: { id: true, name: true, shortName: true },
  });
  if (!org) return c.json({ error: 'Организация не найдена' }, 404);

  // Пользователь уже состоит в этой организации — заявка не нужна
  const existingMembership = await prisma.userOrganization.findFirst({
    where: { userId: me.userId, organizationId: org.id },
    select: { id: true },
  });
  if (existingMembership || me.organizationId === org.id) {
    return c.json({ error: 'Вы уже состоите в этой организации' }, 409);
  }

  const existingPending = await prisma.joinRequest.findFirst({
    where: { applicantId: me.userId, organizationId: org.id, status: 'pending' },
    select: { id: true },
  });
  if (existingPending) {
    return c.json({ error: 'Заявка в эту организацию уже отправлена. Ожидайте решения.' }, 409);
  }

  const request = await prisma.joinRequest.create({
    data: { applicantId: me.userId, organizationId: org.id },
    include: joinRequestInclude,
  });

  await writeAudit(
    me, 'create', 'join_request', request.id, org.shortName || org.name,
    `Отправлена заявка на вступление в организацию «${org.shortName || org.name}»`,
    c.req.header('x-forwarded-for'),
  );
  return c.json(publicJoinRequest(request));
});

// Отмена собственной неподтверждённой заявки
app.delete('/api/join-requests/:id', authMiddleware, async (c) => {
  const me = c.get('user');
  const request = await prisma.joinRequest.findUnique({ where: { id: c.req.param('id') } });
  if (!request) return c.json({ error: 'Заявка не найдена' }, 404);
  if (request.applicantId !== me.userId) return c.json({ error: 'Forbidden' }, 403);
  if (request.status !== 'pending') return c.json({ error: 'Заявка уже обработана' }, 409);
  await prisma.joinRequest.delete({ where: { id: request.id } });
  return c.json({ ok: true });
});

// Заявки на вступление в организацию обрабатывают администратор системы и
// специалист по кадрам (HR). Роли для назначения при приёме (синхронизировано
// с ASSIGN_ROLES в UsersPage):
// - hr_specialist назначает только «materially_responsible» или «viewer»;
// - admin — любую роль из ALL_ROLES.
const JOIN_APPROVE_ROLES: string[] = ['admin', 'hr_specialist'];
const HR_ASSIGNABLE_JOIN_ROLES = ['materially_responsible', 'viewer'] as const;

// Одобрение заявки: пользователь сразу привязывается к организации,
// роль выдаёт администратор (любую) или кадровый специалист (МОЛ/пользователь).
app.post('/api/join-requests/:id/approve', authMiddleware, requireRole(JOIN_APPROVE_ROLES), async (c) => {
  const me = c.get('user');
  const parsed = z
    .object({ role: z.enum(ASSIGNABLE_JOIN_ROLES).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Некорректные данные' }, 400);
  const newRole = parsed.data.role ?? 'viewer';

  // Кадровый специалист не вправе выдавать повышенные роли
  if (me.role !== 'admin' && !HR_ASSIGNABLE_JOIN_ROLES.includes(newRole as any)) {
    return c.json({ error: 'Специалист по кадрам может назначить только роли «Материально ответственное лицо» или «Пользователь»' }, 403);
  }

  const request = await prisma.joinRequest.findUnique({
    where: { id: c.req.param('id') },
    include: joinRequestInclude,
  });
  if (!request) return c.json({ error: 'Заявка не найдена' }, 404);
  if (request.status !== 'pending') return c.json({ error: 'Заявка уже обработана' }, 409);

  // Исправление бага «Внутренняя ошибка сервера» при одобрении заявки.
  // Причины, которые устранены:
  // 1) Раздельные запросы без изоляции: при двойном клике / двух вкладках
  //    вторая обработка падала на уже изменённом состоянии (или наоборот,
  //    user обновлялся, а joinRequest — нет) и клиент получал 500, хотя
  //    после F5 всё выглядело применённым. Теперь состояние заявки
  //    проверяется АТОМАРНО через updateMany({ status: 'pending' }) внутри
  //    одной транзакции: если заявок захвачено 0 — это понятный 409.
  // 2) Инкремент tokenVersion был внутри основного запроса и инвалидировал
  //    ВСЕ JWT одобренного пользователя, включая текущую сессию сразу после
  //    регистрации: последующие фоновые запросы клиента падали, а UI после
  //    обновления страницы «применял» изменения с новой сессии. Токен
  //    пользователя при одобрении заявки НЕ сбрасывается — доступ к данным
  //    организации он получит через актуальный GET /api/auth/me.
  // 3) writeAudit выполнялся без защиты: любой его сбой (например, из-за
  //    отключённого каскадного удаления связи applicant) уводил ответ в 500
  //    ПОСЛЕ успешного одобрения. История/аудит пишутся «в лучшем случае» —
  //    их сбой логируется, но не отменяет уже применённое одобрение.
  let updated: any;
  try {
    updated = await prisma.$transaction(async (tx: any) => {
      // Атомарный захват заявки: pending → approved. Если заявка уже
      // обработана параллельным запросом — updateMany заденет 0 строк.
      const claimed = await tx.joinRequest.updateMany({
        where: { id: request.id, status: 'pending' },
        data: { status: 'approved', assignedRole: newRole, approverId: me.userId },
      });
      if (claimed.count === 0) {
        throw new HttpError('Заявка уже обработана', 409);
      }
      await tx.user.update({
        where: { id: request.applicantId },
        data: {
          organizationId: request.organizationId,
          role: newRole,
          isActive: true,
        },
      });
      // Членство в организации создаём здесь же (одной транзакцией), а не
      // отдельным запросом «после» — иначе сбой membership давал бы 500 при
      // уже одобренной заявке.
      await tx.userOrganization.createMany({
        data: [{ userId: request.applicantId, organizationId: request.organizationId }],
        skipDuplicates: true,
      });
      return tx.joinRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: joinRequestInclude,
      });
    });
  } catch (e: any) {
    // Состояние изменилось между проверкой и обработкой (двойной клик) —
    // это конфликт состояния, а не внутренняя ошибка сервера
    if (e instanceof HttpError) return c.json({ error: e.message }, e.status as any);
    if (e?.code === 'P2025') {
      return c.json({ error: 'Заявка уже обработана' }, 409);
    }
    log.error('join-requests approve failed', e);
    throw e;
  }

  // Журнал и аудит — «в лучшем случае»: их сбой не должен превращать
  // успешно применённое одобрение в «Внутреннюю ошибку сервера».
  try {
    await writeHistoryBatch('user', updated.applicant.id, me.fullName, [
      { field: 'вступление в организацию', newValue: `роль: ${JOIN_ROLE_LABELS[newRole]}` },
    ]);
    await writeAudit(
      me, 'update', 'join_request', request.id, updated.applicant.fullName,
      `Заявка одобрена: ${updated.applicant.fullName} → организация «${updated.organization.shortName || updated.organization.name}», роль «${JOIN_ROLE_LABELS[newRole]}»`,
      c.req.header('x-forwarded-for'),
    );
  } catch (e) {
    console.error('join-request approve audit/history write failed:', e);
  }
  return c.json(publicJoinRequest(updated));
});

// Отклонение заявки: пользователь остаётся без организации.
app.post('/api/join-requests/:id/reject', authMiddleware, requireRole(JOIN_APPROVE_ROLES), async (c) => {
  const me = c.get('user');
  const request = await prisma.joinRequest.findUnique({
    where: { id: c.req.param('id') },
    include: joinRequestInclude,
  });
  if (!request) return c.json({ error: 'Заявка не найдена' }, 404);
  if (request.status !== 'pending') return c.json({ error: 'Заявка уже обработана' }, 409);

  // Та же схема, что и в approve: атомарный захват pending-состояния
  // (защита от двойного клика / параллельных вкладок → понятный 409 вместо 500).
  let updated: any;
  try {
    updated = await prisma.$transaction(async (tx: any) => {
      const claimed = await tx.joinRequest.updateMany({
        where: { id: request.id, status: 'pending' },
        data: { status: 'rejected', approverId: me.userId },
      });
      if (claimed.count === 0) {
        throw new HttpError('Заявка уже обработана', 409);
      }
      return tx.joinRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: joinRequestInclude,
      });
    });
  } catch (e: any) {
    if (e instanceof HttpError) return c.json({ error: e.message }, e.status as any);
    log.error('join-requests reject failed', e);
    throw e;
  }

  try {
    await writeAudit(
      me, 'update', 'join_request', request.id, updated.applicant.fullName,
      `Заявка отклонена: ${updated.applicant.fullName} → организация «${updated.organization.shortName || updated.organization.name}»`,
      c.req.header('x-forwarded-for'),
    );
  } catch (e) {
    console.error('join-request reject audit write failed:', e);
  }
  return c.json(publicJoinRequest(updated));
});

