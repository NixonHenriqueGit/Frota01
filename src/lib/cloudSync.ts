import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { normalizePlate } from '../../shared/plates.ts';
import type { FuelRecord } from '../types.ts';
import {
  OperationType,
  db,
  handleFirestoreError,
} from './firebase.ts';

// Constants synchronized verbatim with firebase-blueprint.json & firestore.rules
const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const CODE_REGEX = /^[A-Z0-9_-]+$/;
const PLATE_REGEX = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/;
const TIME_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const MAX_ID_LEN = 128;
const MAX_CODE_LEN = 24;
const MAX_NAME_LEN = 80;
const MAX_ISO_LEN = 40;
const MAX_OBS_LEN = 500;
const BOOTSTRAPPED_ADMIN_EMAIL = 'nixon.a.a100.nh@gmail.com';

export interface CloudFuelRecordSummary {
  id: string;
  code: string;
  plate: string;
  driverName: string;
  kmTyped: number;
  litersTyped: number;
  overallStatus: FuelRecord['overallStatus'];
  recordedAtIso: string;
  startTime?: string;
  endTime?: string;
}

export interface CloudOverview {
  isAdminVerified: boolean;
  platesCount: number;
  recordsCount: number;
  recentRecords: CloudFuelRecordSummary[];
}

function sanitizeId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_ID_LEN);
}

function clampString(raw: string, maxLen: number, fallback = 'Não informado'): string {
  const clean = raw.trim();
  if (!clean) return fallback;
  return clean.slice(0, maxLen);
}

function isVerifiedBootstrappedAdmin(user: User): boolean {
  return (
    user.emailVerified === true &&
    typeof user.email === 'string' &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL
  );
}

export async function ensureAdminProfile(user: User): Promise<boolean> {
  if (!user.emailVerified) return false;
  const adminRef = doc(db, 'admins', user.uid);
  const path = `admins/${user.uid}`;

  try {
    const snap = await getDoc(adminRef);
    if (snap.exists()) {
      return true;
    }

    if (!isVerifiedBootstrappedAdmin(user)) {
      return false;
    }

    await setDoc(adminRef, {
      uid: user.uid,
      displayName: clampString(
        user.displayName || user.email?.split('@')[0] || 'Administrador',
        MAX_NAME_LEN,
        'Administrador'
      ),
      role: 'admin',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCloudOverview(user: User): Promise<CloudOverview> {
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) {
    return {
      isAdminVerified: false,
      platesCount: 0,
      recordsCount: 0,
      recentRecords: [],
    };
  }

  let platesCount = 0;
  let recordsCount = 0;
  const recentRecords: CloudFuelRecordSummary[] = [];

  try {
    const platesQuery = query(collection(db, 'plates'), limit(200));
    const platesCountSnap = await getCountFromServer(platesQuery);
    platesCount = platesCountSnap.data().count;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'plates');
  }

  try {
    const recordsScope = query(
      collection(db, 'records'),
      where('ownerId', '==', user.uid),
      limit(100)
    );
    const recordsCountSnap = await getCountFromServer(recordsScope);
    recordsCount = recordsCountSnap.data().count;

    const recordsSnap = await getDocs(recordsScope);
    recordsSnap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      recentRecords.push({
        id: String(data.id ?? docSnap.id),
        code: String(data.code ?? '—'),
        plate: String(data.plate ?? '—'),
        driverName: String(data.driverName ?? 'Não informado'),
        kmTyped: Number(data.kmTyped ?? 0),
        litersTyped: Number(data.litersTyped ?? 0),
        overallStatus:
          data.overallStatus === 'conferido' ||
          data.overallStatus === 'divergente' ||
          data.overallStatus === 'revisao'
            ? data.overallStatus
            : 'revisao',
        recordedAtIso: String(data.recordedAtIso ?? ''),
        startTime: typeof data.startTime === 'string' ? data.startTime : undefined,
        endTime: typeof data.endTime === 'string' ? data.endTime : undefined,
      });
    });

    recentRecords.sort((a, b) => b.recordedAtIso.localeCompare(a.recordedAtIso));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'records');
  }

  return {
    isAdminVerified: true,
    platesCount,
    recordsCount,
    recentRecords,
  };
}

