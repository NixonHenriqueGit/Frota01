import {
  compareKm,
  compareLiters,
  computeOverallStatus,
  isValidTimeString,
} from '../../shared/comparison.ts';
import {
  DEFAULT_PLATES,
  isValidPlate,
  normalizePlate,
} from '../../shared/plates.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  FuelRecord,
  OcrReading,
  RecordsSummary,
  UserRole,
} from '../types.ts';

const STORE_KEY = 'postocontrole_static_store_v1';
const SESSION_KEY = 'postocontrole_session_v1';
const PHOTO_DB_NAME = 'postocontrole_photos_v1';
const PHOTO_STORE_NAME = 'photos';
const ALLOWED_MANOBRISTA_NAMES = new Set(['Diógenes', 'Djean']);
const MAX_LOCAL_RECORDS = 500;

interface Pbkdf2Hash {
  salt: string;
  hash: string;
  iterations: number;
}

interface LocalStoreData {
  auth: {
    adminHash: Pbkdf2Hash | null;
    manobristaHash: Pbkdf2Hash;
  };
  plates: string[];
  sequence: number;
  records: FuelRecord[];
  seededV1?: boolean;
  seededPlateV2?: boolean;
}

const INITIAL_SEED_RECORD: FuelRecord = {
  id: '0594af34-5bf4-4d45-8bd3-6465a45226aa',
  code: 'AB-0001',
  createdAt: '2026-12-19T14:26:40.002Z',
  plate: 'RLT5J54',
  driverName: 'Não informado',
  operatorName: 'Envio por fotos',
  operatorRole: 'admin',
  startTime: null,
  endTime: null,
  kmTyped: 707827,
  kmDetected: 707827,
  kmRawText: '707827,2 km',
  kmConfidence: 'high',
  kmNotes: 'Hodômetro total identificado (ignorado parcial 3382,0 T1 e decimal ,2).',
  kmDiff: 0,
  kmStatus: 'match',
  litersTyped: 166.1,
  litersDetected: 166.1,
  litersRawText: '166,1 L',
  litersConfidence: 'medium',
  litersNotes:
    'Medidor mecânico Bremen: 166 L inteiros e tambor decimal próximo de 0,1 L (conferir visor por desgaste do acrílico).',
  litersDiff: 0,
  litersStatus: 'match',
  previousKm: null,
  kmBelowPrevious: false,
  overallStatus: 'conferido',
  observation:
    'Registrado pelas 3 fotos enviadas (placa RLT5J54 confirmada na foto frontal). Falta apenas informar o nome do motorista e confirmar o décimo de litro (166,1 L vs 166,0 L).',
  hasKmPhoto: true,
  hasLitersPhoto: true,
  hasPlatePhoto: true,
};

// Initial salted PBKDF2-SHA256 hash for operator access (no plaintext credential in code).
// Note: client-side password checks run in the browser on static hosting (GitHub Pages).
const DEFAULT_MANOBRISTA_HASH: Pbkdf2Hash = {
  salt: 'b6559fe599c68d240b07653a47d6ef85',
  hash: '548fef90b7c6356f5c66abc8509fd823a602985c515d42542f3d7f44d2f93e43',
  iterations: 100000,
};

let currentSessionUser: AuthUser | null = null;

interface StoredSession {
  token: string;
  user: AuthUser;
}

