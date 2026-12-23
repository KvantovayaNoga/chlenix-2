// ============================================================
// Страница регистрации.
// Упрощённая схема (решение от 2026-11): на форме регистрации НЕТ
// опций «Присоединиться к существующей организации» и «Создать
// организацию после регистрации», нет и ожидания подтверждения
// администратором. Аккаунт создаётся сразу активным:
// - первый пользователь системы становится администратором;
// - остальные регистрируются как «Пользователь» БЕЗ организации.
// Организацию пользователь выбирает сам после входа: раздел
// «Организация» → заявка на вступление, которую одобряет
// администратор или кадровый специалист («Администрирование»).
// ============================================================
import { useEffect, useState } from 'react';
import { Link, useNavigate } from '../router';
import { useAuthStore } from '../store/authStore';
import { api } from '../api/client';
import { Building2, UserPlus, Eye, EyeOff, ArrowRight, ShieldCheck } from 'lucide-react';

export function RegisterPage() {
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  // Есть ли в системе активный администратор (из публичного эндпоинта):
  // если нет — регистрируется первый пользователь (будущий админ).
  const [hasAdmin, setHasAdmin] = useState(true);
  // Есть ли в системе организации — нужно только для подсказки первому
  // пользователю (остальные сами подадут заявку после входа).
  const [hasOrgs, setHasOrgs] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { register } = useAuthStore();
  // Первый пользователь — тот, после кого в системе ещё нет активного
  // администратора (проверка на бэкенде: userCount === 0).
  const isFirstUser = !hasAdmin;
  const navigate = useNavigate();

  // Публичный эндпоинт GET /api/public/organizations отдаёт список организаций
  // (только id + shortName) и флаг hasAdmin — есть ли активный администратор.
  useEffect(() => {
    void (async () => {
      try {
        const res = await api.get<{ organizations: { id: string; shortName: string }[]; hasAdmin: boolean }>('/public/organizations');
        setHasOrgs((res.organizations ?? []).length > 0);
        setHasAdmin(!!res.hasAdmin);
      } catch {
        setError('Не удалось загрузить данные системы. Попробуйте позже.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (formData.password !== formData.confirmPassword) {
      setError('Пароли не совпадают');
      return;
    }

    if (formData.password.length < 6) {
      setError('Пароль должен содержать минимум 6 символов');
      return;
    }

    setLoading(true);
    const result = await register(formData.email, formData.password, formData.fullName);
    setLoading(false);
    if (!result.success) {
      setError(result.error || 'Ошибка регистрации');
      return;
    }
    // Подтверждение по ссылке из письма больше НЕ требуется: аккаунт создаётся
    // сразу активным, сессия уже установлена — входим в систему немедленно.
    navigate('/dashboard');
  };

  const handleChange = (field: string, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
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
          <p className="text-slate-400 mt-2">Регистрация в системе</p>
        </div>

        {/* Form */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl p-8 border border-gray-200 dark:border-gray-700">
          <h2 className="text-2xl font-bold text-gray-200 mb-2">Создать аккаунт</h2>
          {isFirstUser && (
            <div className="mb-5 p-3 bg-indigo-900/30 border border-indigo-700/60 rounded-xl text-indigo-200 text-sm flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-indigo-400 mt-0.5 flex-shrink-0" />
              Вы первый пользователь в системе — после регистрации вы автоматически получите роль администратора.
            </div>
          )}
          <p className="text-gray-600 dark:text-gray-400 text-sm mb-6 flex items-start gap-2">
            <ArrowRight className="w-4 h-4 text-indigo-400 mt-0.5 flex-shrink-0" />
            {isFirstUser
              ? hasOrgs
                ? 'После входа вы сможете выбрать организацию из списка или создать новую.'
                : 'После входа в систему вы сможете создать свою организацию и начать учёт активов.'
              : 'Аккаунт создаётся сразу активным. После входа вы сможете подать заявку на вступление в организацию в разделе «Организация».'}
          </p>

          {error && (
            <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg text-red-600 dark:text-red-300 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">
                ФИО
              </label>
              <input
                type="text"
                value={formData.fullName}
                onChange={(e) => handleChange('fullName', e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none placeholder-gray-400 dark:placeholder-gray-500"
                placeholder="Иванов Иван Иванович"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">
                Email
              </label>
              <input
                type="email"
                value={formData.email}
                onChange={(e) => handleChange('email', e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none placeholder-gray-400 dark:placeholder-gray-500"
                placeholder="your@email.com"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">
                Пароль
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={formData.password}
                  onChange={(e) => handleChange('password', e.target.value)}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none pr-12 placeholder-gray-400 dark:placeholder-gray-500"
                  placeholder="Минимум 6 символов"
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

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">
                Подтверждение пароля
              </label>
              <input
                type="password"
                value={formData.confirmPassword}
                onChange={(e) => handleChange('confirmPassword', e.target.value)}
                className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all outline-none placeholder-gray-400 dark:placeholder-gray-500"
                placeholder="Повторите пароль"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-indigo-600 text-white py-3 rounded-xl font-medium hover:bg-indigo-700 transition-all duration-200 flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/30 mt-6 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <UserPlus className="w-5 h-5" />
              {loading ? 'Регистрация…' : 'Зарегистрироваться'}
            </button>
          </form>

          <div className="mt-6 text-center">
            <p className="text-gray-600 dark:text-gray-400 text-sm">
              Уже есть аккаунт?{' '}
              <Link to="/login" className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 font-medium">
                Войти
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
