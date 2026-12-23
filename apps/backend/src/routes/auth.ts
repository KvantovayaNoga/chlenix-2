// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================
import { CODE_TTL_MS, app, applyUpdate, authMiddleware, bcrypt, consumeToken, hashToken, log, prisma, publicUser, randomInt, sendEmail, sendEmailCode, syncEmployeeUserLink, twoFactorHtml, writeAudit, z } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: auth
// ============================================================

// ============================================================
// Auth Routes
// ============================================================
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

// Вход с 2FA: после успешной пары email+пароль выдаётся короткоживущий
// challenge-токен (5 минут), по которому подтверждается код из письма.
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  fullName: z.string().min(2),
});

const TWO_FACTOR_TTL_MS = CODE_TTL_MS;            // совместимость старых ссылок на константу

// Отправка 6-значного кода подтверждения на адрес `email` (может отличаться от
// user.email — например, при смене адреса письмо уходит на НОВЫЙ e-mail).
// purpose: 'email_verify' — подтверждение адреса при регистрации/входе,
//          'confirm_email' — подтверждение смены данных профиля.
async function sendTwoFactorCode(user: any): Promise<boolean> {
  const code = String(randomInt(100000, 1000000));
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
const PENDING_PROFILE_TTL_MS = 30 * 60 * 1000; // заявка живёт 30 минут

// Очистка «заявки» пользователя, если админ заблокировал/удалил аккаунт.
async function discardPendingProfile(userId: string): Promise<void> {
  try {
    await prisma.appSetting.deleteMany({ where: { key: `pending_profile:${userId}` } });
    await prisma.verificationToken.deleteMany({ where: { userId, purpose: 'confirm_email' } });
  } catch (e) {
    log.error('Не удалось очистить заявку смены профиля', e);
  }
}

async function createPendingProfileChange(userId: string, data: Record<string, any>): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: `pending_profile:${userId}` },
    update: { value: JSON.stringify({ data, createdAt: new Date().toISOString() }) },
    create: { key: `pending_profile:${userId}`, value: JSON.stringify({ data, createdAt: new Date().toISOString() }) },
  });
}

async function getPendingProfileChange(userId: string): Promise<{ data: Record<string, any>; createdAt: string } | null> {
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
async function withPendingProfile(userPub: any) {
  try {
    const pending = await getPendingProfileChange(userPub.id);
    if (pending && typeof pending.data.email === 'string'
        && Date.now() - new Date(pending.createdAt).getTime() <= PENDING_PROFILE_TTL_MS) {
      return { ...userPub, emailChangePending: true, pendingEmail: pending.data.email };
    }
  } catch { /* не критично */ }
  return userPub;
}

async function clearPendingProfileChange(userId: string): Promise<void> {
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

