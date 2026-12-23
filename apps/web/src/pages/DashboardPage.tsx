import { useMemo, useState } from 'react';
import { useDataStore } from '../store/dataStore';
import { useAuthStore } from '../store/authStore';
import { VMDetailModal } from './ServersPage';
import { Monitor, Cpu, Server, Wrench, CheckCircle, ShieldCheck, ChevronRight } from 'lucide-react';
import { ROLE_LABELS } from '../types';

/**
 * Страница «Обзор» — дружелюбная к обычному пользователю (UI/UX-ревизия):
 *  • общей агрегированной статистики по системе здесь больше нет — она
 *    перенесена в административный раздел «Статистика» (/admin/stats);
 *  • пользователь видит только то, что касается лично его: закреплённую
 *    технику и свои виртуальные машины.
 */
export function DashboardPage() {
  const {
    virtualMachines, equipment, employees, departments, services,
  } = useDataStore();
  const { canManageServers, isAdmin, currentUser, users } = useAuthStore();
  // Клик по ВМ в блоке «Мои виртуальные машины» открывает ту же модалку,
  // что и в категории «Виртуальные машины». Снимок на момент открытия, актуальная
  // версия резолвится из стора (см. ServersPage).
  const [selectedVMSnapshot, setSelectedVM] = useState<any | null>(null);
  const selectedVM = useMemo(
    () => (selectedVMSnapshot ? virtualMachines.find((v) => v.id === selectedVMSnapshot.id) ?? selectedVMSnapshot : null),
    [selectedVMSnapshot, virtualMachines],
  );

  // Иерархия видимости (зеркало бэкенда): обычный сотрудник видит только свои ВМ,
  // начальник отдела — ВМ подчинённых, «Руководство» — все ВМ организации.
  const vis = currentUser?.equipmentVisibility;
  const visibleVMs = useMemo(() => (vis && !vis.all
    ? virtualMachines.filter((vm: any) => {
        const ids = new Set<string>(vis.employeeIds ?? []);
        return (vm.responsibleEmployeeId && ids.has(vm.responsibleEmployeeId)) ||
               (vm.serviceResponsibleEmployeeId && ids.has(vm.serviceResponsibleEmployeeId));
      })
    : virtualMachines), [virtualMachines, vis]);

  // Личная техника: оборудование, закреплённое за сотрудниками из зоны видимости
  // пользователя (для обычного сотрудника это ровно его собственный ПК).
  const myEquipment = useMemo(() => {
    if (vis?.all) return []; // для админов/руководства «личная техника» не определяется
    const ids = new Set<string>(vis?.employeeIds ?? []);
    if (ids.size === 0) return [];
    return equipment.filter((item) => item.assignedToEmployeeId && ids.has(item.assignedToEmployeeId));
  }, [equipment, vis]);

  const getEmployeeName = (id: string | null) => {
    if (!id) return '—';
    const emp = employees.find(e => e.id === id);
    return emp ? `${emp.lastName} ${emp.firstName}` : 'Неизвестный';
  };
  const getServerName = (serverId: string | null) => {
    if (!serverId) return '—';
    const server = equipment.find(s => s.id === serverId);
    return server?.name || serverId;
  };
  const getClusterName = (clusterId: string | null | undefined) => {
    if (!clusterId) return '—';
    const cl = equipment.find(s => s.id === clusterId);
    return cl ? (cl.clusterName || cl.name) : clusterId;
  };
  const getVmClusterName = (vm: any): string => {
    const host = vm?.hostServerId ? equipment.find(s => s.id === vm.hostServerId) : null;
    if (!host?.parentClusterId) return '—';
    return getClusterName(host.parentClusterId);
  };
  const getUserName = (userId: string | null) => {
    if (!userId) return '—';
    const user = users.find(u => u.id === userId);
    return user?.fullName || 'Система';
  };

  const statusBadge = (status: string) => {
    const map: Record<string, { label: string; cls: string }> = {
      exploitation: { label: 'В эксплуатации', cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
      exploitation_restricted: { label: 'С ограничениями', cls: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300' },
      reserve: { label: 'В резерве', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
      repair: { label: 'В ремонте', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
      removed_from_register: { label: 'Снят с учёта', cls: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300' },
      lost_stolen: { label: 'Утерян', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
      unfit: { label: 'Негоден', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
      for_writeoff: { label: 'К списанию', cls: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300' },
    };
    const s = map[status] ?? { label: status, cls: 'bg-gray-100 text-gray-600' };
    return <span className={`px-2 py-1 rounded text-xs font-medium ${s.cls}`}>{s.label}</span>;
  };

  const isLeader = departments.some((d: any) => d.headEmployeeId === currentUser?.employee?.id);

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-700 dark:text-gray-200">Привет, {currentUser?.fullName?.split(' ')[0] ?? 'коллега'} 👋</h1>
        <p className="text-gray-600 dark:text-gray-400 mt-1">
          Здесь только то, что касается вас. Полная статистика по компании — у руководства в разделе «Статистика».
        </p>
      </div>

      {/* Роль: компактно, без вертикального раздувания. Подробное описание — по клику. */}
      <div className="mb-8">
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium ${
            currentUser?.role === 'admin' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' :
            currentUser?.role === 'materially_responsible' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' :
            'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          {ROLE_LABELS[currentUser?.role ?? 'viewer']}
        </span>
        <details className="mt-2 max-w-xl group">
          <summary className="cursor-pointer text-sm text-indigo-600 dark:text-indigo-400 hover:underline select-none list-none flex items-center gap-1">
            <ChevronRight className="w-4 h-4 transition-transform group-open:rotate-90" />
            Что мне доступно?
          </summary>
          <ul className="mt-2 ml-5 space-y-1 text-sm text-gray-600 dark:text-gray-400 list-disc">
            <li>Просмотр сотрудников, организаций и справочников — доступен всем.</li>
            <li>Личная техника и карточки ваших устройств — в блоке ниже.</li>
            {isLeader && <li>Как руководитель подразделения вы видите технику и ВМ подчинённых.</li>}
            {(currentUser?.role === 'materially_responsible') && <li>Вы можете закреплять и снимать оборудование с сотрудников.</li>}
            {(currentUser?.role === 'sysadmin' || isAdmin()) && <li>Управление серверами, ВМ и ЦОД — в разделе «Инфраструктура».</li>}
            {(currentUser?.role === 'hr_specialist') && <li>Кадровые данные и штатное расписание — в разделах «Сотрудники» и «Штатное расписание».</li>}
            {isAdmin() && <li>Полная статистика по организациям — в разделе «Статистика».</li>}
          </ul>
        </details>
      </div>

      {/* Моя техника */}
      {!vis?.all && (
        <div className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-sm border border-gray-100 dark:border-gray-700 mb-6">
          <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4 flex items-center gap-2">
            <Monitor className="w-5 h-5 text-teal-600 dark:text-teal-400" />
            {isLeader ? 'Техника моего подразделения' : 'Моя техника'}
          </h3>
          {myEquipment.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 py-2">
              <CheckCircle className="w-4 h-4 text-green-500" />
              За вами пока ничего не закреплено. Если техника должна быть вашей — обратитесь к материально ответственному лицу.
            </div>
          ) : (
            <div className="space-y-2">
              {myEquipment.map(item => (
                <div key={item.id} className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                  <div className="flex items-center gap-3 min-w-0">
                    <Monitor className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-gray-700 dark:text-gray-200 truncate">{item.name}</p>
                      <p className="text-xs text-gray-600 dark:text-gray-400 truncate">
                        {[item.brand, item.model].filter(Boolean).join(' ')}
                        {item.inventoryNumber ? ` • инв. ${item.inventoryNumber}` : ''}
                        {getEmployeeName(item.assignedToEmployeeId) !== '—' && !vis?.employeeIds?.slice(0, 1).includes(item.assignedToEmployeeId ?? '') ? ` • ${getEmployeeName(item.assignedToEmployeeId)}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.condition === 'repair' && <Wrench className="w-4 h-4 text-amber-500" />}
                    {statusBadge(item.condition)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Мои / доступные ВМ */}
      <div className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-sm border border-gray-100 dark:border-gray-700 mb-6">
        <h3 className="text-lg font-semibold text-gray-700 dark:text-gray-200 mb-4 flex items-center gap-2">
          <Cpu className="w-5 h-5 text-purple-600 dark:text-purple-400" />
          {vis?.all ? 'Виртуальные машины организации' : 'Мои виртуальные машины'}
        </h3>
        {visibleVMs.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 py-2">
            <Server className="w-4 h-4" />
            У вас пока нет виртуальных машин.
          </div>
        ) : (
          <div className="space-y-2">
            {visibleVMs.slice(0, 8).map(vm => (
              <div
                key={vm.id}
                role="button"
                tabIndex={0}
                title="Открыть карточку виртуальной машины"
                onClick={() => setSelectedVM(vm)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedVM(vm); } }}
                className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg cursor-pointer hover:bg-indigo-50 dark:hover:bg-gray-700 hover:ring-1 hover:ring-indigo-200 dark:hover:ring-indigo-800 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Cpu className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                  <div>
                    <p className="font-medium text-gray-700 dark:text-gray-200">{vm.name}</p>
                    <p className="text-xs text-gray-600 dark:text-gray-400">{vm.hostname} • {vm.os}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-1 rounded text-xs font-medium ${vm.status === 'running' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' : vm.status === 'stopped' ? 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300'}`}>
                    {vm.status === 'running' ? 'Запущена' : vm.status === 'stopped' ? 'Остановлена' : 'Обслуживание'}
                  </span>
                  {vm.networkInterfaces.some(ni => ni.isPublic) && <span className="px-2 py-1 rounded text-xs font-medium bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300">Белый IP</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Карточка ВМ — та же модалка, что при клике в категории «Виртуальные машины».
          Обработчики добавления/редактирования не передаются: VMDetailModal сама
          управляет своими вложенными модалками через стор. */}
      {selectedVM && (
        <VMDetailModal
          vm={selectedVM}
          onClose={() => setSelectedVM(null)}
          canEdit={canManageServers()}
          isAdmin={isAdmin()}
          employees={employees}
          services={services.filter((s: any) => s.virtualMachineId === selectedVM.id)}
          getEmployeeName={getEmployeeName}
          getServerName={getServerName}
          getClusterName={getClusterName}
          getVmClusterName={getVmClusterName}
          getUserName={getUserName}
        />
      )}
    </div>
  );
}
