import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { ClipboardList, Fuel, Loader2, LogOut, Plus } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { LoginScreen } from './components/LoginScreen.tsx';
import { ReceiptModal } from './components/ReceiptModal.tsx';
import { RefuelForm } from './components/RefuelForm.tsx';
import {
  fetchAuthStatus,
  fetchPlates,
  fetchRecords,
  restoreSession,
  setAuthToken,
} from './lib/api.ts';
import {
  deletePlateFromFirestore,
  deleteRecordFromFirestore,
  subscribeToCloudWorkspace,
  upsertPlateToFirestore,
  upsertRecordToFirestore,
} from './lib/cloudSync.ts';
import { auth } from './lib/firebase.ts';
import { subscribeLocalSync } from './lib/localBackend.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  FuelRecord,
  RecordsSummary,
} from './types.ts';

type ActiveTab = 'registrar' | 'historico';

const ACTIVE_TAB_KEY = 'postocontrole_active_tab_v1';

const EMPTY_SUMMARY: RecordsSummary = {
  totalRecords: 0,
  totalLiters: 0,
  conferidosCount: 0,
  divergentesCount: 0,
  revisaoCount: 0,
  lastKmByPlate: {},
};

function computeSummaryFromRecords(records: FuelRecord[]): RecordsSummary {
  const lastKmByPlate: Record<string, number> = {};
  let totalLiters = 0;
  let conferidosCount = 0;
  let divergentesCount = 0;
  let revisaoCount = 0;

  const ordered = [...records].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );

  for (const r of ordered) {
    totalLiters += r.litersTyped;
    if (r.overallStatus === 'conferido') conferidosCount += 1;
    else if (r.overallStatus === 'divergente') divergentesCount += 1;
    else revisaoCount += 1;
    lastKmByPlate[r.plate] = r.kmTyped;
  }

  return {
    totalRecords: records.length,
    totalLiters: Number(totalLiters.toFixed(2)),
    conferidosCount,
    divergentesCount,
    revisaoCount,
    lastKmByPlate,
  };
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('registrar');

  const [plates, setPlates] = useState<string[]>([]);
  const [records, setRecords] = useState<FuelRecord[]>([]);
  const [summary, setSummary] = useState<RecordsSummary>(EMPTY_SUMMARY);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState('');
  const [cloudError, setCloudError] = useState('');

  const [fbAuthReady, setFbAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const fbUserRef = useRef<User | null>(null);
  const prevCloudRecordIdsRef = useRef<Set<string>>(new Set());
  const prevCloudPlatesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      fbUserRef.current = currentUser;
      setFbUser(currentUser);
      setFbAuthReady(true);
      if (!currentUser) {
        prevCloudRecordIdsRef.current.clear();
        prevCloudPlatesRef.current.clear();
      }
    });
    return unsubscribe;
  }, []);

  // Receipt modal state
  const [receiptState, setReceiptState] = useState<{
    record: FuelRecord;
    kmPhoto?: string | null;
    litersPhoto?: string | null;
    platePhoto?: string | null;
    fromNewSave: boolean;
  } | null>(null);

  const loadAuthStatus = useCallback(async () => {
    const status = await fetchAuthStatus();
    setAuthStatus(status);
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingData(true);
    setDataError('');
    try {
      const [platesRes, recordsRes] = await Promise.all([
        fetchPlates(),
        fetchRecords(),
      ]);
      setPlates(platesRes.plates);
      setRecords(recordsRes.records);
      setSummary(recordsRes.summary);
    } catch (err) {
      setDataError(
        err instanceof Error
          ? err.message
          : 'Erro ao carregar dados da frota.'
      );
    } finally {
      setLoadingData(false);
    }
  }, []);

  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    void loadAuthStatus();

    const restored = restoreSession();
    if (restored) {
      setUser(restored.user);
      let nextTab: ActiveTab =
        restored.user.role === 'admin' ? 'historico' : 'registrar';
      try {
        const savedTab = localStorage.getItem(ACTIVE_TAB_KEY);
        if (savedTab === 'registrar' || savedTab === 'historico') {
          nextTab = savedTab;
        }
      } catch {
        // ignore storage errors
      }
      setActiveTab(nextTab);
      void loadWorkspaceData();
    }
  }, [loadAuthStatus, loadWorkspaceData]);

  useEffect(() => {
    if (!user) return;
    try {
      localStorage.setItem(ACTIVE_TAB_KEY, activeTab);
    } catch {
      // ignore storage errors
    }
  }, [user, activeTab]);

  const handleAuthenticated = useCallback(
    (token: string, loggedUser: AuthUser) => {
      setAuthToken(token);
      setUser(loggedUser);
      const nextTab: ActiveTab =
        loggedUser.role === 'admin' ? 'historico' : 'registrar';
      setActiveTab(nextTab);
      try {
        localStorage.setItem(ACTIVE_TAB_KEY, nextTab);
      } catch {
        // ignore storage errors
      }
      void loadWorkspaceData();
    },
    [loadWorkspaceData]
  );

  const handleLogout = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setReceiptState(null);
    setRecords([]);
    setSummary(EMPTY_SUMMARY);
    try {
      localStorage.removeItem(ACTIVE_TAB_KEY);
    } catch {
      // ignore storage errors
    }
    void loadAuthStatus();
  }, [loadAuthStatus]);

  // Same-device cross-tab live sync (BroadcastChannel / storage)
  useEffect(() => {
    if (!user) return;
    return subscribeLocalSync(() => {
      void loadWorkspaceData();
    });
  }, [user, loadWorkspaceData]);

  // Cross-device real-time sync directly via Firebase Firestore (no custom server required)
  const fbUid = fbUser?.uid ?? null;
  useEffect(() => {
    if (!user || !fbAuthReady || !fbUid || !fbUser) return;

    const unsubscribe = subscribeToCloudWorkspace(
      fbUser,
      (snapshot) => {
        if (!snapshot.isAdminVerified) return;

        if (snapshot.hasPlatesSnapshot && snapshot.plates.length > 0) {
          const cloudSet = new Set(snapshot.plates);
          const prevCloudSet = prevCloudPlatesRef.current;
          setPlates((prev) => {
            const merged = new Set(prev.filter((p) => !prevCloudSet.has(p) || cloudSet.has(p)));
            for (const p of snapshot.plates) merged.add(p);
            return Array.from(merged).sort();
          });
          prevCloudPlatesRef.current = cloudSet;
        }

        if (snapshot.hasRecordsSnapshot) {
          const cloudById = new Map(snapshot.records.map((r) => [r.id, r]));
          const prevCloudIds = prevCloudRecordIdsRef.current;

          setRecords((prev) => {
            const map = new Map<string, FuelRecord>();
            for (const localRec of prev) {
              // Drop records deleted on another device in Firestore
              if (prevCloudIds.has(localRec.id) && !cloudById.has(localRec.id)) {
                continue;
              }
              map.set(localRec.id, localRec);
            }
            for (const cloudRec of snapshot.records) {
              const existing = map.get(cloudRec.id);
              if (existing) {
                map.set(cloudRec.id, {
                  ...cloudRec,
                  kmRawText: existing.kmRawText || cloudRec.kmRawText,
                  kmConfidence: existing.kmConfidence ?? cloudRec.kmConfidence,
                  kmNotes: existing.kmNotes || cloudRec.kmNotes,
                  litersRawText: existing.litersRawText || cloudRec.litersRawText,
                  litersConfidence: existing.litersConfidence ?? cloudRec.litersConfidence,
                  litersNotes: existing.litersNotes || cloudRec.litersNotes,
                  hasKmPhoto: existing.hasKmPhoto || cloudRec.hasKmPhoto,
                  hasLitersPhoto: existing.hasLitersPhoto || cloudRec.hasLitersPhoto,
                  hasPlatePhoto: existing.hasPlatePhoto || cloudRec.hasPlatePhoto,
                });
              } else {
                map.set(cloudRec.id, cloudRec);
              }
            }
            const mergedAll = Array.from(map.values()).sort(
              (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            );
            setSummary(computeSummaryFromRecords(mergedAll));
            return user.role === 'admin' ? mergedAll : mergedAll.slice(0, 25);
          });

          prevCloudRecordIdsRef.current = new Set(cloudById.keys());
        }
      },
      () => {
        setCloudError('Não foi possível manter a sincronização ao vivo com o Firebase agora.');
      }
    );

    return unsubscribe;
  }, [user, fbAuthReady, fbUid, fbUser]);

  function handleRecordSaved(
    record: FuelRecord,
    newSummary: RecordsSummary,
    kmPhotoDataUrl: string,
    litersPhotoDataUrl: string,
    platePhotoDataUrl: string
  ) {
    setRecords((prev) => {
      if (prev.some((r) => r.id === record.id)) return prev;
      const next = [record, ...prev];
      return user?.role === 'admin' ? next : next.slice(0, 25);
    });
    setSummary(newSummary);
    setReceiptState({
      record,
      kmPhoto: kmPhotoDataUrl,
      litersPhoto: litersPhotoDataUrl,
      platePhoto: platePhotoDataUrl,
      fromNewSave: true,
    });
    const currentFbUser = fbUserRef.current;
    if (currentFbUser) {
      setCloudError('');
      void upsertRecordToFirestore(currentFbUser, record).catch(() => {
        setCloudError(
          'Registro salvo neste aparelho, mas não foi possível sincronizar agora com o Firebase.'
        );
      });
    }
  }

  function handleRecordsChanged(deletedId: string, newSummary: RecordsSummary) {
    setRecords((prev) => prev.filter((r) => r.id !== deletedId));
    setSummary(newSummary);
    const currentFbUser = fbUserRef.current;
    if (currentFbUser) {
      setCloudError('');
      void deleteRecordFromFirestore(currentFbUser, deletedId).catch(() => {
        setCloudError(
          'Registro removido neste aparelho, mas não foi possível remover agora no Firebase.'
        );
      });
    }
  }

  function handlePlatesChanged(newPlates: string[]) {
    const prevSet = new Set(plates);
    const nextSet = new Set(newPlates);
    const added = newPlates.filter((p) => !prevSet.has(p));
    const removed = plates.filter((p) => !nextSet.has(p));
    setPlates(newPlates);

    const currentFbUser = fbUserRef.current;
    if (currentFbUser && (added.length > 0 || removed.length > 0)) {
      setCloudError('');
      void Promise.all([
        ...added.map((p) => upsertPlateToFirestore(currentFbUser, p)),
        ...removed.map((p) => deletePlateFromFirestore(currentFbUser, p)),
      ]).catch(() => {
        setCloudError(
          'Alteração de placas salva neste aparelho, mas não foi possível sincronizar agora com o Firebase.'
        );
      });
    }
  }

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 text-center">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-6 w-6 animate-spin text-slate-600" />
          <span className="text-sm text-slate-600">Carregando sistema...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginScreen
        authStatus={authStatus}
        onAuthenticated={handleAuthenticated}
        onRefreshStatus={loadAuthStatus}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col pb-20 md:pb-0">
      {/* Top Bar: Clean 3-zone contract */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => setActiveTab('registrar')}
          className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          PostoControle
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('registrar')}
            className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'registrar'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            Novo abastecimento
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('historico')}
            className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'historico'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            {user.role === 'admin' ? 'Painel Adm' : 'Registros recentes'}
          </button>
        </nav>

        <button
          type="button"
          onClick={handleLogout}
          className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sair
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <div className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              {activeTab === 'registrar'
                ? 'Registrar abastecimento'
                : user.role === 'admin'
                  ? 'Histórico e conferência da frota'
                  : 'Abastecimentos recentes'}
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-slate-500">
              {user.name} · {user.role === 'admin' ? 'Administrador' : 'Manobrista'} ·{' '}
              {plates.length} placas ativas
            </p>
          </div>
        </div>

        {dataError && (
          <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center justify-between gap-3">
            <span>{dataError}</span>
            <button
              type="button"
              onClick={loadWorkspaceData}
              className="text-xs font-semibold underline shrink-0 cursor-pointer"
            >
              Recarregar
            </button>
          </div>
        )}

        {cloudError && (
          <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-center justify-between gap-3">
            <span>{cloudError}</span>
            <button
              type="button"
              onClick={() => setCloudError('')}
              className="text-xs font-semibold underline shrink-0 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        )}

        {activeTab === 'registrar' ? (
          <RefuelForm
            plates={plates}
            lastKmByPlate={summary.lastKmByPlate}
            onRecordSaved={handleRecordSaved}
          />
        ) : (
          <AdminDashboard
            user={user}
            authStatus={authStatus}
            records={records}
            summary={summary}
            plates={plates}
            loading={loadingData}
            onOpenReceipt={(record) =>
              setReceiptState({ record, fromNewSave: false })
            }
            onRecordsChanged={handleRecordsChanged}
            onPlatesChanged={handlePlatesChanged}
            onStartNewRefuel={() => setActiveTab('registrar')}
          />
        )}
      </main>

      {/* Mobile Bottom Nav (compact height ~60px < 15% cap) */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-16 bg-white border-t border-slate-200 grid grid-cols-2"
        aria-label="Navegação principal"
      >
        <button
          type="button"
          onClick={() => setActiveTab('registrar')}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium cursor-pointer ${
            activeTab === 'registrar' ? 'text-slate-900' : 'text-slate-500'
          }`}
        >
          <div className="relative">
            {activeTab === 'registrar' ? (
              <Plus className="h-5 w-5" strokeWidth={2.5} />
            ) : (
              <Fuel className="h-5 w-5" />
            )}
          </div>
          <span>Abastecer</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('historico')}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium cursor-pointer ${
            activeTab === 'historico' ? 'text-slate-900' : 'text-slate-500'
          }`}
        >
          <ClipboardList className="h-5 w-5" />
          <span>{user.role === 'admin' ? 'Painel Adm' : 'Registros'}</span>
        </button>
      </nav>

      {/* Receipt / WhatsApp Print Modal */}
      {receiptState && (
        <ReceiptModal
          record={receiptState.record}
          initialKmPhoto={receiptState.kmPhoto}
          initialLitersPhoto={receiptState.litersPhoto}
          initialPlatePhoto={receiptState.platePhoto}
          onClose={() => setReceiptState(null)}
          onNewRefuel={
            receiptState.fromNewSave
              ? () => {
                  setReceiptState(null);
                  setActiveTab('registrar');
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