function saveSession(token: string, user: AuthUser): void {
  currentSessionUser = user;
  try {
    const payload: StoredSession = { token, user };
    localStorage.setItem(SESSION_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors for session
  }
}

function clearSession(): void {
  currentSessionUser = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

export function localRestoreSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
    const u = parsed.user;
    if (
      !token ||
      !u ||
      typeof u.id !== 'string' ||
      !u.id.trim() ||
      typeof u.name !== 'string' ||
      !u.name.trim() ||
      (u.role !== 'admin' && u.role !== 'manobrista')
    ) {
      clearSession();
      return null;
    }
    const user: AuthUser = {
      id: u.id.trim(),
      name: u.name.trim(),
      role: u.role,
    };
    currentSessionUser = user;
    return { token, user };
  } catch {
    clearSession();
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePbkdf2Hex(
  password: string,
  saltHex: string,
  iterations: number
): Promise<string> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer.slice(
        saltBytes.byteOffset,
        saltBytes.byteOffset + saltBytes.byteLength
      ) as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hashLocalPassword(password: string): Promise<Pbkdf2Hash> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = bytesToHex(saltBytes);
  const iterations = 100000;
  const hash = await derivePbkdf2Hex(password, salt, iterations);
  return { salt, hash, iterations };
}

async function verifyLocalPassword(
  password: string,
  stored: Pbkdf2Hash
): Promise<boolean> {
  const derived = await derivePbkdf2Hex(password, stored.salt, stored.iterations);
  return timingSafeHexEqual(derived, stored.hash);
}

function generateId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function defaultStore(): LocalStoreData {
  return {
    auth: {
      adminHash: null,
      manobristaHash: { ...DEFAULT_MANOBRISTA_HASH },
    },
    plates: [...DEFAULT_PLATES].sort(),
    sequence: 1,
    records: [{ ...INITIAL_SEED_RECORD }],
    seededV1: true,
    seededPlateV2: true,
  };
}

function loadStore(): LocalStoreData {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) {
      const initial = defaultStore();
      saveStore(initial);
      return initial;
    }
    const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
    const existingRecords = Array.isArray(parsed.records) ? parsed.records : [];
    const existingSeq =
      typeof parsed.sequence === 'number' && parsed.sequence >= 0
        ? parsed.sequence
        : 0;
    const shouldSeedInitial =
      !parsed.seededV1 && existingSeq === 0 && existingRecords.length === 0;

    let records = shouldSeedInitial ? [{ ...INITIAL_SEED_RECORD }] : existingRecords;
    let migratedSeededPlate = false;
    if (!parsed.seededPlateV2) {
      records = records.map((rec) =>
        rec.id === INITIAL_SEED_RECORD.id && !rec.hasPlatePhoto
          ? { ...rec, hasPlatePhoto: true }
          : rec
      );
      migratedSeededPlate = true;
    }

    const store: LocalStoreData = {
      auth: {
        adminHash: parsed.auth?.adminHash ?? null,
        manobristaHash: parsed.auth?.manobristaHash ?? { ...DEFAULT_MANOBRISTA_HASH },
      },
      plates:
        Array.isArray(parsed.plates) && parsed.plates.length > 0
          ? [...new Set(parsed.plates.map((p) => normalizePlate(String(p))).filter(isValidPlate))].sort()
          : [...DEFAULT_PLATES].sort(),
      sequence: shouldSeedInitial ? 1 : existingSeq,
      records,
      seededV1: true,
      seededPlateV2: true,
    };

    if (shouldSeedInitial || !parsed.seededV1 || migratedSeededPlate) {
      saveStore(store);
    }
    return store;
  } catch {
    return defaultStore();
  }
}

const LOCAL_SYNC_CHANNEL = 'postocontrole_local_sync_v1';

function notifyLocalSync(): void {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(LOCAL_SYNC_CHANNEL);
      ch.postMessage({ updatedAt: Date.now() });
      ch.close();
    } catch {
      // ignore broadcast errors
    }
  }
}

export function subscribeLocalSync(onUpdate: () => void): () => void {
  const onStorage = (evt: StorageEvent) => {
    if (evt.key === STORE_KEY) {
      onUpdate();
    }
  };
  window.addEventListener('storage', onStorage);

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(LOCAL_SYNC_CHANNEL);
      channel.onmessage = () => {
        onUpdate();
      };
    } catch {
      channel = null;
    }
  }

  return () => {
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}

function saveStore(data: LocalStoreData): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
    notifyLocalSync();
  } catch {
    throw new Error('Armazenamento do navegador cheio ou bloqueado.');
  }
}

// ---------- IndexedDB photo storage ----------

function openPhotoDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PHOTO_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
        db.createObjectStore(PHOTO_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Falha ao abrir banco de fotos.'));
  });
}

