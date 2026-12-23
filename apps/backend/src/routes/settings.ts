// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================
import { app, applyRuntimeSettings, authMiddleware, getMailConfigView, isSmtpConfigured, log, prisma, requireRole, sendEmail, writeAudit } from '../core.js';

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Chlenix Backend — маршрут: settings
// ============================================================

// ============================================================
// Продакшн-режим: база стартует пустой.
// Первый администратор создаётся через POST /api/auth/register
// (если таблица users пуста — роль принудительно "admin").
// ============================================================

// ============================================================
// Настройки проекта (только администратор).
// Значения хранятся в таблице app_settings и применяются к работе
// почтовой подсистемы немедленно — без рестарта контейнеров:
// GET перечитывает конфиг из БД, PUT сохраняет и сразу вызывает
// applyRuntimeSettings(prisma). Переменные окружения (.env) служат
// только значениями по умолчанию; пустое поле в форме = сброс к env.
// ============================================================
const MAIL_SETTING_KEYS = ['smtpHost', 'smtpPort', 'smtpSecure', 'smtpUser', 'mailFrom', 'appBaseUrl'] as const;

async function upsertSetting(key: string, value: string | null, by: string) {
  await prisma.appSetting.upsert({
    where: { key },
    update: { value, updatedBy: by },
    create: { key, value, updatedBy: by },
  });
}

app.get('/api/settings/mail', authMiddleware, requireRole(['admin']), async (c) => {
  // Актуальный снимок: на случай изменений, сделанных другим администратором
  await applyRuntimeSettings(prisma as any);
  return c.json(getMailConfigView());
});

app.put('/api/settings/mail', authMiddleware, requireRole(['admin']), async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Некорректные данные' }, 400);

  const smtpHost = typeof body.smtpHost === 'string' ? body.smtpHost.trim() : '';
  const smtpPortRaw = typeof body.smtpPort === 'string' ? body.smtpPort.trim() : '';
  const smtpUser = typeof body.smtpUser === 'string' ? body.smtpUser.trim() : '';
  const mailFrom = typeof body.mailFrom === 'string' ? body.mailFrom.trim() : '';
  const appBaseUrl = typeof body.appBaseUrl === 'string' ? body.appBaseUrl.trim() : '';
  const smtpSecure = body.smtpSecure === true || body.smtpSecure === 'true' || body.smtpSecure === 1 ? 'true' : body.smtpSecure === false || body.smtpSecure === 'false' ? 'false' : '';
  // Пароль: непустая строка = новое значение; пропуск/пусто = оставить как есть
  const smtpPassword = typeof body.smtpPassword === 'string' ? body.smtpPassword : '';

  if (smtpHost && !/^[\w.-]+$/.test(smtpHost)) return c.json({ error: 'Некорректный адрес SMTP-сервера' }, 400);
  if (smtpPortRaw && (!/^\d{1,5}$/.test(smtpPortRaw) || Number(smtpPortRaw) < 1 || Number(smtpPortRaw) > 65535)) {
    return c.json({ error: 'Порт SMTP должен быть числом 1–65535' }, 400);
  }
  if (mailFrom && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mailFrom)) return c.json({ error: 'Некорректный адрес отправителя' }, 400);
  if (appBaseUrl && !/^https?:\/\//i.test(appBaseUrl)) return c.json({ error: 'Базовый URL должен начинаться с http:// или https://' }, 400);

  const user = c.get('user');
  try {
    await upsertSetting('smtpHost', smtpHost || null, user.userId);
    await upsertSetting('smtpPort', smtpPortRaw || null, user.userId);
    await upsertSetting('smtpSecure', smtpSecure || null, user.userId);
    await upsertSetting('smtpUser', smtpUser || null, user.userId);
    await upsertSetting('mailFrom', mailFrom || null, user.userId);
    await upsertSetting('appBaseUrl', appBaseUrl || null, user.userId);
    if (smtpPassword) await upsertSetting('smtpPassword', smtpPassword, user.userId);
  } catch (e) {
    // Таблица ещё не создана (миграция не применена) — понятная ошибка вместо 500
    log.error('settings save failed', e);
    return c.json({ error: 'Не удалось сохранить настройки: таблица app_settings отсутствует. Примените миграцию БД.' }, 500);
  }

  // Мгновенное применение новых значений (без перезапуска процесса)
  await applyRuntimeSettings(prisma as any);

  // Авто-проверка: если заданы хост, логин и пароль — сразу пробуем отправить
  // тестовое письмо администратору. Это даёт обратную связь «на лету»: раньше
  // ошибки SMTP (неверный пароль приложения, неправильный режим SSL/STARTTLS,
  // заблокированный порт на сервере) были видны только при входе/регистрации,
  // где система из-за этого блокировала пользователей без явной подсказки.
  const adminRow = await prisma.user.findUnique({ where: { id: user.userId }, select: { email: true } });
  let mailTest: { ok: boolean; error?: string } | null = null;
  if (getMailConfigView().smtpHost && getMailConfigView().smtpUser && getMailConfigView().smtpPasswordSet && adminRow?.email) {
    try {
      await sendEmail(
        adminRow.email,
        'Chlenix: настройки почты сохранены',
        `<p>Настройки SMTP сохранены и применены. Это тестовое письмо — значит почтовая рассылка работает: письма подтверждения e-mail и коды 2FA будут приходить.</p>`,
        'Настройки SMTP сохранены, рассылка работает.',
      );
      mailTest = { ok: true };
    } catch (e) {
      mailTest = { ok: false, error: String((e as Error)?.message ?? e) };
    }
  }

  await writeAudit(
    { userId: user.userId, fullName: user.fullName },
    'settings' as any,
    'settings',
    null,
    'Настройки почты (SMTP)',
    `Изменены параметры рассылки: ${[smtpHost && 'SMTP-сервер', smtpPortRaw && 'порт', smtpSecure && 'TLS', smtpUser && 'пользователь', mailFrom && 'отправитель', appBaseUrl && 'базовый URL', smtpPassword && 'пароль'].filter(Boolean).join(', ') || 'сброс к переменным окружения'}`,
    c.req.header('x-forwarded-for') || c.req.header('x-real-ip'),
  ).catch(() => undefined);

  return c.json({ ok: true, config: getMailConfigView(), mailTest });
});

// POST /api/settings/mail/test — проверка подключения: шлёт тестовое письмо
// на адрес текущего администратора выбранным (сохранённым) SMTP-сервером.
app.post('/api/settings/mail/test', authMiddleware, requireRole(['admin']), async (c) => {
  if (!isSmtpConfigured()) {
    return c.json({ error: 'SMTP-сервер не настроен. Укажите адрес SMTP-сервера и сохраните настройки.' }, 400);
  }
  const user = c.get('user');
  const to = typeof user.email === 'string' && user.email ? user.email : '';
  if (!to) return c.json({ error: 'У вашего аккаунта нет адреса e-mail для теста' }, 400);
  try {
    await sendEmail(
      to,
      'Chlenix — тестовое письмо настроек SMTP',
      '<p>Если вы получили это письмо, параметры SMTP в админ-панели настроены верно и работают «на лету».</p>',
      'Тестовое письмо Chlenix: SMTP настроен верно.',
    );
    return c.json({ ok: true, sentTo: to });
  } catch (e) {
    return c.json({ error: `Отправка не удалась: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
});

