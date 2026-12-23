import { useMemo, useState } from 'react';
import { useDataStore } from '../store/dataStore';
import { useAuthStore } from '../store/authStore';
import { Building2, Users, Monitor, Server, Cpu, AlertTriangle, Search, ArrowUpDown, Check, X } from 'lucide-react';

/**
 * Административная статистика по организациям.
 * Перенесена со страницы «Обзор» (UI/UX): общая сводка не должна занимать
 * экран обычного пользователя — здесь она доступна администраторам в виде
 * сортируемой таблицы с разрезом по каждой организации.
 */

interface OrgRow {
  id: string;
  name: string;
  shortName: string;
  isCurrent: boolean;
  employees: number;
  activeEmployees: number;
  equipment: number;
  assignedEquipment: number;
  needsRepair: number;
  servers: number;
  vms: number;
  runningVMs: number;
}

type SortKey = keyof Omit<OrgRow, 'isCurrent'>;

const COLUMNS: { key: SortKey; label: string; icon?: typeof Building2 }[] = [
  { key: 'name', label: 'Организация' },
  { key: 'employees', label: 'Сотрудники', icon: Users },
  { key: 'activeEmployees', label: 'Работающие' },
  { key: 'equipment', label: 'Оборудование', icon: Monitor },
  { key: 'assignedEquipment', label: 'Закреплено' },
  { key: 'needsRepair', label: 'В ремонте', icon: AlertTriangle },
  { key: 'servers', label: 'Серверы', icon: Server },
  { key: 'vms', label: 'ВМ', icon: Cpu },
  { key: 'runningVMs', label: 'ВМ запущено' },
];

