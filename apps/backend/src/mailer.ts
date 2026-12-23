// ============================================================
// Отправка почты (SMTP) — коды подтверждения и 2FA.
// Транспорт — nodemailer (полностью реализует SMTP-протокол: EHLO,
// SIZE, pipelining, все механизмы AUTH — LOGIN/PLAIN/XOAUTH2 и др.).
// Собственный «мини-клиент» на net/tls ранее определял поддержку AUTH
// по подстрке «LOGIN» в ответе EHLO; современные серверы (Яндекс,
// Gmail, Mail.ru) объявляют только «AUTH PLAIN» (иногда лишь после
// строки SIZE/pipelining), из-за чего корректные настройки ошибочно
// отвергались с сообщением «SMTP-сервер не поддерживает AUTH
// LOGIN/PLAIN». Конфигурация через переменные окружения (см.
// .env.example) и через админ-панель (app_settings). Если SMTP не
// настроен, письма логируются (dev-режим).
// ============================================================
import nodemailer from 'nodemailer';

// Конфигурация почты НЕ является неизменяемой: значения переменных окружения
// служат только начальными («bootstrap»). Администратор может менять их «на
// лету» через админ-панель (таблица app_settings, эндпоинты /api/settings/mail)
// — applyRuntimeSettings() перечитывает настройки из БД при старте сервера и
// после каждого сохранения. Новые значения применяются немедленно, БЕЗ
// перезапуска контейнеров.
interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  baseUrl: string;
}

const cfg: MailConfig = {
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  // secure: true — сразу TLS (обычно порт 465); false — STARTTLS на 587/25
  secure: /^(1|true|yes)$/i.test(process.env.SMTP_SECURE || (Number(process.env.SMTP_PORT || 587) === 465 ? 'true' : 'false')),
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || process.env.SMTP_USER || 'noreply@localhost',
  baseUrl: (process.env.APP_BASE_URL || '').replace(/\/+$/, ''),
};

// Базовый URL фронтенда для кнопки подтверждения в письме (геттер — чтобы
// учитывались изменения, сделанные администратором через админ-панель)
export function getAppBaseUrl(): string {
  return cfg.baseUrl;
}

export function isSmtpConfigured(): boolean {
  return !!cfg.host;
}

// Публичный снимок конфигурации для админ-панели (пароль не отдаётся наружу —
// только признак «задан»)
export function getMailConfigView() {
  return {
    smtpHost: cfg.host,
    smtpPort: String(cfg.port),
    smtpSecure: cfg.secure ? 'true' : 'false',
    smtpUser: cfg.user,
    smtpPasswordSet: !!cfg.pass,
    mailFrom: cfg.from,
    appBaseUrl: cfg.baseUrl,
  };
}

// Применяет переопределения из таблицы app_settings поверх текущих значений.
// Пустая строка означает «сбросить к значению из переменных окружения».
export async function applyRuntimeSettings(prisma: {
  appSetting: { findMany: (a: any) => Promise<Array<{ key: string; value: string | null }>> };
}): Promise<void> {
  let rows: Array<{ key: string; value: string | null }> = [];
  try {
    rows = await prisma.appSetting.findMany({});
  } catch {
    // Таблица ещё не создана (миграция не применена) — остаёмся на env
    return;
  }
  const m: Record<string, string> = {};
  for (const r of rows) if (r.value !== null && r.value !== '') m[r.key] = r.value;

  const envDefaults: MailConfig = {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    secure: /^(1|true|yes)$/i.test(process.env.SMTP_SECURE || (Number(process.env.SMTP_PORT || 587) === 465 ? 'true' : 'false')),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || 'noreply@localhost',
    baseUrl: (process.env.APP_BASE_URL || '').replace(/\/+$/, ''),
  };

  cfg.host = m.smtpHost ?? envDefaults.host;
  cfg.port = m.smtpPort ? Number(m.smtpPort) || envDefaults.port : envDefaults.port;
  // Если администратор явно не переключал чекбокс SSL, режим определяется по
  // порту так же, как при bootstrap из переменных окружения: порт 465 — SMTPS
  // (TLS сразу), 587/25 — STARTTLS. Раньше при сохранении формы без явного
  // smtpSecure всегда включался STARTTLS, и корректные настройки Яндекса на
  // порту 465 («SSL») после любого последующего сохранения молча ломались:
  // TLS-рукопожатие на 465 не проходило, письма не отправлялись, а вход и
  // регистрация оставались заблокированы требованием подтверждения e-mail.
  cfg.secure = m.smtpSecure
    ? /^(1|true|yes)$/i.test(m.smtpSecure)
    : m.smtpPort
      ? Number(m.smtpPort) === 465 || /^(1|true|yes)$/i.test(process.env.SMTP_SECURE || '')
      : envDefaults.secure;
  cfg.user = m.smtpUser ?? envDefaults.user;
  cfg.pass = m.smtpPassword ?? envDefaults.pass;
  cfg.from = m.mailFrom ?? cfg.user ?? envDefaults.from;
  if (!cfg.from) cfg.from = 'noreply@localhost';
  cfg.baseUrl = (m.appBaseUrl ?? envDefaults.baseUrl).replace(/\/+$/, '');
  // Конфигурация изменилась — транспорт nodemailer будет пересоздан при следующей отправке
  invalidateMailTransport();
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
}


// ---- nodemailer-транспорт -------------------------------------------------
// Кэш транспорта: пересоздаётся при любом изменении конфигурации (env или
// сохранение настроек в админ-панели -> applyRuntimeSettings инвалидирует кэш).
let cachedTransporter: nodemailer.Transporter | null = null;
let cachedSignature = '';

