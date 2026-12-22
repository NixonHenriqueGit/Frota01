import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  Cloud,
  Database,
  Loader2,
  LogOut,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import { formatKm, formatLiters } from '../../shared/comparison.ts';
import { formatPlateDisplay } from '../../shared/plates.ts';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  fetchCloudOverview,
  subscribeToCloudOverview,
  syncFleetToFirestore,
} from '../lib/cloudSync.ts';
import type { CloudOverview } from '../lib/cloudSync.ts';
import { auth, googleProvider } from '../lib/firebase.ts';
import { formatRecordDateTime } from '../lib/receiptCanvas.ts';
import type { FuelRecord } from '../types.ts';

interface CloudDatabasePanelProps {
  plates: string[];
  records: FuelRecord[];
}

function formatCloudError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  let extracted = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed?.error) extracted = parsed.error;
  } catch {
    // not JSON
  }

  if (extracted.includes('Quota exceeded')) {
    const upgradeUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
    return `Limite diário gratuito do Firebase atingido (renova à meia-noite PT). Detalhes: ${upgradeUrl}`;
  }
  if (extracted.includes('permission') || extracted.includes('PERMISSION_DENIED')) {
    return 'Esta conta Google não possui permissão de Administrador neste banco de dados.';
  }
  if (extracted.includes('popup-closed-by-user')) {
    return 'Login Google cancelado.';
  }
  return extracted;
}

export function CloudDatabasePanel({ plates, records }: CloudDatabasePanelProps) {
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [overview, setOverview] = useState<CloudOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFbUser(user);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const loadOverview = useCallback(async (user: User) => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchCloudOverview(user);
      setOverview(data);
    } catch (err) {
      setError(formatCloudError(err));
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!fbUser) {
      setOverview(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    const unsubscribe = subscribeToCloudOverview(
      fbUser,
      (data) => {
        setOverview(data);
        setLoading(false);
      },
      (err) => {
        setError(formatCloudError(err));
        setLoading(false);
      }
    );

    return unsubscribe;
  }, [authReady, fbUser]);

  async function handleConnectGoogle() {
    setError('');
    setMessage('');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (result.user) {
        await loadOverview(result.user);
      }
    } catch (err) {
      setError(formatCloudError(err));
    }
  }

  async function handleSyncNow() {
    if (!fbUser) return;
    setSyncing(true);
    setError('');
    setMessage('');
    try {
      const res = await syncFleetToFirestore({
        user: fbUser,
        plates,
        records,
      });
      await loadOverview(fbUser);
      const skippedNote =
        res.skippedRecords > 0 ? ` (${res.skippedRecords} ignorados por validação)` : '';
      setMessage(
        `Sincronização concluída: ${res.syncedPlates} placas e ${res.syncedRecords} registros salvos no Firebase${skippedNote}.`
      );
    } catch (err) {
      setError(formatCloudError(err));
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnect() {
    setError('');
    setMessage('');
    try {
      await signOut(auth);
      setOverview(null);
    } catch (err) {
      setError(formatCloudError(err));
    }
  }

  if (!authReady) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-8 flex items-center justify-center gap-2 text-slate-600 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Verificando conexão com o banco de dados...
      </section>
    );
  }

  if (!fbUser) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 max-w-2xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
            <Database className="h-5 w-5 text-slate-700" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Banco de dados na nuvem (Firebase Firestore)
            </h2>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              O acesso de <strong>Manobrista</strong> e <strong>Adm</strong> continua funcionando sem Google. Conecte sua conta Google de Administrador apenas aqui para sincronizar placas e registros no banco de dados Firebase com segurança.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleConnectGoogle}
          className="h-11 px-5 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center gap-2 cursor-pointer"
        >
          <Cloud className="h-4 w-4" />
          Conectar Firebase (Google)
        </button>

        {error && (
          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 leading-relaxed">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Banco de dados Firebase Firestore
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Conectado como {fbUser.email}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || syncing}
              onClick={() => void loadOverview(fbUser)}
              className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Atualizar
            </button>
            <button
              type="button"
              onClick={handleDisconnect}
              className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Desconectar
            </button>
          </div>
        </div>

        {overview && !overview.isAdminVerified && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            Esta conta Google ({fbUser.email}) não está autorizada como administradora do banco de dados. Entre com a conta principal do projeto para sincronizar registros.
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <span className="text-xs text-slate-500">Placas locais</span>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {plates.length}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <span className="text-xs text-slate-500">Placas na nuvem</span>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {loading ? '—' : overview?.platesCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <span className="text-xs text-slate-500">Registros locais</span>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {records.length}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <span className="text-xs text-slate-500">Registros na nuvem</span>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
              {loading ? '—' : overview?.recordsCount ?? 0}
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            Os dados dos abastecimentos e placas sincronizam em tempo real pelo Firebase Firestore; as fotos ficam salvas no aparelho onde foram tiradas para manter o banco leve e rápido.
          </p>
          <button
            type="button"
            disabled={syncing || loading || (overview ? !overview.isAdminVerified : false)}
            onClick={handleSyncNow}
            className="h-11 px-5 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 cursor-pointer shrink-0"
          >
            {syncing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sincronizando...
              </>
            ) : (
              <>
                <UploadCloud className="h-4 w-4" />
                Sincronizar com a nuvem
              </>
            )}
          </button>
        </div>

        {message && (
          <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5">
            {message}
          </p>
        )}
        {error && (
          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 break-words">
            {error}
          </p>
        )}
      </div>

      {overview && overview.recentRecords.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Registros salvos no Firebase ({overview.recentRecords.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Código / Data</th>
                  <th className="py-2.5 px-4 font-medium">Placa</th>
                  <th className="py-2.5 px-4 font-medium">Motorista</th>
                  <th className="py-2.5 px-4 font-medium text-right">KM</th>
                  <th className="py-2.5 px-4 font-medium text-right">Litros</th>
                  <th className="py-2.5 px-4 font-medium">Horário</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {overview.recentRecords.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-900">
                        {item.code}
                      </div>
                      <div className="text-slate-500">
                        {item.recordedAtIso ? formatRecordDateTime(item.recordedAtIso) : '—'}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {formatPlateDisplay(item.plate)}
                    </td>
                    <td className="py-3 px-4 text-slate-700">{item.driverName}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {formatKm(item.kmTyped)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {formatLiters(item.litersTyped)}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {item.startTime || item.endTime
                        ? `${item.startTime ?? '—'} → ${item.endTime ?? '—'}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