export function AdminStatsPage() {
  const { organizations, employees, equipment, virtualMachines, getCurrentUserOrganization } = useDataStore();
  const { currentUser } = useAuthStore();

  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  // '' = все организации; 'current' = только активная; иначе — конкретный id
  const [orgFilter, setOrgFilter] = useState<string>('');

  const currentOrg = getCurrentUserOrganization();
  const currentOrgId = currentUser?.organizationId ?? currentOrg?.id ?? null;

  const rows = useMemo<OrgRow[]>(() => {
    return organizations.map((org) => {
      const emps = employees.filter((e) => e.organizationId === org.id);
      const eq = equipment.filter((item) => item.organizationId === org.id);
      const vms = virtualMachines.filter((vm) => vm.organizationId === org.id);
      return {
        id: org.id,
        name: org.name,
        shortName: org.shortName || org.name,
        isCurrent: org.id === currentOrgId,
        employees: emps.length,
        activeEmployees: emps.filter((e) => e.isEmployed).length,
        equipment: eq.length,
        assignedEquipment: eq.filter((item) => item.assignedToEmployeeId).length,
        needsRepair: eq.filter((item) => item.condition === 'repair').length,
        servers: eq.filter((item) => item.category === 'server').length,
        vms: vms.length,
        runningVMs: vms.filter((vm) => vm.status === 'running').length,
      };
    });
  }, [organizations, employees, equipment, virtualMachines, currentOrgId]);

  const totals = useMemo(() => ({
    employees: rows.reduce((s, r) => s + r.employees, 0),
    activeEmployees: rows.reduce((s, r) => s + r.activeEmployees, 0),
    equipment: rows.reduce((s, r) => s + r.equipment, 0),
    assignedEquipment: rows.reduce((s, r) => s + r.assignedEquipment, 0),
    needsRepair: rows.reduce((s, r) => s + r.needsRepair, 0),
    servers: rows.reduce((s, r) => s + r.servers, 0),
    vms: rows.reduce((s, r) => s + r.vms, 0),
    runningVMs: rows.reduce((s, r) => s + r.runningVMs, 0),
  }), [rows]);

  const visibleRows = useMemo(() => {
    let out = rows;
    if (orgFilter === 'current') out = out.filter((r) => r.isCurrent);
    else if (orgFilter) out = out.filter((r) => r.id === orgFilter);
    const q = query.trim().toLowerCase();
    if (q) out = out.filter((r) => r.name.toLowerCase().includes(q) || r.shortName.toLowerCase().includes(q));
    return [...out].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const cmp = typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : String(av).localeCompare(String(bv), 'ru');
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [rows, orgFilter, query, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const numCell = (v: number, warn = false) => (
    <td className={`px-3 py-2.5 text-right tabular-nums ${warn && v > 0 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-gray-700 dark:text-gray-200'}`}>{v}</td>
  );

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-3xl font-bold text-gray-700 dark:text-gray-200 flex items-center gap-2">
          <Building2 className="w-7 h-7 text-indigo-500" />
          Статистика по организациям
        </h1>
        <p className="text-gray-600 dark:text-gray-400 mt-1">
          Сводка доступна администраторам. Клик по заголовку столбца — сортировка.
        </p>
      </div>

      {/* Панель фильтров */}
      <div className="flex flex-wrap items-center gap-3 mb-4 bg-white dark:bg-gray-800 rounded-xl p-4 shadow-sm border border-gray-100 dark:border-gray-700">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по названию организации…"
            className="w-full pl-9 pr-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-indigo-500 outline-none"
          />
        </div>
        <select
          value={orgFilter}
          onChange={(e) => setOrgFilter(e.target.value)}
          className="px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-indigo-500 outline-none"
        >
          <option value="">Все организации</option>
          <option value="current">Текущая организация</option>
          {organizations.map((o) => <option key={o.id} value={o.id}>{o.shortName || o.name}</option>)}
        </select>
        <span className="text-sm text-gray-500 dark:text-gray-400 ml-auto">
          Организаций: <b className="text-gray-700 dark:text-gray-200">{visibleRows.length}</b> из {rows.length}
        </span>
      </div>

      {/* Таблица */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 dark:border-gray-700 text-left text-gray-500 dark:text-gray-400">
              {COLUMNS.map((col) => (
                <th
                  key={col.key}
                  onClick={() => toggleSort(col.key)}
                  className={`px-3 py-3 font-medium cursor-pointer select-none hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors ${col.key === 'name' ? '' : 'text-right'}`}
                  title={`Сортировать: ${col.label}`}
                >
                  <span className={`inline-flex items-center gap-1 ${col.key === 'name' ? '' : 'flex-row-reverse'}`}>
                    {col.label}
                    <ArrowUpDown className={`w-3.5 h-3.5 ${sortKey === col.key ? 'text-indigo-500' : 'opacity-40'}`} />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((r) => (
              <tr key={r.id} className="border-b border-gray-50 dark:border-gray-700/50 hover:bg-indigo-50/40 dark:hover:bg-gray-700/40 transition-colors">
                <td className="px-3 py-2.5">
                  <div className="font-medium text-gray-800 dark:text-gray-200">{r.shortName}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 max-w-xs truncate" title={r.name}>{r.name}</div>
                  {r.isCurrent && (
                    <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                      текущая
                    </span>
                  )}
                </td>
                {numCell(r.employees)}
                {numCell(r.activeEmployees)}
                {numCell(r.equipment)}
                {numCell(r.assignedEquipment)}
                {numCell(r.needsRepair, true)}
                {numCell(r.servers)}
                {numCell(r.vms)}
                {numCell(r.runningVMs)}
              </tr>
            ))}
            {visibleRows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="px-3 py-10 text-center text-gray-500 dark:text-gray-400">
                  Нет организаций по заданным условиям
                </td>
              </tr>
            )}
          </tbody>
          {visibleRows.length > 0 && (
            <tfoot>
              <tr className="bg-gray-50 dark:bg-gray-700/50 font-semibold text-gray-700 dark:text-gray-200">
                <td className="px-3 py-3">Итого{orgFilter || query ? ' (по фильтру)' : ''}</td>
                {numCell(totals.employees)}
                {numCell(totals.activeEmployees)}
                {numCell(totals.equipment)}
                {numCell(totals.assignedEquipment)}
                {numCell(totals.needsRepair, true)}
                {numCell(totals.servers)}
                {numCell(totals.vms)}
                {numCell(totals.runningVMs)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Подсказка про видимость данных остальными ролями */}
      <div className="mt-4 flex items-start gap-2 text-xs text-gray-500 dark:text-gray-400">
        {currentUser?.role === 'admin' ? <Check className="w-4 h-4 text-green-500 shrink-0" /> : <X className="w-4 h-4 text-gray-400 shrink-0" />}
        <span>
          Обычные сотрудники и другие роли видят на странице «Обзор» только свои данные (закреплённая техника, свои ВМ).
          Полная агрегированная статистика — здесь, в административном разделе.
        </span>
      </div>
    </div>
  );
}
