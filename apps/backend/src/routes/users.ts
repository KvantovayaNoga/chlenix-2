// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================
import { ALL_ROLES, PENDING_PROFILE_TTL_MS, app, applyUpdate, authMiddleware, bcrypt, clearPendingProfileChange, consumeToken, createHistoryEntry, createPendingProfileChange, discardPendingProfile, ensureMemberships, getAccessibleOrgs, getPendingProfileChange, headFlagsByUserId, prisma, publicHistory, publicUser, requireRole, sendEmailCode, syncEmployeeUserLink, withUserOrgs, writeAudit, writeHistoryBatch, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: users
// ============================================================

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
function dedupeOrgs(u: any): any[] {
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