export function subscribeToCloudOverview(
  user: User,
  onUpdate: (overview: CloudOverview) => void,
  onError: (error: unknown) => void
): () => void {
  let cancelled = false;
  let unsubPlates: (() => void) | null = null;
  let unsubRecords: (() => void) | null = null;
  let platesCount = 0;
  let recordsCount = 0;
  let recentRecords: CloudFuelRecordSummary[] = [];

  const emit = () => {
    if (cancelled) return;
    onUpdate({
      isAdminVerified: true,
      platesCount,
      recordsCount,
      recentRecords,
    });
  };

  void ensureAdminProfile(user)
    .then((isAdminVerified) => {
      if (cancelled) return;
      if (!isAdminVerified) {
        onUpdate({
          isAdminVerified: false,
          platesCount: 0,
          recordsCount: 0,
          recentRecords: [],
        });
        return;
      }

      const platesQuery = query(collection(db, 'plates'), limit(200));
      unsubPlates = onSnapshot(
        platesQuery,
        (snap) => {
          platesCount = snap.size;
          emit();
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, 'plates');
          } catch (wrapped) {
            onError(wrapped);
          }
        }
      );

      const recordsScope = query(
        collection(db, 'records'),
        where('ownerId', '==', user.uid),
        limit(100)
      );
      unsubRecords = onSnapshot(
        recordsScope,
        (snap) => {
          const next: CloudFuelRecordSummary[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as Record<string, unknown>;
            next.push({
              id: String(data.id ?? docSnap.id),
              code: String(data.code ?? '—'),
              plate: String(data.plate ?? '—'),
              driverName: String(data.driverName ?? 'Não informado'),
              kmTyped: Number(data.kmTyped ?? 0),
              litersTyped: Number(data.litersTyped ?? 0),
              overallStatus:
                data.overallStatus === 'conferido' ||
                data.overallStatus === 'divergente' ||
                data.overallStatus === 'revisao'
                  ? data.overallStatus
                  : 'revisao',
              recordedAtIso: String(data.recordedAtIso ?? ''),
              startTime: typeof data.startTime === 'string' ? data.startTime : undefined,
              endTime: typeof data.endTime === 'string' ? data.endTime : undefined,
            });
          });
          next.sort((a, b) => b.recordedAtIso.localeCompare(a.recordedAtIso));
          recordsCount = snap.size;
          recentRecords = next;
          emit();
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, 'records');
          } catch (wrapped) {
            onError(wrapped);
          }
        }
      );
    })
    .catch((err) => {
      if (!cancelled) onError(err);
    });

  return () => {
    cancelled = true;
    unsubPlates?.();
    unsubRecords?.();
  };
}

export interface CloudWorkspaceSnapshot {
  isAdminVerified: boolean;
  plates: string[];
  records: FuelRecord[];
  hasPlatesSnapshot: boolean;
  hasRecordsSnapshot: boolean;
}

function docToFuelRecord(id: string, data: Record<string, unknown>): FuelRecord {
  const kmTyped = Number(data.kmTyped ?? 0);
  const kmDetected =
    typeof data.kmDetected === 'number' && Number.isFinite(data.kmDetected)
      ? data.kmDetected
      : null;
  const litersTyped = Number(data.litersTyped ?? 0);
  const litersDetected =
    typeof data.litersDetected === 'number' && Number.isFinite(data.litersDetected)
      ? data.litersDetected
      : null;

  const kmStatus =
    data.kmStatus === 'match' ||
    data.kmStatus === 'mismatch' ||
    data.kmStatus === 'unreadable' ||
    data.kmStatus === 'pending'
      ? data.kmStatus
      : 'pending';

  const litersStatus =
    data.litersStatus === 'match' ||
    data.litersStatus === 'mismatch' ||
    data.litersStatus === 'unreadable' ||
    data.litersStatus === 'pending'
      ? data.litersStatus
      : 'pending';

  const overallStatus =
    data.overallStatus === 'conferido' ||
    data.overallStatus === 'divergente' ||
    data.overallStatus === 'revisao'
      ? data.overallStatus
      : 'revisao';

  return {
    id: String(data.id ?? id),
    code: String(data.code ?? '—'),
    createdAt: String(data.recordedAtIso ?? ''),
    plate: String(data.plate ?? '—'),
    driverName: String(data.driverName ?? 'Não informado'),
    operatorName: String(data.operatorName ?? 'Operador'),
    operatorRole: data.operatorRole === 'admin' ? 'admin' : 'manobrista',
    startTime: typeof data.startTime === 'string' ? data.startTime : null,
    endTime: typeof data.endTime === 'string' ? data.endTime : null,
    kmTyped,
    kmDetected,
    kmRawText: '',
    kmConfidence: null,
    kmNotes: '',
    kmDiff: kmDetected !== null ? kmTyped - kmDetected : null,
    kmStatus,
    litersTyped,
    litersDetected,
    litersRawText: '',
    litersConfidence: null,
    litersNotes: '',
    litersDiff:
      litersDetected !== null
        ? Number((litersTyped - litersDetected).toFixed(2))
        : null,
    litersStatus,
    previousKm: null,
    kmBelowPrevious: Boolean(data.kmBelowPrevious),
    overallStatus,
    observation: typeof data.observation === 'string' ? data.observation : '',
    hasKmPhoto: Boolean(data.hasKmPhoto),
    hasLitersPhoto: Boolean(data.hasLitersPhoto),
    hasPlatePhoto: Boolean(data.hasPlatePhoto),
  };
}