function transportSignature(): string {
  return [cfg.host, cfg.port, cfg.secure ? 'ssl' : 'starttls', cfg.user].join('|');
}

function getTransporter(): nodemailer.Transporter {
  const sig = transportSignature();
  if (cachedTransporter && cachedSignature === sig) return cachedTransporter;
  cachedTransporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    // secure:true -> SMTPS сразу (порт 465); false -> STARTTLS на 587/25
    secure: cfg.secure,
    auth: cfg.user && cfg.pass ? { user: cfg.user, pass: cfg.pass } : undefined,
    // Яндекс/Gmail требуют корректный TLS SNI и проверку сертификата
    tls: { servername: cfg.host },
    connectionTimeout: 25_000,
    greetingTimeout: 25_000,
    socketTimeout: 30_000,
  });
  cachedSignature = sig;
  return cachedTransporter;
}

export function invalidateMailTransport(): void {
  cachedTransporter = null;
  cachedSignature = '';
}

// Человекочитаемая расшифровка ошибок nodemailer
function describeSmtpError(e: unknown): Error {
  const err = e as any;
  const code = String(err?.code || '');
  const resp = String(err?.response || '');
  const msg = String(err?.message || err);
  if (code === 'EAUTH') {
    if (/535/i.test(resp)) return new Error('SMTP-авторизация отклонена (535): проверьте логин и пароль — для Яндекса/Mail.ru/Gmail нужен «пароль приложения», а не обычный пароль ящика');
    return new Error(`SMTP-авторизация не удалась: ${resp || msg}`);
  }
  if (code === 'ECONNECTION' || /connect|timeout/i.test(msg)) {
    return new Error(`Не удалось подключиться к ${cfg.host}:${cfg.port} — проверьте хост/порт и что сервер не блокирует исходящие порты 25/465/587 (${msg})`);
  }
  if (code === 'ETLS' || /SSL|TLS|handshake/i.test(msg)) {
    return new Error(`Ошибка TLS-рукопожатия с ${cfg.host}:${cfg.port} — для порта 465 включите «SSL», для 587/25 выключите (STARTTLS): ${msg}`);
  }
  if (/\b5\d\d\b/.test(resp)) return new Error(`SMTP-сервер отклонил письмо: ${resp}`);
  return new Error(msg);
}

export async function sendEmail(to: string, subject: string, html: string, text?: string): Promise<void> {
  if (!isSmtpConfigured()) {
    log_skip(to, subject, text ?? html);
    return;
  }

  const fromAddr = cfg.from && cfg.from !== 'noreply@localhost' ? cfg.from : (cfg.user || cfg.from);
  try {
    await getTransporter().sendMail({
      from: fromAddr,
      to,
      subject,
      text: text ?? html.replace(/<[^>]+>/g, ' '),
      html,
    });
    return;
  } catch (e) {
    throw describeSmtpError(e);
  }


}

// Письмо с 6-значным кодом подтверждения (регистрация / смена данных профиля).
// Ссылки в письмах больше нет — только цифровой код, который пользователь
// вводит в поле «Код проверки».
export function codeEmailHtml(
  fullName: string,
  code: string,
  title: string,
  purposeText: string,
): { subject: string; html: string; text: string } {
  const subject = `${title} — ${code}`;
  const safeName = escapeHtml(fullName);
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;background:#f1f5f9;padding:24px">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;border:1px solid #e2e8f0">
<h2 style="margin:0 0 16px;color:#0f172a">Chlenix — ${escapeHtml(title)}</h2>
<p style="color:#334155">Здравствуйте, ${safeName}!</p>
<p style="color:#334155">${escapeHtml(purposeText)}</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#4f46e5;text-align:center;margin:24px 0">${escapeHtml(code)}</p>
<p style="color:#64748b;font-size:13px">Код действует 10 минут. Введите его в поле «Код проверки». Никому его не сообщайте. Если действие выполняли не вы — немедленно смените пароль.</p>
</div></body></html>`;
  const text = `Здравствуйте, ${fullName}!\n\n${purposeText}\n\nВаш код подтверждения: ${code}\nКод действует 10 минут. Никому его не сообщайте.`;
  return { subject, html, text };
}

export function twoFactorHtml(fullName: string, code: string): { subject: string; html: string; text: string } {
  const subject = `Код подтверждения входа — ${code}`;
  const safeName = escapeHtml(fullName);
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;background:#f1f5f9;padding:24px">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;border:1px solid #e2e8f0">
<h2 style="margin:0 0 16px;color:#0f172a">Chlenix — код двухфакторной аутентификации</h2>
<p style="color:#334155">Здравствуйте, ${safeName}!</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#4f46e5;text-align:center;margin:24px 0">${escapeHtml(code)}</p>
<p style="color:#64748b;font-size:13px">Код действует 10 минут. Никому его не сообщайте. Если вы не пытались войти в систему — немедленно смените пароль.</p>
</div></body></html>`;
  const text = `Здравствуйте, ${fullName}!\n\nВаш код входа в Chlenix: ${code}\nКод действует 10 минут. Если вы не пытались войти — немедленно смените пароль.`;
  return { subject, html, text };
}

function log_skip(to: string, subject: string, content: string) {
  // SMTP не настроен: пишем в лог, чтобы разработчик/админ мог вручную
  // передать пользователю ссылку или код.
  console.log(`[mailer] SMTP не настроен (SMTP_HOST пуст). Письмо «${subject}» для ${to} НЕ отправлено. Содержимое:\n${content.slice(0, 500)}`);
}
