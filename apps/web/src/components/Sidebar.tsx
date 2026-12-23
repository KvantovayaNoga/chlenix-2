import { NavLink, useNavigate, useLocation } from '../router';
import { useAuthStore } from '../store/authStore';
import { useDataStore } from '../store/dataStore';
import { useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Monitor,
  Server,
  UserCog,
  LogOut,
  Shield,
  Cpu,
  Info,
  ChevronLeft,
  ChevronRight,
  Building2,
  BookMarked,
  Plus,
  ArrowLeftRight,
  Layers,
  ShieldCheck,
  BarChart3,
} from 'lucide-react';
import { hasVirtualizationFeature } from '../utils/virtualization';
import { ROLE_LABELS } from '../types';

const roleLabels = ROLE_LABELS;

const roleColors: Record<string, string> = {
  admin: 'bg-red-100 text-red-700',
  hr_specialist: 'bg-pink-100 text-pink-700',
  sysadmin: 'bg-emerald-100 text-emerald-700',
  materially_responsible: 'bg-blue-100 text-blue-700',
  viewer: 'bg-gray-100 text-gray-700',
};

export function Sidebar() {
  const { currentUser, logout, canManageUsers, canManageServers, canCreateOrganization, canSwitchOrganization, myOrganizations, effectiveRole, impersonatedRole, setImpersonatedRole } = useAuthStore();
  // Режим имитации роли (отладка интерфейса администратором, см. «Администрирование»):
  // сайдбар показывается так, как его видит пользователь с выбранной ролью;
  // кнопка «Админка» внизу (над «Выйти») СРАЗУ снимает имитацию и возвращает
  // полный интерфейс администратора (без перехода на /admin).
  const isImpersonating = !!impersonatedRole;
  const { organizations, equipment, virtualMachines } = useDataStore();
  // «Платформа виртуализации» изначально скрыта: пункт появляется в сайдбаре,
  // когда хотя бы у одного сервера/ВМ выставлена роль в системе виртуализации.
  const showVirtualization = hasVirtualizationFeature(equipment, virtualMachines);
  const organization = organizations.find((o) => o.id === currentUser?.organizationId);
  const hasOrganization = !!currentUser?.organizationId;
  const navigate = useNavigate();
  const location = useLocation();
  // Активный пункт (для окраски иконки): ТОЛЬКО точное совпадение маршрута.
  // Раньше использовался префиксный матчинг (startsWith), из-за чего при выборе
  // «Физические серверы» (/servers/physical) или «Платформа виртуализации»
  // (/servers/virtualization) подсвечивалась ещё и «Виртуальные машины»
  // (/servers) как родительский путь. Комплексное выделение убрано: выделена
  // должна быть только та категория, которая выбрана. Вложенные страницы
  // (например /employees/123) активным родителем не подсвечиваются — там
  // используется собственная навигация.
  const isActiveItem = (to: string) => location.pathname === to;
  const [isMinimized, setIsMinimized] = useState(false);

  // Список организаций для отображения кнопки «Сменить организацию» (админ — все организации системы).
  // Само переключение вынесено на отдельную страницу /organization/switch (карточки с реквизитами).
  const accessibleOrgs = myOrganizations();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const handleProfileClick = () => {
    if (currentUser) {
      navigate(`/users/${currentUser.id}`);
    }
  };

  // Логика: нет организации — нет её наполнения.
  // Без активной организации показываем только «Обзор» и «Организация» (создание).
  // Пункты навигации. Для АКТИВНОЙ ссылки иконка рисуется на цветном
  // квадратном фоне с закруглёнными краями (по аналогии с карточками ролей
  // на «Физических серверах» и «Платформе виртуализации»): яркий фон + белая
  // иконка поверх — контраст гарантирован на любом фоне. Неактивные иконки —
  // белые без фона; текст активной ссылки остаётся белым.
  const navItems = [
    { to: '/dashboard', label: 'Обзор', icon: LayoutDashboard, activeIconBg: 'bg-indigo-500' },
    {
      to: hasOrganization ? '/organization' : '/organization/create',
      label: organization ? organization.shortName || organization.name : 'Создать организацию',
      icon: Building2,
      activeIconBg: 'bg-emerald-500',
    },
    ...(hasOrganization
      ? [
          // Матрица доступа к разделам (синхронизировано с бэкендом):
          // - «Штатное расписание»: просмотр — всем, редактирование по canEditDirectory()
          //   (HR: всё кроме ЦОД; sysadmin: только ЦОД);
          // - серверные разделы: admin + sysadmin (SERVER_ROLES) — МОЛ и HR не видят;
          // - «Сотрудники»: всем (CRUD-кнопки на странице — admin+HR);
          // - «Оборудование»: всем (viewer/МОЛ — просмотр и связки).
          { to: '/staff', label: 'Штатное расписание', icon: BookMarked, activeIconBg: 'bg-sky-500' },
          ...((isImpersonating ? impersonatedRole === 'sysadmin' : canManageServers())
            ? [
                { to: '/servers/physical', label: 'Физические серверы', icon: Server, activeIconBg: 'bg-red-500' },
                { to: '/servers', label: 'Виртуальные машины', icon: Cpu, activeIconBg: 'bg-violet-500' },
                ...(showVirtualization
                  ? [{ to: '/servers/virtualization', label: 'Платформа виртуализации', icon: Layers, activeIconBg: 'bg-purple-500' }]
                  : []),
              ]
            : []),
          ...(!(isImpersonating && impersonatedRole === 'sysadmin')
            ? [
                { to: '/employees', label: 'Сотрудники', icon: Users, activeIconBg: 'bg-blue-500' },
                { to: '/equipment', label: 'Оборудование', icon: Monitor, activeIconBg: 'bg-teal-500' },
              ]
            : []),
        ]
      : []),
  ];

  // Имитация другой роли скрывает админские разделы из навигации — для возврата
  // служит кнопка «Админка» внизу сайдбара (ведёт в /admin).
  if (canManageUsers() && !isImpersonating) {
    if (hasOrganization) navItems.push({ to: '/users', label: 'Пользователи', icon: UserCog, activeIconBg: 'bg-amber-500' });
    // Статистика по организациям — админский раздел (перенесён со «Обзора» ради UI/UX)
    navItems.push({ to: '/admin/stats', label: 'Статистика', icon: BarChart3, activeIconBg: 'bg-emerald-600' });
    // Раздел «Администрирование» (заявки на вступление) — только администратор системы
    navItems.push({ to: '/admin', label: 'Администрирование', icon: ShieldCheck, activeIconBg: 'bg-indigo-600' });
    navItems.push({ to: '/about', label: 'О системе', icon: Info, activeIconBg: 'bg-slate-600' });
  }


  return (
    <aside className={`${isMinimized ? 'w-20' : 'w-80'} bg-slate-900 text-white flex flex-col h-screen sticky top-0 transition-all duration-300`}>
      {/* Header */}
      <div className="p-4 border-b border-slate-700 flex items-center justify-between">
        {!isMinimized && (
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-lg flex items-center justify-center shadow-lg shadow-indigo-500/30">
              <Cpu className="w-6 h-6" />
            </div>
            <h1 className="font-bold text-lg tracking-tight">Chlenix</h1>
          </div>
        )}
        <button
          onClick={() => setIsMinimized(!isMinimized)}
          className="p-2 hover:bg-slate-800 rounded-lg transition-colors"
          title={isMinimized ? 'Развернуть' : 'Свернуть'}
        >
          {isMinimized ? <ChevronRight className="w-5 h-5" /> : <ChevronLeft className="w-5 h-5" />}
        </button>
      </div>

      {/* Profile */}
      <div 
        className="p-4 border-b border-slate-700 cursor-pointer hover:bg-slate-800 transition-colors"
        onClick={handleProfileClick}
        title={isMinimized ? currentUser?.fullName : ''}
      >
        {isMinimized ? (
          <div className="flex justify-center">
            {currentUser?.avatar ? (
              <img src={currentUser.avatar} alt={currentUser.fullName} className="w-10 h-10 rounded-full object-cover" />
            ) : (
              <div className="w-10 h-10 bg-slate-700 rounded-full flex items-center justify-center text-sm font-medium">
                {currentUser?.fullName.charAt(0)}
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3">
            {currentUser?.avatar ? (
              <img src={currentUser.avatar} alt={currentUser.fullName} className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
            ) : (
              <div className="w-10 h-10 bg-slate-700 rounded-full flex items-center justify-center text-sm font-medium flex-shrink-0">
                {currentUser?.fullName.charAt(0)}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{currentUser?.fullName}</p>
              <span className={`inline-block mt-1 text-xs px-2 py-0.5 rounded-full ${roleColors[effectiveRole || currentUser?.role || 'viewer']}`}>
                <Shield className="w-3 h-3 inline mr-1" />
                {roleLabels[effectiveRole || currentUser?.role || 'viewer']}
                {isImpersonating && ' (имитация)'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Navigation. Плотность списка: уменьшены отступы контейнера и межстрочный
          интервал, чтобы все категории помещались без скролла. */}
      <nav className="flex-1 px-4 py-2 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => (
          <div key={item.to}>
            <NavLink
              to={item.to}
              end
              className={({ isActive }) =>
                `flex items-center ${isMinimized ? 'justify-center' : 'gap-3'} px-4 py-2 rounded-lg transition-all duration-200 ${
                  isActive
                    ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/30'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`
              }
              title={isMinimized ? item.label : ''}
            >
              {isActiveItem(item.to) ? (
                // Активная иконка: белая глиф на цветном квадрате со скруглением
                <span className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${item.activeIconBg} shadow-sm`}>
                  <item.icon className="w-[18px] h-[18px] text-white" />
                </span>
              ) : (
                <item.icon className="w-5 h-5 flex-shrink-0" />
              )}
              {!isMinimized && <span className="font-medium truncate">{item.label}</span>}
            </NavLink>

            {/* Блок организаций: кнопка перехода на страницу «Сменить организацию» — НАД текущей
                организацией; создание второй организации — под ней (см. ниже).
                Смена организации доступна только admin и HR (canSwitchOrganization):
                МОЛ, системный администратор и пользователь менять её не могут. */}
            {!isMinimized && item.icon === Building2 && organization && accessibleOrgs.length > 1 && canSwitchOrganization() && (
              <button
                onClick={() => navigate('/organization/switch')}
                className="flex items-center gap-2 w-full mt-1 ml-3 px-3 py-2 rounded-lg text-xs uppercase tracking-wide text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
                title="Открыть список всех организаций"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                Сменить организацию
              </button>
            )}
            {/* «Создать организацию» — синхронно с бэкендом: ORG_CREATE_ROLES (admin|hr_specialist) */}
            {!isMinimized && item.icon === Building2 && organization && (isImpersonating ? impersonatedRole !== 'sysadmin' && impersonatedRole !== 'materially_responsible' && impersonatedRole !== 'viewer' : canCreateOrganization()) && (
              <div className="mt-1 ml-3 border-l border-slate-700 pl-2 space-y-1">
                <button
                  onClick={() => navigate('/organization/create')}
                  className="flex items-center gap-2 w-full px-3 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                  title="Создать новую организацию"
                >
                  <Plus className="w-4 h-4 flex-shrink-0" />
                  Создать организацию
                </button>
              </div>
            )}
          </div>
        ))}
      </nav>

      {/* «Админка» — возврат из режима имитации роли к полному интерфейсу
          администратора: кнопка СРАЗУ снимает имитацию (setImpersonatedRole(null)),
          навигация и права в UI мгновенно возвращаются к админским.
          Показывается только когда администратор включил имитацию другой роли. */}
      {isImpersonating && (
        <div className="px-4 pt-2">
          <button
            onClick={() => setImpersonatedRole(null)}
            className={`flex items-center ${isMinimized ? 'justify-center' : 'gap-3'} px-4 py-2 rounded-lg bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-200 transition-all duration-200 w-full`}
            title={isMinimized ? 'Вернуть интерфейс администратора' : 'Снять имитацию роли и вернуть полный интерфейс администратора'}
          >
            <ShieldCheck className="w-5 h-5 flex-shrink-0" />
            {!isMinimized && <span className="font-medium">Админка</span>}
          </button>
        </div>
      )}

      {/* Logout */}
      <div className="p-4 border-t border-slate-700">
        <button
          onClick={handleLogout}
          className={`flex items-center ${isMinimized ? 'justify-center' : 'gap-3'} px-4 py-3 rounded-lg text-slate-300 hover:bg-red-600/20 hover:text-red-400 transition-all duration-200 w-full`}
          title={isMinimized ? 'Выйти' : ''}
        >
          <LogOut className="w-5 h-5 flex-shrink-0" />
          {!isMinimized && <span className="font-medium">Выйти</span>}
        </button>
      </div>
    </aside>
  );
}