export function subscribeToCloudWorkspace(
  user: User,
  onUpdate: (snapshot: CloudWorkspaceSnapshot) => void,
  onError: (error: unknown) => void
): () => void {
  let cancelled = false;
  let unsubPlates: (() => void) | null = null;
  let unsubRecords: (() => void) | null = null;
  let plates: string[] = [];
  let records: FuelRecord[] = [];
  let hasPlatesSnapshot = false;
  let hasRecordsSnapshot = false;

  const emit = () => {
    if (cancelled) return;
    onUpdate({
      isAdminVerified: true,
      plates,
      records,
      hasPlatesSnapshot,
      hasRecordsSnapshot,
    });
  };

  void ensureAdminProfile(user)
    .then((isAdminVerified) => {
      if (cancelled) return;
      if (!isAdminVerified) {
        onUpdate({
          isAdminVerified: false,
          plates: [],
          records: [],
          hasPlatesSnapshot: false,
          hasRecordsSnapshot: false,
        });
        return;
      }

      const platesQuery = query(collection(db, 'plates'), limit(200));
      unsubPlates = onSnapshot(
        platesQuery,
        (snap) => {
          const nextPlates: string[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as Record<string, unknown>;
            if (data.active !== false) {
              const p = normalizePlate(String(data.plate ?? docSnap.id));
              if (PLATE_REGEX.test(p)) nextPlates.push(p);
            }
          });
          plates = Array.from(new Set(nextPlates)).sort();
          hasPlatesSnapshot = true;
          emit();
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, 'plates');
          } catch (wrapped) {
            onError(wrapped);
          }
        }
      );

      const recordsScope = query(
        collection(db, 'records'),
        where('ownerId', '==', user.uid),
        limit(200)
      );
      unsubRecords = onSnapshot(
        recordsScope,
        (snap) => {
          const nextRecords: FuelRecord[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as Record<string, unknown>;
            nextRecords.push(docToFuelRecord(docSnap.id, data));
          });
          nextRecords.sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          records = nextRecords;
          hasRecordsSnapshot = true;
          emit();
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, 'records');
          } catch (wrapped) {
            onError(wrapped);
          }
        }
      );
    })
    .catch((err) => {
      if (!cancelled) onError(err);
    });

  return () => {
    cancelled = true;
    unsubPlates?.();
    unsubRecords?.();
  };
}

