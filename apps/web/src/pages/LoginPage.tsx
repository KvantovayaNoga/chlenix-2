import { useState } from 'react';
import { Link, useNavigate } from '../router';
import { useAuthStore } from '../store/authStore';
import { Building2, LogIn, Eye, EyeOff, ShieldCheck, RefreshCw, ArrowLeft } from 'lucide-react';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Второй шаг входа нужен ТОЛЬКО при включённой 2FA: 6-значный код из
  // письма в поле «Код проверки». Подтверждение e-mail при входе убрано.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [codeNotice, setCodeNotice] = useState('');
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  // sessionNotice — причина мгновенного сброса сессии (например, админ
  // заблокировал учётную запись пользователя — п.4). Показываем баннером и
  // очищаем, чтобы сообщение не повторялось после повторного входа.
  const { login, verifyTwoFactor, resendLoginCode, sessionNotice, clearSessionNotice } = useAuthStore();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setChallenge(null);
    setCodeNotice('');
    setCode('');
    setLoading(true);
    const result = await login(email, password);
    setLoading(false);
    if (result.success) {
      navigate('/servers');
    } else if (result.requires2fa && result.challenge) {
      // Показываем окно ввода 6-значного кода из письма
      setChallenge(result.challenge);
      setCodeNotice(result.error || 'Мы отправили на вашу почту шестизначный код. Введите его ниже.');
    } else {
      setError(result.error || 'Ошибка входа');
    }
  };

  const handleVerify = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!challenge) return;
    if (!/^\d{6}$/.test(code)) {
      setError('Введите 6-значный цифровой код из письма');
      return;
    }
    setError('');
    setVerifying(true);
    const result = await verifyTwoFactor(challenge, code.trim());
    setVerifying(false);
    if (result.success) {
      navigate('/servers');
      return;
    }
    if (result.requires2fa && result.challenge) {
      // E-mail подтверждён, но включена 2FA — запрашиваем следующий код
      setChallenge(result.challenge);
      setCode(result.error ? '' : '');
      setCodeNotice(result.error || 'E-mail подтверждён. Введите код 2FA из нового письма.');
      return;
    }
    setError(result.error || 'Не удалось подтвердить код');
  };

  const handleResend = async () => {
    setResending(true);
    setError('');
    const result = await resendLoginCode(challenge ?? undefined, email || undefined);
    setResending(false);
    setCodeNotice(
      result.success
        ? 'Новый шестизначный код отправлен на почту. Проверьте входящие и папку «Спам» (код действует 10 минут).'
        : result.error || 'Не удалось отправить код. Проверьте настройки SMTP или обратитесь к администратору.',
    );
  };

  const backToPassword = () => {
    setChallenge(null);
    setCode('');
    setCodeNotice('');
    setError('');
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-indigo-50 to-slate-100 dark:from-slate-900 dark:via-indigo-950 dark:to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-indigo-500 rounded-2xl mb-4 shadow-xl shadow-indigo-500/30">
            <Building2 className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Chlenix</h1>
        </div>

        {/* Form */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl p-8 border border-gray-200 dark:border-gray-700">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-200 mb-6">Вход в систему</h2>

          {sessionNotice && (
            <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-700 dark:text-amber-300 text-sm">
              {sessionNotice}
              <button
                type="button"
                onClick={() => clearSessionNotice()}
                className="ml-2 text-xs underline opacity-70 hover:opacity-100"
              >
                скрыть
              </button>
            </div>
          )}

          {error && (
            <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg text-red-600 dark:text-red-300 text-sm">
              {error}
            </div>
          )}

          {/* -------- Шаг 2: ввод 6-значного кода из письма (2FA / подтверждение e-mail) -------- */}
          {challenge ? (
            <form onSubmit={handleVerify} className="space-y-4">
              <div className="p-4 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg text-sm space-y-2">
                <div className="flex items-start gap-2 text-indigo-700 dark:text-indigo-300">
                  <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium">Подтверждение по e-mail</p>
                    <p className="mt-1 text-indigo-600/90 dark:text-indigo-300/80">
                      {codeNotice || 'Мы отправили на вашу почту шестизначный цифровой код. Введите его в поле «Код проверки».'}
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Код проверки
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full px-4 py-3 text-center tracking-[0.5em] font-mono text-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none placeholder-gray-400 dark:placeholder-gray-500"
                  placeholder="000000"
                  autoFocus
                  required
                />
              </div>

              <button
                type="submit"
                disabled={verifying || code.length !== 6}
                className="w-full bg-indigo-600 text-white py-3 rounded-xl font-medium hover:bg-indigo-700 transition-all duration-200 flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/30 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <ShieldCheck className="w-5 h-5" />
                {verifying ? 'Проверка…' : 'Подтвердить код'}
              </button>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => void handleResend()}
                  disabled={resending}
                  className="inline-flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-300 underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
                  {resending ? 'Отправляем…' : 'Отправить код повторно'}
                </button>
                <button
                  type="button"
                  onClick={backToPassword}
                  className="inline-flex items-center gap-1.5 font-medium text-gray-500 dark:text-gray-400 underline underline-offset-2 hover:opacity-80"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Назад к входу
                </button>
              </div>
            </form>
          ) : (
          /* -------- Шаг 1: логин и пароль -------- */
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none placeholder-gray-400 dark:placeholder-gray-500"
                placeholder="your@email.com"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Пароль
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none pr-12 placeholder-gray-400 dark:placeholder-gray-500"
                  placeholder="••••••••"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-indigo-600 text-white py-3 rounded-xl font-medium hover:bg-indigo-700 transition-all duration-200 flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/30 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <LogIn className="w-5 h-5" />
              {loading ? 'Вход…' : 'Войти'}
            </button>
          </form>
          )}

          <div className="mt-6 text-center">
            <p className="text-gray-600 dark:text-gray-400 text-sm">
              Нет аккаунта?{' '}
              <Link to="/register" className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 font-medium">
                Зарегистрироваться
              </Link>
            </p>
          </div>
        </div>

        {/* Hint */}
        <div className="mt-6 bg-white/70 dark:bg-white/10 backdrop-blur-sm rounded-xl p-4 border border-gray-200 dark:border-white/20">
          <p className="text-slate-600 dark:text-slate-300 text-sm">
            Система предназначена для внутреннего учёта активов организации.
            Если вы устанавливаете сервис впервые —{' '}
            <Link to="/register" className="text-indigo-600 dark:text-indigo-300 hover:text-indigo-700 dark:hover:text-indigo-200 font-medium">
              зарегистрируйте первого пользователя
            </Link>
            : он автоматически получит роль администратора.
          </p>
        </div>
      </div>
    </div>
  );
}