async function savePhoto(key: string, dataUrl: string): Promise<boolean> {
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readwrite');
      tx.objectStore(PHOTO_STORE_NAME).put(dataUrl, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

async function readPhoto(key: string): Promise<string | null> {
  try {
    const db = await openPhotoDb();
    const result = await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readonly');
      const req = tx.objectStore(PHOTO_STORE_NAME).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

async function removePhotos(recordId: string): Promise<void> {
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE_NAME);
      store.delete(`${recordId}:km`);
      store.delete(`${recordId}:liters`);
      store.delete(`${recordId}:plate`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore cleanup errors
  }
}

// ---------- Summary helper ----------

function computeSummary(records: FuelRecord[]): RecordsSummary {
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

function requireLocalAuth(): AuthUser {
  if (!currentSessionUser) {
    const restored = localRestoreSession();
    if (!restored) {
      throw new Error('Sessão expirada. Entre novamente.');
    }
  }
  return currentSessionUser!;
}

function requireLocalAdmin(): AuthUser {
  const user = requireLocalAuth();
  if (user.role !== 'admin') {
    throw new Error('Acesso restrito ao Administrador.');
  }
  return user;
}

// ---------- Public local backend API ----------

export function localSetSessionToken(token: string | null): void {
  if (!token) {
    clearSession();
  } else if (!currentSessionUser) {
    localRestoreSession();
  }
}

export async function localFetchAuthStatus(): Promise<AuthStatusResponse> {
  const store = loadStore();
  return {
    needsSetup: false,
    envControlled: {
      admin: false,
      manobrista: false,
    },
    hasManobristaPassword: true,
    hasAdminPassword: Boolean(store.auth.adminHash),
    staticMode: true,
  };
}

export async function localSetupInitialPasswords(payload: {
  adminName: string;
  adminPassword: string;
}): Promise<{ token: string; user: AuthUser }> {
  const store = loadStore();
  const pwd = payload.adminPassword.trim();
  if (pwd.length < 4) {
    throw new Error('A senha do Administrador deve ter pelo menos 4 caracteres.');
  }
  store.auth.adminHash = await hashLocalPassword(pwd);
  saveStore(store);

  const user: AuthUser = {
    id: `admin-${generateId().slice(0, 8)}`,
    name: payload.adminName.trim().slice(0, 60) || 'Administrador',
    role: 'admin',
  };
  const token = `local-${generateId()}`;
  saveSession(token, user);
  return { token, user };
}

export async function localLoginWithPassword(payload: {
  role: UserRole;
  name: string;
  password?: string;
}): Promise<{ token: string; user: AuthUser }> {
  const store = loadStore();
  const password = (payload.password || '').trim();
  const nameRaw = payload.name.trim().slice(0, 60);

  if (payload.role === 'manobrista') {
    if (!ALLOWED_MANOBRISTA_NAMES.has(nameRaw)) {
      throw new Error('Selecione um manobrista válido (Diógenes ou Djean).');
    }
    if (!password) {
      throw new Error('Digite a senha de acesso.');
    }
    const ok = await verifyLocalPassword(password, store.auth.manobristaHash);
    if (!ok) {
      throw new Error('Senha incorreta.');
    }
    const user: AuthUser = {
      id: `manobrista-${generateId().slice(0, 8)}`,
      name: nameRaw,
      role: 'manobrista',
    };
    const token = `local-${generateId()}`;
    saveSession(token, user);
    return { token, user };
  }

  if (password.length < 4) {
    throw new Error('A senha do Administrador deve ter pelo menos 4 caracteres.');
  }

  if (!store.auth.adminHash) {
    // First-time Admin login on this browser saves the chosen password hash locally
    store.auth.adminHash = await hashLocalPassword(password);
    saveStore(store);
  } else {
    const ok = await verifyLocalPassword(password, store.auth.adminHash);
    if (!ok) {
      throw new Error('Senha de Administrador incorreta.');
    }
  }

  const user: AuthUser = {
    id: `admin-${generateId().slice(0, 8)}`,
    name: nameRaw || 'Administrador',
    role: 'admin',
  };
  const token = `local-${generateId()}`;
  saveSession(token, user);
  return { token, user };
}

export async function localChangeRolePassword(payload: {
  targetRole: UserRole;
  newPassword: string;
}): Promise<{ ok: boolean }> {
  requireLocalAdmin();
  const pwd = payload.newPassword.trim();
  if (pwd.length < 4) {
    throw new Error('A nova senha deve ter pelo menos 4 caracteres.');
  }
  const store = loadStore();
  const newHash = await hashLocalPassword(pwd);
  if (payload.targetRole === 'admin') {
    store.auth.adminHash = newHash;
  } else {
    store.auth.manobristaHash = newHash;
  }
  saveStore(store);
  return { ok: true };
}

export async function localFetchPlates(): Promise<{
  plates: string[];
  lastKmByPlate: Record<string, number>;
}> {
  requireLocalAuth();
  const store = loadStore();
  const summary = computeSummary(store.records);
  return {
    plates: [...store.plates].sort(),
    lastKmByPlate: summary.lastKmByPlate,
  };
}

export async function localAddPlate(
  rawPlate: string
): Promise<{ plate: string; plates: string[] }> {
  requireLocalAdmin();
  const plate = normalizePlate(rawPlate);
  if (!isValidPlate(plate)) {
    throw new Error('Placa inválida. Use o formato ABC1234 ou ABC1D23.');
  }
  const store = loadStore();
  if (store.plates.includes(plate)) {
    throw new Error('Esta placa já está cadastrada.');
  }
  store.plates.push(plate);
  store.plates.sort();
  saveStore(store);
  return { plate, plates: store.plates };
}

export async function localDeletePlate(
  rawPlate: string
): Promise<{ ok: boolean; plates: string[] }> {
  requireLocalAdmin();
  const plate = normalizePlate(rawPlate);
  const store = loadStore();
  if (!store.plates.includes(plate)) {
    throw new Error('Placa não encontrada.');
  }
  store.plates = store.plates.filter((p) => p !== plate);
  saveStore(store);
  return { ok: true, plates: store.plates };
}

export async function localAnalyzePhoto(): Promise<{ reading: OcrReading }> {
  requireLocalAuth();
  return {
    reading: {
      detectedValue: null,
      rawText: '',
      confidence: 'low',
      notes: 'Confira os valores digitados visualmente pela foto.',
    },
  };
}

export async function localFetchRecords(): Promise<{
  records: FuelRecord[];
  summary: RecordsSummary;
}> {
  const user = requireLocalAuth();
  const store = loadStore();
  const sorted = [...store.records].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  const visible = user.role === 'admin' ? sorted : sorted.slice(0, 25);
  return {
    records: visible,
    summary: computeSummary(store.records),
  };
}

export async function localCreateRecord(payload: {
  plate: string;
  driverName: string;
  startTime: string;
  endTime: string;
  kmTyped: number;
  litersTyped: number;
  kmPhoto: string;
  litersPhoto: string;
  platePhoto: string;
  kmOcr: OcrReading | null;
  litersOcr: OcrReading | null;
  observation: string;
}): Promise<{ record: FuelRecord; summary: RecordsSummary }> {
  const user = requireLocalAuth();
  const plate = normalizePlate(payload.plate);
  if (!isValidPlate(plate)) {
    throw new Error('Selecione uma placa válida.');
  }
  const driverName = payload.driverName.trim().slice(0, 80);
  if (driverName.length < 2) {
    throw new Error('Informe o nome do motorista.');
  }
  if (!Number.isFinite(payload.kmTyped) || payload.kmTyped < 0) {
    throw new Error('KM digitado inválido.');
  }
  if (!Number.isFinite(payload.litersTyped) || payload.litersTyped <= 0) {
    throw new Error('Litragem digitada inválida.');
  }
  if (!payload.platePhoto) {
    throw new Error('Anexe ou tire a foto da placa do veículo.');
  }

  const store = loadStore();
  const summaryBefore = computeSummary(store.records);
  const previousKm = summaryBefore.lastKmByPlate[plate] ?? null;
  const kmBelowPrevious = previousKm !== null && payload.kmTyped < previousKm;

  const id = generateId();
  const nextSeq = store.sequence + 1;
  const code = `AB-${String(nextSeq).padStart(4, '0')}`;

  const hasPlatePhoto = payload.platePhoto
    ? await savePhoto(`${id}:plate`, payload.platePhoto)
    : false;
  const hasKmPhoto = payload.kmPhoto
    ? await savePhoto(`${id}:km`, payload.kmPhoto)
    : false;
  const hasLitersPhoto = payload.litersPhoto
    ? await savePhoto(`${id}:liters`, payload.litersPhoto)
    : false;

  const kmDetected = payload.kmOcr?.detectedValue ?? null;
  const litersDetected = payload.litersOcr?.detectedValue ?? null;
  const kmComp = compareKm(payload.kmTyped, kmDetected, Boolean(payload.kmPhoto));
  const litersComp = compareLiters(
    payload.litersTyped,
    litersDetected,
    Boolean(payload.litersPhoto)
  );
  const overallStatus = computeOverallStatus(
    kmComp.status,
    litersComp.status,
    kmBelowPrevious
  );

  const record: FuelRecord = {
    id,
    code,
    createdAt: new Date().toISOString(),
    plate,
    driverName,
    operatorName: user.name,
    operatorRole: user.role,
    startTime: isValidTimeString(payload.startTime) ? payload.startTime : null,
    endTime: isValidTimeString(payload.endTime) ? payload.endTime : null,
    kmTyped: Math.round(payload.kmTyped),
    kmDetected,
    kmRawText: payload.kmOcr?.rawText || '',
    kmConfidence: payload.kmOcr?.confidence ?? null,
    kmNotes: payload.kmOcr?.notes || '',
    kmDiff: kmComp.diff,
    kmStatus: kmComp.status,
    litersTyped: Number(payload.litersTyped.toFixed(2)),
    litersDetected,
    litersRawText: payload.litersOcr?.rawText || '',
    litersConfidence: payload.litersOcr?.confidence ?? null,
    litersNotes: payload.litersOcr?.notes || '',
    litersDiff: litersComp.diff,
    litersStatus: litersComp.status,
    previousKm,
    kmBelowPrevious,
    overallStatus,
    observation: payload.observation.trim().slice(0, 300),
    hasKmPhoto,
    hasLitersPhoto,
    hasPlatePhoto,
  };

  store.sequence = nextSeq;
  store.records = [record, ...store.records].slice(0, MAX_LOCAL_RECORDS);
  saveStore(store);

  return {
    record,
    summary: computeSummary(store.records),
  };
}

export async function localDeleteRecord(
  id: string
): Promise<{ ok: boolean; summary: RecordsSummary }> {
  requireLocalAdmin();
  const store = loadStore();
  store.records = store.records.filter((r) => r.id !== id);
  saveStore(store);
  await removePhotos(id);
  return {
    ok: true,
    summary: computeSummary(store.records),
  };
}

export async function localFetchProtectedPhotoDataUrl(
  recordId: string,
  kind: 'km' | 'liters' | 'plate'
): Promise<string | null> {
  requireLocalAuth();
  const stored = await readPhoto(`${recordId}:${kind}`);
  if (stored) return stored;

  if (recordId === INITIAL_SEED_RECORD.id) {
    try {
      const base = import.meta.env.BASE_URL || '/';
      const normalizedBase = base.endsWith('/') ? base : `${base}/`;
      const suffix = kind === 'km' ? 'km' : kind === 'liters' ? 'liters' : 'plate';
      const assetPath = `${normalizedBase}seed/ab-0001-${suffix}.jpg`;
      const res = await fetch(assetPath);
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(typeof reader.result === 'string' ? reader.result : null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  return null;
}

export async function localFetchWhatsAppStatus(): Promise<{
  configured: boolean;
  provider: 'evolution' | 'zapi' | null;
}> {
  return { configured: false, provider: null };
}

export async function localSendReceiptToWhatsApp(): Promise<{
  ok: boolean;
  provider: 'evolution' | 'zapi';
}> {
  throw new Error(
    'Baixe o comprovante PNG ou copie a imagem e a descrição para enviar no grupo do WhatsApp.'
  );
}
