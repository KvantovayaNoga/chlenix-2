import { useParams, useNavigate } from '../router';
import { useAuthStore } from '../store/authStore';
import { ArrowLeft, Mail, Shield, Calendar, Edit, User as UserIcon, Upload, X, KeyRound, RefreshCw, Smartphone } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { AvatarUpload } from '../components/AvatarUpload';
import { AvatarCropper } from '../components/AvatarCropper';
import { HeadStar } from '../components/HeadStar';
import { formatDate } from '../utils/formatDate';

import { ROLE_LABELS, ROLE_DESCRIPTIONS } from '../types';

const roleLabels = ROLE_LABELS;

export function UserProfilePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { users, currentUser, updateUser, refreshUsers, confirmProfile, resendProfileCode, confirmUserEmail, resendUserEmailCode, setTwoFactor } = useAuthStore();
  const [isEditing, setIsEditing] = useState(false);
  const [editData, setEditData] = useState({ fullName: '', email: '', password: '', avatar: '' });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cropImage, setCropImage] = useState<string | null>(null);
  const [showCropModal, setShowCropModal] = useState(false);
  // Подтверждение смены данных/e-mail: 6-значный код из письма (без ссылок)
  const [pendingCode, setPendingCode] = useState('');
  const [pendingBusy, setPendingBusy] = useState(false);
  const [pendingMsg, setPendingMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  // 2FA
  const [twoFaBusy, setTwoFaBusy] = useState(false);
  const [twoFaMsg, setTwoFaMsg] = useState<string | null>(null);

  const user = users.find(u => u.id === id);

  // Если список ещё не загружен (например, прямой заход по ссылке) — подтягиваем его.
  useEffect(() => {
    if (!user && users.length === 0) void refreshUsers();
  }, [user, users.length, refreshUsers]);

  if (!user) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500 dark:text-gray-400">Пользователь не найден</p>
        <button onClick={() => navigate(-1)} className="mt-4 text-indigo-600 dark:text-indigo-400 hover:underline">
          Вернуться назад
        </button>
      </div>
    );
  }

  const canEdit = currentUser?.id === user.id || currentUser?.role === 'admin';

  const handleEdit = () => {
    setEditData({ fullName: user.fullName, email: user.email, password: '', avatar: user.avatar || '' });
    setIsEditing(true);
  };

  const handleSave = () => {
    const updates: any = { fullName: editData.fullName, email: editData.email, avatar: editData.avatar || undefined };
    if (editData.password) {
      updates.password = editData.password;
    }
    const res = updateUser(user.id, updates);
    // Смена e-mail подтверждается кодом — показываем сообщение сразу (результат
    // синхронизируется с currentUser в authStore, баннер ниже появится сам).
    void Promise.resolve(res).then((r: any) => {
      if (r?.success && r?.data?.emailChangePending) {
        setPendingMsg({ kind: 'ok', text: r.data.message || 'Код подтверждения отправлен на новый адрес' });
      } else if (!r?.success && r?.error) {
        setPendingMsg({ kind: 'err', text: r.error });
      }
    });
    setIsEditing(false);
  };

  // --- Подтверждение смены данных/e-mail 6-значным кодом из письма ---
  const isSelf = currentUser?.id === user.id;
  const showPendingBanner = !!user.emailChangePending && canEdit;
  const pendingEmail = user.pendingEmail || currentUser?.pendingEmail;

  const applyPendingCode = async () => {
    if (!/^\d{6}$/.test(pendingCode.trim())) {
      setPendingMsg({ kind: 'err', text: 'Введите 6-значный цифровой код из письма' });
      return;
    }
    setPendingBusy(true);
    setPendingMsg(null);
    const res = isSelf
      ? await confirmProfile(pendingCode.trim())
      : await confirmUserEmail(user.id, pendingCode.trim());
    setPendingBusy(false);
    if (res.success) {
      setPendingCode('');
      setPendingMsg({ kind: 'ok', text: 'Изменения профиля подтверждены' });
    } else {
      setPendingMsg({ kind: 'err', text: res.error || 'Не удалось подтвердить код' });
    }
  };

  const resendPendingCode = async () => {
    setPendingBusy(true);
    setPendingMsg(null);
    const res = isSelf ? await resendProfileCode() : await resendUserEmailCode(user.id);
    setPendingBusy(false);
    setPendingMsg(res.success
      ? { kind: 'ok', text: `Новый код отправлен${pendingEmail ? ` на ${pendingEmail}` : ' на почту'}` }
      : { kind: 'err', text: res.error || 'Не удалось отправить код повторно' });
  };

  // --- Включение/отключение двухфакторной аутентификации (только для себя) ---
  const toggleTwoFactor = async () => {
    if (!isSelf || twoFaBusy) return;
    setTwoFaBusy(true);
    setTwoFaMsg(null);
    const res = await setTwoFactor(!currentUser?.twoFactorEnabled);
    setTwoFaBusy(false);
    if (!res.success) {
      setTwoFaMsg(res.error || 'Не удалось изменить настройку 2FA');
    }
  };

  const applyCroppedAvatar = (cropped: string) => {
    updateUser(user.id, { avatar: cropped });
    setShowCropModal(false);
    setCropImage(null);
  };

  return (
    <div>
      <button onClick={() => navigate(-1)} className="flex items-center gap-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-800 dark:text-gray-200 mb-6">
        <ArrowLeft className="w-5 h-5" />
        <span>Назад</span>
      </button>

      <div className="max-w-2xl">
        <div className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-sm border border-gray-200 dark:border-gray-700">
          <div className="flex items-start justify-between mb-6">
            <div className="flex items-center gap-4">
              <div className="relative group">
                {user.avatar ? (
                  <>
                    <img 
                      src={user.avatar} 
                      alt={user.fullName} 
                      className="w-20 h-20 rounded-full object-cover border-2 border-gray-600"
                    />
                    {canEdit && (
                      <div 
                        className="absolute inset-0 bg-black/50 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload className="w-6 h-6 text-white" />
                      </div>
                    )}
                  </>
                ) : (
                  <div 
                    className={`w-20 h-20 bg-slate-700 rounded-full flex items-center justify-center text-2xl font-bold text-white ${canEdit ? 'cursor-pointer hover:bg-slate-600' : ''}`}
                    onClick={() => {
                      if (canEdit) {
                        fileInputRef.current?.click();
                      }
                    }}
                  >
                    {user.fullName.charAt(0)}
                    {canEdit && (
                      <div className="absolute inset-0 bg-black/50 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <Upload className="w-6 h-6 text-white" />
                      </div>
                    )}
                  </div>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (event) => {
                      setCropImage(event.target?.result as string);
                      setShowCropModal(true);
                    };
                    reader.readAsDataURL(file);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>
              <div>
                <h1 className="inline-flex items-center gap-2 text-2xl font-bold text-gray-800 dark:text-gray-200">
                  {/* Золотая звезда наследуется от привязанного сотрудника-руководителя */}
                  {user.isHeadEmployee && <HeadStar className="w-6 h-6" />}
                  <span>{user.fullName}</span>
                </h1>
                <p className="text-gray-400 mt-1">{user.email}</p>
                <span className={`inline-block mt-2 px-3 py-1 rounded-full text-xs font-medium ${
                  user.role === 'admin' ? 'bg-red-100 text-red-700' :
                  user.role === 'materially_responsible' ? 'bg-blue-100 text-blue-700' :
                  'bg-gray-100 text-gray-700'
                }`}>
                  <Shield className="w-3 h-3 inline mr-1" />
                  {roleLabels[user.role]}
                </span>
              </div>
            </div>
            {canEdit && !isEditing && (
              <button onClick={handleEdit} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors">
                <Edit className="w-4 h-4" />
                Редактировать
              </button>
            )}
          </div>

          {/* Баннер подтверждения смены данных/e-mail: 6-значный код из письма (без ссылок) */}
          {showPendingBanner && (
            <div className="mb-4 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-medium mb-1">
                <KeyRound className="w-4 h-4" />
                Требуется подтверждение
              </div>
              <p className="text-sm text-amber-700 dark:text-amber-400 mb-3">
                {pendingMsg?.kind === 'ok'
                  ? pendingMsg.text
                  : `Мы отправили 6-значный код подтверждения${pendingEmail ? ` на адрес ${pendingEmail}` : ' на почту'}. Введите его, чтобы применить изменения.`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={pendingCode}
                  onChange={(e) => setPendingCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Код проверки"
                  className="w-36 px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 tracking-widest text-center focus:ring-2 focus:ring-amber-500 outline-none"
                />
                <button
                  onClick={applyPendingCode}
                  disabled={pendingBusy || pendingCode.length !== 6}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg transition-colors"
                >
                  Подтвердить
                </button>
                <button
                  onClick={resendPendingCode}
                  disabled={pendingBusy}
                  className="flex items-center gap-1.5 px-3 py-2 text-sm text-amber-700 dark:text-amber-400 hover:underline disabled:opacity-50"
                >
                  <RefreshCw className="w-4 h-4" />
                  Отправить код повторно
                </button>
              </div>
              {pendingMsg?.kind === 'err' && (
                <p className="mt-2 text-sm text-red-600 dark:text-red-400">{pendingMsg.text}</p>
              )}
            </div>
          )}

          {isEditing ? (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-600 dark:text-gray-300 mb-2">Аватар</label>
                <AvatarUpload
                  currentAvatar={editData.avatar}
                  onAvatarChange={(avatar) => setEditData({ ...editData, avatar })}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-600 dark:text-gray-300 mb-1">ФИО</label>
                <input
                  type="text"
                  value={editData.fullName}
                  onChange={(e) => setEditData({ ...editData, fullName: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-600 dark:text-gray-300 mb-1">Email</label>
                <input
                  type="email"
                  value={editData.email}
                  onChange={(e) => setEditData({ ...editData, email: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-600 dark:text-gray-300 mb-1">Новый пароль (оставьте пустым, чтобы не менять)</label>
                <input
                  type="password"
                  value={editData.password}
                  onChange={(e) => setEditData({ ...editData, password: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-indigo-500 outline-none"
                  placeholder="••••••••"
                />
              </div>
              <div className="flex gap-3 pt-4">
                <button onClick={handleSave} className="px-5 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700">
                  Сохранить
                </button>
                <button onClick={() => setIsEditing(false)} className="px-5 py-2.5 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700">
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-gray-100 dark:bg-gray-700 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
                    <Mail className="w-4 h-4" />
                    Email
                  </div>
                  <p className="text-gray-800 dark:text-gray-200">{user.email}</p>
                </div>
                <div className="bg-gray-100 dark:bg-gray-700 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
                    <Shield className="w-4 h-4" />
                    Роль
                  </div>
                  <p className="text-gray-800 dark:text-gray-200">{roleLabels[user.role]}</p>
                  {/* Права роли — сворачиваемый список: не занимает место, пока не интересно */}
                  <details className="mt-2 group">
                    <summary className="cursor-pointer select-none text-xs text-indigo-500 hover:text-indigo-400 list-none flex items-center gap-1">
                      <span>Что доступно</span>
                      <span className="transition-transform group-open:rotate-90">›</span>
                    </summary>
                    <ul className="mt-2 space-y-1 text-xs text-gray-500 dark:text-gray-400 list-disc pl-4">
                      {(ROLE_DESCRIPTIONS[user.role] ?? []).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </details>
                </div>
                <div className="bg-gray-100 dark:bg-gray-700 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
                    <Calendar className="w-4 h-4" />
                    Дата создания
                  </div>
                  <p className="text-gray-800 dark:text-gray-200">{formatDate(user.createdAt)}</p>
                </div>
                <div className="bg-gray-100 dark:bg-gray-700 rounded-lg p-4">
                  <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
                    <UserIcon className="w-4 h-4" />
                    Статус
                  </div>
                  <p className={user.isActive ? 'text-green-400' : 'text-red-400'}>
                    {user.isActive ? 'Активен' : 'Заблокирован'}
                  </p>
                </div>
              </div>

              {/* Двухфакторная аутентификация: включается/отключается только для себя */}
              {isSelf && (
                <div className="flex items-center justify-between bg-gray-100 dark:bg-gray-700 rounded-lg p-4">
                  <div>
                    <div className="flex items-center gap-2 text-gray-600 dark:text-gray-300 font-medium">
                      <Smartphone className="w-4 h-4" />
                      Двухфакторная аутентификация (2FA)
                    </div>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                      При входе после пароля потребуется ввести 6-значный код из письма на вашу почту.
                    </p>
                    {twoFaMsg && <p className="text-sm text-red-600 dark:text-red-400 mt-1">{twoFaMsg}</p>}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!!currentUser?.twoFactorEnabled}
                    onClick={toggleTwoFactor}
                    disabled={twoFaBusy}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                      currentUser?.twoFactorEnabled ? 'bg-indigo-600' : 'bg-gray-300 dark:bg-gray-500'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                        currentUser?.twoFactorEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Модалка кадрирования: WYSIWYG — сохраняем ровно то, что видно в рамке */}
      {showCropModal && cropImage && (
        <AvatarCropper
          imageSrc={cropImage}
          onCrop={applyCroppedAvatar}
          onCancel={() => { setShowCropModal(false); setCropImage(null); }}
        />
      )}
    </div>
  );
}
