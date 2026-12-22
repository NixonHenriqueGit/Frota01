import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  HelpCircle,
  KeyRound,
  Plus,
  Printer,
  Search,
  Trash2,
} from 'lucide-react';
import { formatDuration, formatKm, formatLiters } from '../../shared/comparison.ts';
import { formatPlateDisplay, normalizePlate } from '../../shared/plates.ts';
import {
  addPlate,
  changeRolePassword,
  deletePlate,
  deleteRecord,
} from '../lib/api.ts';
import { formatRecordDateTime } from '../lib/receiptCanvas.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  FuelRecord,
  OverallStatus,
  RecordsSummary,
} from '../types.ts';
import { CloudDatabasePanel } from './CloudDatabasePanel.tsx';
import { PlateBadge } from './PlateBadge.tsx';

interface AdminDashboardProps {
  user: AuthUser;
  authStatus: AuthStatusResponse;
  records: FuelRecord[];
  summary: RecordsSummary;
  plates: string[];
  loading: boolean;
  onOpenReceipt: (record: FuelRecord) => void;
  onRecordsChanged: (deletedId: string, newSummary: RecordsSummary) => void;
  onPlatesChanged: (newPlates: string[]) => void;
  onStartNewRefuel: () => void;
}

type AdminSection = 'historico' | 'placas' | 'banco' | 'senhas';

function OverallText({ status }: { status: OverallStatus }) {
  if (status === 'conferido') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5" />
        Conferido
      </span>
    );
  }
  if (status === 'divergente') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 whitespace-nowrap">
        <AlertTriangle className="h-3.5 w-3.5" />
        Divergente
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 whitespace-nowrap">
      <HelpCircle className="h-3.5 w-3.5" />
      Revisão
    </span>
  );
}