export async function syncFleetToFirestore(params: {
  user: User;
  plates: string[];
  records: FuelRecord[];
}): Promise<{ syncedPlates: number; syncedRecords: number; skippedRecords: number }> {
  const { user, plates, records } = params;
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) {
    throw new Error(
      'Esta conta Google não tem permissão de Administrador no banco de dados Firebase.'
    );
  }

  const normalizedPlates = Array.from(
    new Set(plates.map((p) => normalizePlate(p)).filter((p) => PLATE_REGEX.test(p)))
  );

  // Batch write plates first (keeping strict batch size safety)
  let syncedPlates = 0;
  const existingPlateSet = new Set<string>();
  try {
    const existingPlatesSnap = await getDocs(
      query(collection(db, 'plates'), limit(200))
    );
    existingPlatesSnap.forEach((d) => existingPlateSet.add(d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'plates');
  }

  const platesBatch = writeBatch(db);
  let plateBatchOps = 0;
  for (const plate of normalizedPlates) {
    if (!ID_REGEX.test(plate)) continue;
    const plateRef = doc(db, 'plates', plate);
    if (existingPlateSet.has(plate)) {
      platesBatch.update(plateRef, {
        active: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      platesBatch.set(plateRef, {
        plate,
        active: true,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      existingPlateSet.add(plate);
    }
    plateBatchOps += 1;
    syncedPlates += 1;
  }

  if (plateBatchOps > 0) {
    try {
      await platesBatch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'plates');
    }
  }

  // Query existing synced records so we preserve immutable fields on update
  const existingRecordIds = new Set<string>();
  try {
    const existingRecordsSnap = await getDocs(
      query(collection(db, 'records'), where('ownerId', '==', user.uid), limit(500))
    );
    existingRecordsSnap.forEach((d) => existingRecordIds.add(d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'records');
  }

  let syncedRecords = 0;
  let skippedRecords = 0;
  const recordsBatch = writeBatch(db);
  let recordBatchOps = 0;

  for (const record of records) {
    const recordId = sanitizeId(record.id);
    const plate = normalizePlate(record.plate);
    const code = record.code.trim().toUpperCase().slice(0, MAX_CODE_LEN);

    if (
      !recordId ||
      !ID_REGEX.test(recordId) ||
      !PLATE_REGEX.test(plate) ||
      !CODE_REGEX.test(code) ||
      code.length < 3 ||
      !existingPlateSet.has(plate) ||
      record.litersTyped <= 0 ||
      record.litersTyped > 10000 ||
      record.kmTyped < 0 ||
      record.kmTyped > 9999999
    ) {
      skippedRecords += 1;
      continue;
    }

    const mutablePayload: Record<string, unknown> = {
      driverName: clampString(record.driverName, MAX_NAME_LEN, 'Não informado'),
      operatorName: clampString(record.operatorName, MAX_NAME_LEN, 'Operador'),
      operatorRole: record.operatorRole === 'admin' ? 'admin' : 'manobrista',
      recordedAtIso: clampString(record.createdAt, MAX_ISO_LEN, new Date().toISOString()),
      kmTyped: Number(record.kmTyped),
      kmStatus: record.kmStatus,
      litersTyped: Number(record.litersTyped),
      litersStatus: record.litersStatus,
      kmBelowPrevious: Boolean(record.kmBelowPrevious),
      overallStatus: record.overallStatus,
      observation: (record.observation || '').trim().slice(0, MAX_OBS_LEN),
      hasKmPhoto: Boolean(record.hasKmPhoto),
      hasLitersPhoto: Boolean(record.hasLitersPhoto),
      hasPlatePhoto: Boolean(record.hasPlatePhoto),
      updatedAt: serverTimestamp(),
    };

    if (record.startTime && TIME_REGEX.test(record.startTime)) {
      mutablePayload.startTime = record.startTime;
    }
    if (record.endTime && TIME_REGEX.test(record.endTime)) {
      mutablePayload.endTime = record.endTime;
    }
    if (
      typeof record.kmDetected === 'number' &&
      Number.isFinite(record.kmDetected) &&
      record.kmDetected >= 0 &&
      record.kmDetected <= 9999999
    ) {
      mutablePayload.kmDetected = record.kmDetected;
    }
    if (
      typeof record.litersDetected === 'number' &&
      Number.isFinite(record.litersDetected) &&
      record.litersDetected >= 0 &&
      record.litersDetected <= 10000
    ) {
      mutablePayload.litersDetected = record.litersDetected;
    }

    const recordRef = doc(db, 'records', recordId);
    if (existingRecordIds.has(recordId)) {
      recordsBatch.update(recordRef, mutablePayload);
    } else {
      recordsBatch.set(recordRef, {
        id: recordId,
        code,
        plate,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        ...mutablePayload,
      });
    }
    recordBatchOps += 1;
    syncedRecords += 1;
  }

  if (recordBatchOps > 0) {
    try {
      await recordsBatch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'records');
    }
  }

  return { syncedPlates, syncedRecords, skippedRecords };
}

export async function updateCloudRecordObservation(
  recordId: string,
  observation: string
): Promise<void> {
  const safeId = sanitizeId(recordId);
  const path = `records/${safeId}`;
  try {
    await updateDoc(doc(db, 'records', safeId), {
      observation: observation.trim().slice(0, MAX_OBS_LEN),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertPlateToFirestore(
  user: User,
  rawPlate: string
): Promise<boolean> {
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) return false;
  const plate = normalizePlate(rawPlate);
  if (!PLATE_REGEX.test(plate) || !ID_REGEX.test(plate)) return false;

  const plateRef = doc(db, 'plates', plate);
  try {
    const snap = await getDoc(plateRef);
    if (snap.exists()) {
      await updateDoc(plateRef, {
        active: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(plateRef, {
        plate,
        active: true,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `plates/${plate}`);
  }
}

export async function deletePlateFromFirestore(
  user: User,
  rawPlate: string
): Promise<boolean> {
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) return false;
  const plate = normalizePlate(rawPlate);
  if (!PLATE_REGEX.test(plate) || !ID_REGEX.test(plate)) return false;

  try {
    await deleteDoc(doc(db, 'plates', plate));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `plates/${plate}`);
  }
}

export async function upsertRecordToFirestore(
  user: User,
  record: FuelRecord
): Promise<boolean> {
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) return false;

  const recordId = sanitizeId(record.id);
  const plate = normalizePlate(record.plate);
  const code = record.code.trim().toUpperCase().slice(0, MAX_CODE_LEN);

  if (
    !recordId ||
    !ID_REGEX.test(recordId) ||
    !PLATE_REGEX.test(plate) ||
    !CODE_REGEX.test(code) ||
    code.length < 3 ||
    record.litersTyped <= 0 ||
    record.litersTyped > 10000 ||
    record.kmTyped < 0 ||
    record.kmTyped > 9999999
  ) {
    return false;
  }

  const plateRef = doc(db, 'plates', plate);
  const recordRef = doc(db, 'records', recordId);

  const mutablePayload: Record<string, unknown> = {
    driverName: clampString(record.driverName, MAX_NAME_LEN, 'Não informado'),
    operatorName: clampString(record.operatorName, MAX_NAME_LEN, 'Operador'),
    operatorRole: record.operatorRole === 'admin' ? 'admin' : 'manobrista',
    recordedAtIso: clampString(record.createdAt, MAX_ISO_LEN, new Date().toISOString()),
    kmTyped: Number(record.kmTyped),
    kmStatus: record.kmStatus,
    litersTyped: Number(record.litersTyped),
    litersStatus: record.litersStatus,
    kmBelowPrevious: Boolean(record.kmBelowPrevious),
    overallStatus: record.overallStatus,
    observation: (record.observation || '').trim().slice(0, MAX_OBS_LEN),
    hasKmPhoto: Boolean(record.hasKmPhoto),
    hasLitersPhoto: Boolean(record.hasLitersPhoto),
    hasPlatePhoto: Boolean(record.hasPlatePhoto),
    updatedAt: serverTimestamp(),
  };

  if (record.startTime && TIME_REGEX.test(record.startTime)) {
    mutablePayload.startTime = record.startTime;
  }
  if (record.endTime && TIME_REGEX.test(record.endTime)) {
    mutablePayload.endTime = record.endTime;
  }
  if (
    typeof record.kmDetected === 'number' &&
    Number.isFinite(record.kmDetected) &&
    record.kmDetected >= 0 &&
    record.kmDetected <= 9999999
  ) {
    mutablePayload.kmDetected = record.kmDetected;
  }
  if (
    typeof record.litersDetected === 'number' &&
    Number.isFinite(record.litersDetected) &&
    record.litersDetected >= 0 &&
    record.litersDetected <= 10000
  ) {
    mutablePayload.litersDetected = record.litersDetected;
  }

  try {
    const [plateSnap, recordSnap] = await Promise.all([
      getDoc(plateRef),
      getDoc(recordRef),
    ]);
    const batch = writeBatch(db);
    // Ensure parent plate exists in the same atomic batch (required by existsAfter rule)
    if (!plateSnap.exists()) {
      batch.set(plateRef, {
        plate,
        active: true,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    if (recordSnap.exists()) {
      batch.update(recordRef, mutablePayload);
    } else {
      batch.set(recordRef, {
        id: recordId,
        code,
        plate,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        ...mutablePayload,
      });
    }
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `records/${recordId}`);
  }
}

export async function deleteRecordFromFirestore(
  user: User,
  recordId: string
): Promise<boolean> {
  const isAdminVerified = await ensureAdminProfile(user);
  if (!isAdminVerified) return false;
  const safeId = sanitizeId(recordId);
  if (!safeId || !ID_REGEX.test(safeId)) return false;

  try {
    await deleteDoc(doc(db, 'records', safeId));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `records/${safeId}`);
  }
}