export function AdminDashboard({
  user,
  authStatus,
  records,
  summary,
  plates,
  loading,
  onOpenReceipt,
  onRecordsChanged,
  onPlatesChanged,
  onStartNewRefuel,
}: AdminDashboardProps) {
  const isAdmin = user.role === 'admin';
  const [section, setSection] = useState<AdminSection>('historico');

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OverallStatus>('all');
  const [plateFilter, setPlateFilter] = useState('all');

  // Delete confirmation (inline, no window.confirm)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');

  // Plates management
  const [newPlateInput, setNewPlateInput] = useState('');
  const [plateMessage, setPlateMessage] = useState('');
  const [plateError, setPlateError] = useState('');

  // Password management
  const [newAdminPwd, setNewAdminPwd] = useState('');
  const [newManobristaPwd, setNewManobristaPwd] = useState('');
  const [pwdMessage, setPwdMessage] = useState('');
  const [pwdError, setPwdError] = useState('');

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (statusFilter !== 'all' && r.overallStatus !== statusFilter) return false;
      if (plateFilter !== 'all' && r.plate !== plateFilter) return false;
      if (q) {
        const hay = `${r.code} ${r.plate} ${r.driverName} ${r.operatorName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, search, statusFilter, plateFilter]);

  async function handleDeleteRecord(id: string) {
    setActionError('');
    try {
      const res = await deleteRecord(id);
      setConfirmDeleteId(null);
      onRecordsChanged(id, res.summary);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao excluir registro.');
    }
  }

  function handleExportCsv() {
    const headers = [
      'Código',
      'Data/Hora',
      'Hora Início',
      'Hora Final',
      'Duração',
      'Placa',
      'Motorista',
      'Registrado Por',
      'Perfil',
      'KM Digitado',
      'KM Foto',
      'Dif KM',
      'Status KM',
      'Litragem Digitada',
      'Litragem Foto',
      'Dif Litros',
      'Status Litros',
      'Status Geral',
      'Observação',
    ];
    const escape = (v: string | number | null | undefined) => {
      const s = v === null || v === undefined ? '' : String(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = filteredRecords.map((r) =>
      [
        r.code,
        formatRecordDateTime(r.createdAt),
        r.startTime ?? '',
        r.endTime ?? '',
        formatDuration(r.startTime, r.endTime),
        formatPlateDisplay(r.plate),
        r.driverName,
        r.operatorName,
        r.operatorRole === 'admin' ? 'Adm' : 'Manobrista',
        r.kmTyped,
        r.kmDetected ?? '',
        r.kmDiff ?? '',
        r.kmStatus,
        r.litersTyped.toFixed(2).replace('.', ','),
        r.litersDetected !== null ? r.litersDetected.toFixed(2).replace('.', ',') : '',
        r.litersDiff !== null ? r.litersDiff.toFixed(2).replace('.', ',') : '',
        r.litersStatus,
        r.overallStatus,
        r.observation,
      ]
        .map(escape)
        .join(';')
    );

    const csv = `\uFEFF${[headers.map(escape).join(';'), ...rows].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `abastecimentos-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleAddPlate(e: FormEvent) {
    e.preventDefault();
    setPlateError('');
    setPlateMessage('');
    const normalized = normalizePlate(newPlateInput);
    if (!normalized) return;
    try {
      const res = await addPlate(normalized);
      onPlatesChanged(res.plates);
      setNewPlateInput('');
      setPlateMessage(`Placa ${formatPlateDisplay(res.plate)} adicionada à frota.`);
    } catch (err) {
      setPlateError(err instanceof Error ? err.message : 'Erro ao adicionar placa.');
    }
  }

  async function handleRemovePlate(plateToRemove: string) {
    setPlateError('');
    setPlateMessage('');
    try {
      const res = await deletePlate(plateToRemove);
      onPlatesChanged(res.plates);
      setPlateMessage(`Placa ${formatPlateDisplay(plateToRemove)} removida.`);
    } catch (err) {
      setPlateError(err instanceof Error ? err.message : 'Erro ao remover placa.');
    }
  }

  async function handleUpdateAdminPassword() {
    setPwdError('');
    setPwdMessage('');
    const value = newAdminPwd.trim();
    if (value.length < 4) {
      setPwdError('A senha deve ter pelo menos 4 caracteres.');
      return;
    }
    try {
      await changeRolePassword({ targetRole: 'admin', newPassword: value });
      setNewAdminPwd('');
      setPwdMessage('Senha de Administrador atualizada.');
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    }
  }

  async function handleUpdateManobristaPassword() {
    setPwdError('');
    setPwdMessage('');
    const value = newManobristaPwd.trim();
    if (value.length < 4) {
      setPwdError('A senha deve ter pelo menos 4 caracteres.');
      return;
    }
    try {
      await changeRolePassword({ targetRole: 'manobrista', newPassword: value });
      setNewManobristaPwd('');
      setPwdMessage('Senha dos manobristas (Diógenes e Djean) atualizada.');
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    }
  }

  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs font-medium text-slate-500">Registros</span>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {summary.totalRecords}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs font-medium text-slate-500">Volume total</span>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatLiters(summary.totalLiters)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs font-medium text-slate-500">Conferidos</span>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {summary.conferidosCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs font-medium text-slate-500">Divergentes</span>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-700 tabular-nums">
            {summary.divergentesCount}
          </div>
        </div>
      </div>

      {/* Admin sub-tabs */}
      {isAdmin && (
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setSection('historico')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              section === 'historico'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Histórico
          </button>
          <button
            type="button"
            onClick={() => setSection('placas')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              section === 'placas'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Placas ({plates.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('banco')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              section === 'banco'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Banco de dados
          </button>
          <button
            type="button"
            onClick={() => setSection('senhas')}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              section === 'senhas'
                ? 'bg-white text-slate-900'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Senhas
          </button>
        </div>
      )}

      {/* HISTORY SECTION */}
      {section === 'historico' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
              <div className="relative flex-1 max-w-xs">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar placa, motorista ou código..."
                  className="w-full h-10 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <select
                value={plateFilter}
                onChange={(e) => setPlateFilter(e.target.value)}
                aria-label="Filtrar por placa"
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="all">Todas as placas</option>
                {plates.map((p) => (
                  <option key={p} value={p}>
                    {formatPlateDisplay(p)}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {(
                  [
                    ['all', 'Todos'],
                    ['conferido', 'Conferidos'],
                    ['divergente', 'Divergentes'],
                    ['revisao', 'Revisão'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStatusFilter(val)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      statusFilter === val
                        ? 'bg-white text-slate-900'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {isAdmin && records.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="h-10 px-3.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-4 w-4" />
                Exportar CSV
              </button>
            )}
          </div>

          {actionError && (
            <div className="mx-4 mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {actionError}
            </div>
          )}

          {loading ? (
            <div className="p-8 space-y-3">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-800">
                {records.length === 0
                  ? 'Nenhum abastecimento registrado ainda.'
                  : 'Nenhum registro corresponde aos filtros selecionados.'}
              </p>
              <p className="text-xs text-slate-500">
                {records.length === 0
                  ? 'Registre o primeiro abastecimento com fotos do KM e da bomba para acompanhar aqui.'
                  : 'Tente limpar a busca ou trocar o filtro de status.'}
              </p>
              {records.length === 0 && (
                <button
                  type="button"
                  onClick={onStartNewRefuel}
                  className="mt-2 h-10 px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  Novo abastecimento
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                      <th className="py-3 pl-5 pr-3 text-left">Código / Data</th>
                      <th className="py-3 px-3 text-left">Placa</th>
                      <th className="py-3 px-3 text-left">Motorista</th>
                      <th className="py-3 px-3 text-left">Início / Fim</th>
                      <th className="py-3 px-3 text-right">KM (Dig. / Foto)</th>
                      <th className="py-3 px-3 text-right">Litros (Dig. / Foto)</th>
                      <th className="py-3 px-3 text-left">Situação</th>
                      <th className="py-3 pl-3 pr-5 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecords.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {r.code}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {formatRecordDateTime(r.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <PlateBadge plate={r.plate} size="sm" />
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-sm font-medium text-slate-900 truncate max-w-[160px]">
                            {r.driverName}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Por {r.operatorName}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono text-xs tabular-nums whitespace-nowrap">
                          <div className="text-slate-900">
                            <span className="font-sans text-[11px] text-slate-500">Início: </span>
                            <span className="font-semibold">{r.startTime ?? '—'}</span>
                          </div>
                          <div className="text-slate-900">
                            <span className="font-sans text-[11px] text-slate-500">Fim: </span>
                            <span className="font-semibold">{r.endTime ?? '—'}</span>
                            {formatDuration(r.startTime, r.endTime) ? (
                              <span className="ml-1 text-[11px] font-sans text-slate-500">
                                ({formatDuration(r.startTime, r.endTime)})
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {formatKm(r.kmTyped)}
                          </div>
                          <div
                            className={
                              r.kmStatus === 'mismatch'
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            Foto: {formatKm(r.kmDetected)}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {formatLiters(r.litersTyped)}
                          </div>
                          <div
                            className={
                              r.litersStatus === 'mismatch'
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            Foto: {formatLiters(r.litersDetected)}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <OverallText status={r.overallStatus} />
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenReceipt(r)}
                              className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
                              title="Ver print e enviar no WhatsApp"
                            >
                              <Printer className="h-3.5 w-3.5" />
                              Print
                            </button>
                            {isAdmin &&
                              (confirmDeleteId === r.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteRecord(r.id)}
                                    className="h-9 px-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                                  >
                                    Confirmar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="h-9 px-2 rounded-lg border border-slate-300 text-slate-600 text-xs hover:bg-slate-50 cursor-pointer"
                                  >
                                    Não
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(r.id)}
                                  className="h-9 w-9 rounded-lg border border-slate-200 text-slate-500 hover:text-red-700 hover:border-red-200 hover:bg-red-50 flex items-center justify-center cursor-pointer"
                                  title="Excluir registro"
                                  aria-label={`Excluir ${r.code}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card List */}
              <div className="md:hidden divide-y divide-slate-200">
                {filteredRecords.map((r) => (
                  <div key={r.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <PlateBadge plate={r.plate} size="sm" />
                        <div>
                          <div className="text-sm font-semibold text-slate-900">
                            {r.driverName}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {r.code} · {formatRecordDateTime(r.createdAt)}
                          </div>
                          <div className="font-mono text-[11px] text-slate-700 tabular-nums">
                            Início: <span className="font-semibold">{r.startTime ?? '—'}</span> · Fim:{' '}
                            <span className="font-semibold">{r.endTime ?? '—'}</span>
                            {formatDuration(r.startTime, r.endTime)
                              ? ` (${formatDuration(r.startTime, r.endTime)})`
                              : ''}
                          </div>
                        </div>
                      </div>
                      <OverallText status={r.overallStatus} />
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 rounded-lg p-3">
                      <div>
                        <span className="text-slate-500 block">KM (Dig. / Foto)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatKm(r.kmTyped)}
                        </span>
                        <span
                          className={`block font-mono tabular-nums ${
                            r.kmStatus === 'mismatch' ? 'text-amber-700 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          Foto: {formatKm(r.kmDetected)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Litros (Dig. / Foto)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatLiters(r.litersTyped)}
                        </span>
                        <span
                          className={`block font-mono tabular-nums ${
                            r.litersStatus === 'mismatch'
                              ? 'text-amber-700 font-semibold'
                              : 'text-slate-500'
                          }`}
                        >
                          Foto: {formatLiters(r.litersDetected)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-slate-500">
                        Registrado por {r.operatorName}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenReceipt(r)}
                          className="min-h-[40px] px-3 rounded-lg bg-slate-900 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          Print / WhatsApp
                        </button>
                        {isAdmin &&
                          (confirmDeleteId === r.id ? (
                            <button
                              type="button"
                              onClick={() => handleDeleteRecord(r.id)}
                              className="min-h-[40px] px-3 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer"
                            >
                              Excluir
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(r.id)}
                              className="min-h-[40px] w-10 rounded-lg border border-slate-300 text-slate-600 flex items-center justify-center cursor-pointer"
                              aria-label={`Excluir ${r.code}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {/* PLATES MANAGEMENT (Admin only) */}
      {isAdmin && section === 'placas' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Placas cadastradas da frota
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Gerencie os veículos que aparecem na tela de abastecimento dos manobristas.
            </p>
          </div>

          <form onSubmit={handleAddPlate} className="flex flex-col sm:flex-row gap-2.5 max-w-md">
            <input
              type="text"
              value={newPlateInput}
              onChange={(e) => setNewPlateInput(e.target.value.toUpperCase())}
              placeholder="Ex.: ABC1D23"
              maxLength={8}
              className="flex-1 h-11 rounded-lg border border-slate-300 px-3.5 font-mono text-sm font-semibold uppercase text-slate-900 placeholder:normal-case placeholder:font-sans placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            <button
              type="submit"
              className="h-11 px-4 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Adicionar placa
            </button>
          </form>

          {plateError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {plateError}
            </p>
          )}
          {plateMessage && (
            <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              {plateMessage}
            </p>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {plates.map((p) => {
              const lastKm = summary.lastKmByPlate[p];
              return (
                <div
                  key={p}
                  className="border border-slate-200 rounded-xl p-3 flex flex-col items-center gap-2 bg-slate-50/60"
                >
                  <PlateBadge plate={p} size="sm" />
                  <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                    {lastKm !== undefined ? formatKm(lastKm) : 'Sem registro'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemovePlate(p)}
                    className="text-[11px] text-slate-500 hover:text-red-700 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remover
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* PASSWORD MANAGEMENT (Admin only) */}
      {isAdmin && section === 'senhas' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 max-w-xl">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Senhas de acesso
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Atualize a senha do Adm e a senha compartilhada dos manobristas (Diógenes e Djean).
            </p>
          </div>

          <div className="space-y-5">
            <div className="space-y-2">
              <label
                htmlFor="change-manobrista-pwd"
                className="block text-sm font-medium text-slate-700"
              >
                Nova senha dos Manobristas (Diógenes e Djean)
              </label>
              {authStatus.envControlled.manobrista ? (
                <p className="text-xs text-slate-500">
                  Controlada pela variável de ambiente MANOBRISTA_PASSCODE.
                </p>
              ) : (
                <div className="flex gap-2">
                  <input
                    id="change-manobrista-pwd"
                    type="password"
                    minLength={4}
                    value={newManobristaPwd}
                    onChange={(e) => setNewManobristaPwd(e.target.value)}
                    placeholder="Mínimo 4 caracteres"
                    className="flex-1 h-11 rounded-lg border border-slate-300 px-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleUpdateManobristaPassword}
                    className="h-11 px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Atualizar
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label
                htmlFor="change-admin-pwd"
                className="block text-sm font-medium text-slate-700"
              >
                Nova senha do Administrador (Adm)
              </label>
              {authStatus.envControlled.admin ? (
                <p className="text-xs text-slate-500">
                  Controlada pela variável de ambiente ADMIN_PASSCODE.
                </p>
              ) : (
                <div className="flex gap-2">
                  <input
                    id="change-admin-pwd"
                    type="password"
                    minLength={4}
                    value={newAdminPwd}
                    onChange={(e) => setNewAdminPwd(e.target.value)}
                    placeholder="Mínimo 4 caracteres"
                    className="flex-1 h-11 rounded-lg border border-slate-300 px-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleUpdateAdminPassword}
                    className="h-11 px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Atualizar
                  </button>
                </div>
              )}
            </div>
          </div>

          {pwdError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {pwdError}
            </p>
          )}
          {pwdMessage && (
            <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              {pwdMessage}
            </p>
          )}
        </section>
      )}

      {/* CLOUD DATABASE SECTION */}
      {isAdmin && section === 'banco' && (
        <CloudDatabasePanel plates={plates} records={records} />
      )}
    </div>
  );
}
