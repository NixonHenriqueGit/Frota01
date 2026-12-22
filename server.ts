import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_PLATES,
  formatPlateDisplay,
  isValidPlate,
  normalizePlate,
} from './shared/plates.ts';
import {
  compareKm,
  compareLiters,
  computeOverallStatus,
  formatKm,
  formatLiters,
  isValidTimeString,
} from './shared/comparison.ts';
import type {
  AuthUser,
  FuelRecord,
  OcrConfidence,
  OcrReading,
  RecordsSummary,
  UserRole,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

interface PasswordHash {
  salt: string;
  hash: string;
}

interface StoredRecord extends FuelRecord {
  kmPhotoFile: string | null;
  kmPhotoMime: string | null;
  litersPhotoFile: string | null;
  litersPhotoMime: string | null;
  platePhotoFile?: string | null;
  platePhotoMime?: string | null;
}

interface StoreData {
  auth: {
    adminHash: PasswordHash | null;
    manobristaHash: PasswordHash | null;
    configuredAt: string | null;
  };
  plates: string[];
  sequence: number;
  records: StoredRecord[];
}

interface SessionPayload extends AuthUser {
  exp: number;
}

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

// ---------- Storage helpers ----------

function ensureDirs(): void {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function defaultStore(): StoreData {
  return {
    auth: {
      adminHash: null,
      manobristaHash: null,
      configuredAt: null,
    },
    plates: [...DEFAULT_PLATES],
    sequence: 0,
    records: [],
  };
}

function loadStore(): StoreData {
  ensureDirs();
  if (!fs.existsSync(STORE_PATH)) {
    const initial = defaultStore();
    saveStore(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      auth: {
        adminHash: parsed.auth?.adminHash ?? null,
        manobristaHash: parsed.auth?.manobristaHash ?? null,
        configuredAt: parsed.auth?.configuredAt ?? null,
      },
      plates:
        Array.isArray(parsed.plates) && parsed.plates.length > 0
          ? parsed.plates
          : [...DEFAULT_PLATES],
      sequence: typeof parsed.sequence === 'number' ? parsed.sequence : 0,
      records: Array.isArray(parsed.records) ? parsed.records : [],
    };
  } catch {
    return defaultStore();
  }
}

function saveStore(data: StoreData): void {
  ensureDirs();
  const tempPath = `${STORE_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tempPath, STORE_PATH);
}

let store: StoreData = loadStore();

function resolveUploadPath(filename: string): string | null {
  const safeBase = path.basename(filename);
  if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(safeBase)) {
    return null;
  }
  const resolved = path.resolve(UPLOADS_DIR, safeBase);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function parseDataUrlImage(input: unknown): {
  buffer: Buffer;
  mimeType: string;
  ext: string;
} | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  const trimmed = input.trim();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match) return null;

  const mimeRaw = match[1].toLowerCase();
  const mimeType = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw;
  const ext = ALLOWED_MIME_TO_EXT[mimeType];
  if (!ext) return null;

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_PHOTO_BYTES) return null;

  return { buffer, mimeType, ext };
}

function savePhotoFile(parsed: { buffer: Buffer; mimeType: string; ext: string }): {
  file: string;
  mime: string;
} {
  const filename = `${crypto.randomUUID()}.${parsed.ext}`;
  const fullPath = resolveUploadPath(filename);
  if (!fullPath) {
    throw new Error('Caminho de arquivo inválido.');
  }
  fs.writeFileSync(fullPath, parsed.buffer);
  return { file: filename, mime: parsed.mimeType };
}

function removePhotoFile(filename: string | null): void {
  if (!filename) return;
  const fullPath = resolveUploadPath(filename);
  if (fullPath && fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore cleanup failures
    }
  }
}

function toPublicRecord(rec: StoredRecord): FuelRecord {
  return {
    id: rec.id,
    code: rec.code,
    createdAt: rec.createdAt,
    plate: rec.plate,
    driverName: rec.driverName,
    operatorName: rec.operatorName,
    operatorRole: rec.operatorRole,
    startTime: rec.startTime ?? null,
    endTime: rec.endTime ?? null,
    kmTyped: rec.kmTyped,
    kmDetected: rec.kmDetected,
    kmRawText: rec.kmRawText,
    kmConfidence: rec.kmConfidence,
    kmNotes: rec.kmNotes,
    kmDiff: rec.kmDiff,
    kmStatus: rec.kmStatus,
    litersTyped: rec.litersTyped,
    litersDetected: rec.litersDetected,
    litersRawText: rec.litersRawText,
    litersConfidence: rec.litersConfidence,
    litersNotes: rec.litersNotes,
    litersDiff: rec.litersDiff,
    litersStatus: rec.litersStatus,
    previousKm: rec.previousKm,
    kmBelowPrevious: rec.kmBelowPrevious,
    overallStatus: rec.overallStatus,
    observation: rec.observation,
    hasKmPhoto: Boolean(rec.kmPhotoFile),
    hasLitersPhoto: Boolean(rec.litersPhotoFile),
    hasPlatePhoto: Boolean(rec.platePhotoFile),
  };
}

function computeSummary(records: StoredRecord[]): RecordsSummary {
  const lastKmByPlate: Record<string, number> = {};
  let totalLiters = 0;
  let conferidosCount = 0;
  let divergentesCount = 0;
  let revisaoCount = 0;

  // Iterate oldest to newest so lastKmByPlate holds the most recent reading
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

// ---------- Password hashing & tokens ----------

function hashPassword(password: string): Promise<PasswordHash> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve({ salt, hash: derivedKey.toString('hex') });
    });
  });
}

function verifyPasswordHash(password: string, stored: PasswordHash): Promise<boolean> {
  return new Promise((resolve) => {
    const expected = Buffer.from(stored.hash, 'hex');
    crypto.scrypt(password, stored.salt, expected.length, (err, derivedKey) => {
      if (err || derivedKey.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(derivedKey, expected));
    });
  });
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function envAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function envManobristaPasscode(): string {
  return (process.env.MANOBRISTA_PASSCODE || '').trim();
}

function needsInitialSetup(): boolean {
  const hasEnvAdmin = envAdminPasscode().length > 0;
  return !hasEnvAdmin && !store.auth.adminHash;
}

function signToken(user: AuthUser): string {
  const payload: SessionPayload = {
    ...user,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  if (!timingSafeStringEqual(sig, expectedSig)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8')
    ) as SessionPayload;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    if (payload.role !== 'admin' && payload.role !== 'manobrista') return null;
    if (typeof payload.name !== 'string' || typeof payload.id !== 'string') return null;
    return {
      id: payload.id,
      name: payload.name,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sessão necessária. Faça login para continuar.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const user = verifyToken(token);
  if (!user) {
    res.status(401).json({ error: 'Sessão expirada ou inválida. Entre novamente.' });
    return;
  }
  req.user = user;
  next();
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Acesso restrito ao Administrador.' });
    return;
  }
  next();
}

// Simple in-memory rate limiter for auth attempts
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const existing = loginAttempts.get(key);
  if (!existing || existing.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (existing.count >= 20) return false;
  existing.count += 1;
  return true;
}

// ---------- Gemini Vision OCR ----------

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function sanitizeConfidence(raw: unknown): OcrConfidence {
  if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'low';
}

function parseOcrNumber(kind: 'odometer' | 'liters', value: unknown, rawText: string): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    if (kind === 'odometer') return Math.round(value);
    return Number(value.toFixed(2));
  }
  if (typeof rawText === 'string' && rawText.trim()) {
    const cleaned = rawText.trim().replace(/\s+/g, '');
    if (kind === 'odometer') {
      const digits = cleaned.replace(/\D/g, '');
      if (!digits) return null;
      const num = Number.parseInt(digits, 10);
      return Number.isFinite(num) && num >= 0 ? num : null;
    } else {
      let norm = cleaned.replace(/[^\d.,]/g, '');
      if (norm.includes(',') && norm.includes('.')) {
        norm = norm.replace(/\./g, '').replace(',', '.');
      } else if (norm.includes(',')) {
        norm = norm.replace(',', '.');
      }
      const num = Number(norm);
      return Number.isFinite(num) && num >= 0 ? Number(num.toFixed(2)) : null;
    }
  }
  return null;
}

async function analyzeMeterPhoto(
  imageBase64: string,
  mimeType: string,
  kind: 'odometer' | 'liters'
): Promise<OcrReading> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error(
      'Chave da API de leitura não configurada no servidor. Verifique as configurações de Secrets.'
    );
  }

  const systemInstruction =
    kind === 'odometer'
      ? [
          'Você é um especialista em leitura de hodômetros (quilometragem) de carros e caminhões brasileiros.',
          'Analise a imagem do painel e extraia SOMENTE a quilometragem TOTAL (ODO / ODOMETER / valor maior seguido de "km").',
          'Regras críticas:',
          '1. Ignore hodômetro parcial (TRIP A, TRIP B, T1, TI, T2), relógio (ex.: 06:35), temperatura (ex.: 28°C), nível de AdBlue/combustível, autonomia restante ou RPM.',
          '2. Se houver casa decimal/décimo de km separada (em caixa, cor diferente ou após vírgula/ponto, ex.: "707827,2 km"), IGNORE os décimos e retorne apenas o número inteiro em KM (ex.: 707827).',
          '3. Remova pontos ou espaços separadores de milhar no campo detectedValue (ex.: "124.580 km" -> 124580).',
          '4. Se não for possível ler o hodômetro com segurança (imagem borrada, escura, cortada ou sem painel), retorne detectedValue: null e confidence: "low", explicando brevemente em português no campo notes.',
          '5. Escreva notes de forma curta, direta e em português do Brasil (máx. 120 caracteres).',
        ].join('\n')
      : [
          'Você é um especialista em leitura de bombas de combustível digitais E medidores mecânicos de tanque próprio/comboio (ex.: Bremen, Piusi, Gilbarco) no Brasil.',
          'Analise a imagem e extraia SOMENTE a quantidade abastecida em LITROS (LITROS / L).',
          'Regras críticas:',
          '1. Em bombas digitais: NÃO confunda com "TOTAL A PAGAR (R$)", "VALOR (R$)" nem com "PREÇO/L (R$/L)". Procure especificamente pelo rótulo LITROS, L, VOL ou VOLUME.',
          '2. Em medidores mecânicos de tambores rotativos (como BREMEN): leia os tambores grandes de cima junto ao rótulo LITROS e IGNORE o contador pequeno "TOTAL" abaixo. Tambores brancos com dígitos pretos são os LITROS inteiros (ex.: 1 6 6); o último tambor preto à direita com dígito branco e tracinhos é o décimo de litro (ex.: 1 -> 166,1 L).',
          '3. Converta a vírgula decimal para ponto no campo numérico detectedValue (ex.: "42,50" -> 42.5, "166,1" -> 166.1). Preserve até 2 casas decimais.',
          '4. No campo rawText, coloque exatamente os dígitos lidos no visor (ex.: "166,1 L").',
          '5. Se o acrílico estiver arranhado/embaçado mas os inteiros forem legíveis, informe os dígitos com confidence: "medium" e avise brevemente no campo notes para conferência visual do décimo.',
          '6. Se não for possível identificar a litragem com segurança, retorne detectedValue: null e confidence: "low", explicando brevemente em português no campo notes.',
        ].join('\n');

  const prompt =
    kind === 'odometer'
      ? 'Leia a quilometragem TOTAL (KM) exibida neste painel de veículo.'
      : 'Leia o volume abastecido em LITROS exibido neste visor de bomba de combustível.';

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        input: [
          {
            type: 'image',
            mime_type: mimeType as 'image/jpeg' | 'image/png' | 'image/webp',
            data: imageBase64,
          },
          {
            type: 'text',
            text: prompt,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detectedValue: {
                type: ['number', 'null'],
                description:
                  kind === 'odometer'
                    ? 'Quilometragem inteira lida no hodômetro total, ou null se ilegível.'
                    : 'Litragem numérica lida em litros (ponto decimal), ou null se ilegível.',
              },
              rawText: {
                type: 'string',
                description: 'Texto/dígitos exatamente como aparecem no visor.',
              },
              confidence: {
                type: 'string',
                enum: ['high', 'medium', 'low'],
                description: 'Grau de confiança na leitura visual.',
              },
              notes: {
                type: 'string',
                description: 'Observação breve em português sobre a leitura.',
              },
            },
            required: ['detectedValue', 'rawText', 'confidence', 'notes'],
          },
        },
        store: false,
      });

      const rawOutput = interaction.output_text?.trim();
      if (!rawOutput) {
        throw new Error('Resposta vazia do leitor de imagem.');
      }

      const parsed = JSON.parse(rawOutput) as {
        detectedValue?: unknown;
        rawText?: unknown;
        confidence?: unknown;
        notes?: unknown;
      };

      const rawText = typeof parsed.rawText === 'string' ? parsed.rawText.slice(0, 80) : '';
      const detectedValue = parseOcrNumber(kind, parsed.detectedValue, rawText);
      const confidence =
        detectedValue === null ? 'low' : sanitizeConfidence(parsed.confidence);
      const notes =
        typeof parsed.notes === 'string' && parsed.notes.trim()
          ? parsed.notes.trim().slice(0, 160)
          : detectedValue !== null
            ? 'Leitura identificada automaticamente pela imagem.'
            : 'Não foi possível ler os números com clareza. Tente outra foto.';

      return {
        detectedValue,
        rawText,
        confidence,
        notes,
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : 'Erro ao analisar a foto.';
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(msg)) {
    throw new Error('Chave de API inválida ou sem permissão. Verifique em Settings > Secrets.');
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) {
    throw new Error('Limite temporário de leitura atingido. Aguarde alguns segundos e tente novamente.');
  }
  throw new Error('Não foi possível ler a imagem agora. Verifique sua conexão e tente novamente.');
}

// ---------- Express App ----------

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '16mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// ---- Auth endpoints ----

app.get('/api/auth/status', (_req, res) => {
  const hasEnvAdmin = envAdminPasscode().length > 0;
  const hasEnvManobrista = envManobristaPasscode().length > 0;
  res.json({
    needsSetup: needsInitialSetup(),
    envControlled: {
      admin: hasEnvAdmin,
      manobrista: hasEnvManobrista,
    },
    hasManobristaPassword: hasEnvManobrista || Boolean(store.auth.manobristaHash),
  });
});

app.post('/api/auth/setup', async (req, res) => {
  if (!needsInitialSetup()) {
    res.status(409).json({ error: 'O acesso inicial já foi configurado.' });
    return;
  }

  const adminPassword =
    typeof req.body?.adminPassword === 'string' ? req.body.adminPassword.trim() : '';
  const adminName =
    typeof req.body?.adminName === 'string' && req.body.adminName.trim()
      ? req.body.adminName.trim().slice(0, 60)
      : 'Administrador';

  if (adminPassword.length < 4) {
    res.status(400).json({ error: 'A senha do Administrador deve ter pelo menos 4 caracteres.' });
    return;
  }

  try {
    const adminHash = await hashPassword(adminPassword);

    // Re-check atomically right before persisting
    if (!needsInitialSetup()) {
      res.status(409).json({ error: 'O acesso inicial já foi configurado.' });
      return;
    }

    store.auth = {
      adminHash,
      manobristaHash: null,
      configuredAt: new Date().toISOString(),
    };
    saveStore(store);

    const user: AuthUser = {
      id: `admin-${crypto.randomUUID().slice(0, 8)}`,
      name: adminName,
      role: 'admin',
    };
    const token = signToken(user);
    res.status(201).json({ token, user });
  } catch {
    res.status(500).json({ error: 'Não foi possível salvar a senha de acesso.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
    return;
  }

  if (needsInitialSetup()) {
    res.status(403).json({ error: 'Configure a senha do Administrador primeiro.' });
    return;
  }

  const roleRaw = req.body?.role;
  const role: UserRole | null =
    roleRaw === 'admin' || roleRaw === 'manobrista' ? roleRaw : null;
  const password =
    typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  const nameRaw =
    typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';

  if (!role) {
    res.status(400).json({ error: 'Selecione o perfil: Manobrista ou Administrador.' });
    return;
  }

  if (role === 'manobrista') {
    const allowedOperators = new Set(['Diógenes', 'Djean']);
    if (!allowedOperators.has(nameRaw)) {
      res.status(400).json({
        error: 'Selecione um manobrista válido (Diógenes ou Djean).',
      });
      return;
    }

    if (!password) {
      res.status(400).json({ error: 'Digite a senha de acesso.' });
      return;
    }

    let ok = false;
    const envCode = envManobristaPasscode();
    if (envCode) {
      ok = timingSafeStringEqual(password, envCode);
    } else if (store.auth.manobristaHash) {
      ok = await verifyPasswordHash(password, store.auth.manobristaHash);
    } else {
      res.status(403).json({
        error: 'A senha dos manobristas ainda não foi configurada pelo Administrador.',
      });
      return;
    }

    if (!ok) {
      res.status(401).json({ error: 'Senha incorreta.' });
      return;
    }

    const user: AuthUser = {
      id: `manobrista-${crypto.randomUUID().slice(0, 8)}`,
      name: nameRaw,
      role: 'manobrista',
    };
    const token = signToken(user);
    res.json({ token, user });
    return;
  }

  if (!password) {
    res.status(400).json({ error: 'Informe a senha de Administrador.' });
    return;
  }

  let ok = false;
  const envCode = envAdminPasscode();
  if (envCode) {
    ok = timingSafeStringEqual(password, envCode);
  } else if (store.auth.adminHash) {
    ok = await verifyPasswordHash(password, store.auth.adminHash);
  }

  if (!ok) {
    res.status(401).json({ error: 'Senha de Administrador incorreta.' });
    return;
  }

  const user: AuthUser = {
    id: `admin-${crypto.randomUUID().slice(0, 8)}`,
    name: nameRaw || 'Administrador',
    role: 'admin',
  };
  const token = signToken(user);
  res.json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

app.post(
  '/api/auth/change-password',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res) => {
    const targetRole = req.body?.targetRole;
    const newPassword =
      typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';

    if (targetRole !== 'admin' && targetRole !== 'manobrista') {
      res.status(400).json({ error: 'Perfil inválido.' });
      return;
    }
    if (newPassword.length < 4) {
      res.status(400).json({ error: 'A nova senha deve ter pelo menos 4 caracteres.' });
      return;
    }

    if (targetRole === 'admin' && envAdminPasscode()) {
      res.status(400).json({
        error: 'A senha do Administrador é gerenciada por variável de ambiente (ADMIN_PASSCODE).',
      });
      return;
    }
    if (targetRole === 'manobrista' && envManobristaPasscode()) {
      res.status(400).json({
        error: 'A senha do Manobrista é gerenciada por variável de ambiente (MANOBRISTA_PASSCODE).',
      });
      return;
    }

    const newHash = await hashPassword(newPassword);
    if (targetRole === 'admin') {
      store.auth.adminHash = newHash;
    } else {
      store.auth.manobristaHash = newHash;
    }
    saveStore(store);
    res.json({ ok: true });
  }
);

// ---- Plates endpoints ----

app.get('/api/plates', requireAuth, (_req, res) => {
  const summary = computeSummary(store.records);
  res.json({
    plates: [...store.plates].sort(),
    lastKmByPlate: summary.lastKmByPlate,
  });
});

app.post('/api/plates', requireAuth, requireAdmin, (req, res) => {
  const raw = typeof req.body?.plate === 'string' ? req.body.plate : '';
  const plate = normalizePlate(raw);
  if (!isValidPlate(plate)) {
    res.status(400).json({ error: 'Placa inválida. Use o formato ABC1234 ou ABC1D23.' });
    return;
  }
  if (store.plates.includes(plate)) {
    res.status(409).json({ error: 'Esta placa já está cadastrada.' });
    return;
  }
  store.plates.push(plate);
  store.plates.sort();
  saveStore(store);
  const sortedPlates = [...store.plates].sort();
  res.status(201).json({ plate, plates: sortedPlates });
});

app.delete('/api/plates/:plate', requireAuth, requireAdmin, (req, res) => {
  const plate = normalizePlate(String(req.params.plate || ''));
  const idx = store.plates.indexOf(plate);
  if (idx === -1) {
    res.status(404).json({ error: 'Placa não encontrada.' });
    return;
  }
  store.plates.splice(idx, 1);
  saveStore(store);
  const sortedPlates = [...store.plates].sort();
  res.json({ ok: true, plates: sortedPlates });
});

// ---- OCR endpoint ----

app.post('/api/ocr', requireAuth, async (req, res) => {
  const kindRaw = req.body?.kind;
  const kind: 'odometer' | 'liters' | null =
    kindRaw === 'odometer' || kindRaw === 'liters' ? kindRaw : null;

  if (!kind) {
    res.status(400).json({ error: 'Tipo de leitura inválido.' });
    return;
  }

  const parsedImage = parseDataUrlImage(req.body?.image);
  if (!parsedImage) {
    res.status(400).json({
      error: 'Imagem inválida ou muito grande. Envie uma foto JPG, PNG ou WebP (máx. 6 MB).',
    });
    return;
  }

  try {
    const reading = await analyzeMeterPhoto(
      parsedImage.buffer.toString('base64'),
      parsedImage.mimeType,
      kind
    );
    res.json({ reading });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Falha ao ler os números da foto.';
    res.status(502).json({ error: msg });
  }
});

// ---- Records endpoints ----

app.get('/api/records', requireAuth, (req: AuthenticatedRequest, res) => {
  const summary = computeSummary(store.records);
  const allSorted = [...store.records].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  // Admins see full history; manobristas see the latest 25 shift records to check/print
  const visible = req.user?.role === 'admin' ? allSorted : allSorted.slice(0, 25);

  res.json({
    records: visible.map(toPublicRecord),
    summary,
  });
});

app.get('/api/records/:id/photo/:kind', requireAuth, (req, res) => {
  const id = String(req.params.id || '');
  const kind = String(req.params.kind || '');
  const record = store.records.find((r) => r.id === id);
  if (!record) {
    res.status(404).json({ error: 'Registro não encontrado.' });
    return;
  }

  const file =
    kind === 'km'
      ? record.kmPhotoFile
      : kind === 'liters'
        ? record.litersPhotoFile
        : kind === 'plate'
          ? (record.platePhotoFile ?? null)
          : null;
  const mime =
    kind === 'km'
      ? record.kmPhotoMime
      : kind === 'liters'
        ? record.litersPhotoMime
        : kind === 'plate'
          ? (record.platePhotoMime ?? null)
          : null;

  if (!file || !mime) {
    res.status(404).json({ error: 'Foto não disponível para este registro.' });
    return;
  }

  const fullPath = resolveUploadPath(file);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Arquivo de imagem não encontrado.' });
    return;
  }

  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(fullPath);
});

app.post('/api/records', requireAuth, (req: AuthenticatedRequest, res) => {
  const body = req.body ?? {};
  const plate = normalizePlate(typeof body.plate === 'string' ? body.plate : '');
  const driverName =
    typeof body.driverName === 'string' ? body.driverName.trim().slice(0, 80) : '';
  const observation =
    typeof body.observation === 'string' ? body.observation.trim().slice(0, 300) : '';

  const startTimeRaw = typeof body.startTime === 'string' ? body.startTime.trim() : '';
  const endTimeRaw = typeof body.endTime === 'string' ? body.endTime.trim() : '';
  const startTime = isValidTimeString(startTimeRaw) ? startTimeRaw : null;
  const endTime = isValidTimeString(endTimeRaw) ? endTimeRaw : null;

  const kmTyped =
    typeof body.kmTyped === 'number' && Number.isFinite(body.kmTyped)
      ? Math.round(body.kmTyped)
      : NaN;
  const litersTyped =
    typeof body.litersTyped === 'number' && Number.isFinite(body.litersTyped)
      ? Number(body.litersTyped.toFixed(2))
      : NaN;

  if (!isValidPlate(plate)) {
    res.status(400).json({ error: 'Selecione uma placa válida.' });
    return;
  }
  if (driverName.length < 2) {
    res.status(400).json({ error: 'Informe o nome do motorista.' });
    return;
  }
  if (!startTime) {
    res.status(400).json({ error: 'Informe a hora de início do abastecimento.' });
    return;
  }
  if (!endTime) {
    res.status(400).json({ error: 'Informe a hora final do abastecimento.' });
    return;
  }
  if (!Number.isFinite(kmTyped) || kmTyped < 0 || kmTyped > 9_999_999) {
    res.status(400).json({ error: 'Informe uma quilometragem (KM) válida.' });
    return;
  }
  if (!Number.isFinite(litersTyped) || litersTyped <= 0 || litersTyped > 5000) {
    res.status(400).json({ error: 'Informe uma litragem válida.' });
    return;
  }

  const kmPhotoParsed = parseDataUrlImage(body.kmPhoto);
  const litersPhotoParsed = parseDataUrlImage(body.litersPhoto);
  const platePhotoParsed = parseDataUrlImage(body.platePhoto);

  if (!platePhotoParsed) {
    res.status(400).json({ error: 'Anexe ou tire a foto da placa do veículo.' });
    return;
  }
  if (!kmPhotoParsed) {
    res.status(400).json({ error: 'Anexe ou tire a foto do KM (hodômetro).' });
    return;
  }
  if (!litersPhotoParsed) {
    res.status(400).json({ error: 'Anexe ou tire a foto da litragem (bomba).' });
    return;
  }

  const kmDetected =
    typeof body.kmOcr?.detectedValue === 'number' &&
    Number.isFinite(body.kmOcr.detectedValue)
      ? Math.round(body.kmOcr.detectedValue)
      : null;
  const litersDetected =
    typeof body.litersOcr?.detectedValue === 'number' &&
    Number.isFinite(body.litersOcr.detectedValue)
      ? Number(body.litersOcr.detectedValue.toFixed(2))
      : null;

  const kmRawText =
    typeof body.kmOcr?.rawText === 'string' ? body.kmOcr.rawText.slice(0, 80) : '';
  const kmConfidence = sanitizeConfidence(body.kmOcr?.confidence);
  const kmNotes =
    typeof body.kmOcr?.notes === 'string' ? body.kmOcr.notes.slice(0, 160) : '';

  const litersRawText =
    typeof body.litersOcr?.rawText === 'string'
      ? body.litersOcr.rawText.slice(0, 80)
      : '';
  const litersConfidence = sanitizeConfidence(body.litersOcr?.confidence);
  const litersNotes =
    typeof body.litersOcr?.notes === 'string' ? body.litersOcr.notes.slice(0, 160) : '';

  // Find latest KM for this plate
  const previousForPlate = store.records
    .filter((r) => r.plate === plate)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
  const previousKm = previousForPlate ? previousForPlate.kmTyped : null;
  const kmBelowPrevious = previousKm !== null && kmTyped < previousKm;

  // Authoritative comparison on the server
  const kmComp = compareKm(kmTyped, kmDetected, true);
  const litersComp = compareLiters(litersTyped, litersDetected, true);
  const overallStatus = computeOverallStatus(
    kmComp.status,
    litersComp.status,
    kmBelowPrevious
  );

  let kmSaved: { file: string; mime: string } | null = null;
  let litersSaved: { file: string; mime: string } | null = null;
  let plateSaved: { file: string; mime: string } | null = null;
  try {
    plateSaved = savePhotoFile(platePhotoParsed);
    kmSaved = savePhotoFile(kmPhotoParsed);
    litersSaved = savePhotoFile(litersPhotoParsed);

    store.sequence += 1;
    const code = `AB-${String(store.sequence).padStart(4, '0')}`;
    const stored: StoredRecord = {
      id: crypto.randomUUID(),
      code,
      createdAt: new Date().toISOString(),
      plate,
      driverName,
      operatorName: req.user?.name || 'Operador',
      operatorRole: req.user?.role || 'manobrista',
      startTime,
      endTime,
      kmTyped,
      kmDetected,
      kmRawText,
      kmConfidence,
      kmNotes,
      kmDiff: kmComp.diff,
      kmStatus: kmComp.status,
      litersTyped,
      litersDetected,
      litersRawText,
      litersConfidence,
      litersNotes,
      litersDiff: litersComp.diff,
      litersStatus: litersComp.status,
      previousKm,
      kmBelowPrevious,
      overallStatus,
      observation,
      hasKmPhoto: true,
      hasLitersPhoto: true,
      hasPlatePhoto: true,
      kmPhotoFile: kmSaved.file,
      kmPhotoMime: kmSaved.mime,
      litersPhotoFile: litersSaved.file,
      litersPhotoMime: litersSaved.mime,
      platePhotoFile: plateSaved.file,
      platePhotoMime: plateSaved.mime,
    };

    store.records.push(stored);
    if (!store.plates.includes(plate)) {
      store.plates.push(plate);
      store.plates.sort();
    }
    saveStore(store);

    const publicRecord = toPublicRecord(stored);
    const summary = computeSummary(store.records);

    res.status(201).json({
      record: publicRecord,
      summary,
    });
  } catch {
    if (plateSaved) removePhotoFile(plateSaved.file);
    if (kmSaved) removePhotoFile(kmSaved.file);
    if (litersSaved) removePhotoFile(litersSaved.file);
    res.status(500).json({ error: 'Erro ao salvar o abastecimento. Tente novamente.' });
  }
});

app.delete(
  '/api/records/:id',
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id || '');
    const idx = store.records.findIndex((r) => r.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Registro não encontrado.' });
      return;
    }
    const [removed] = store.records.splice(idx, 1);
    removePhotoFile(removed.kmPhotoFile);
    removePhotoFile(removed.litersPhotoFile);
    removePhotoFile(removed.platePhotoFile ?? null);
    saveStore(store);

    const summary = computeSummary(store.records);
    res.json({ ok: true, summary });
  }
);

// ---------- WhatsApp Group API integration (Evolution API / Z-API) ----------

type WhatsAppProvider = 'evolution' | 'zapi';

interface WhatsAppConfig {
  provider: WhatsAppProvider;
  groupId: string;
  evolutionUrl?: string;
  evolutionInstance?: string;
  evolutionApiKey?: string;
  zapiInstanceId?: string;
  zapiToken?: string;
  zapiClientToken?: string;
}

const MAX_RECEIPT_PNG_BYTES = 10 * 1024 * 1024;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function normalizeExternalBaseUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function getWhatsAppConfig(): WhatsAppConfig | null {
  const groupId = (process.env.WHATSAPP_GROUP_ID || '').trim();
  const explicitProvider = (process.env.WHATSAPP_PROVIDER || '').trim().toLowerCase();

  const evolutionUrlRaw = (process.env.EVOLUTION_API_URL || '').trim();
  const evolutionInstance = (process.env.EVOLUTION_INSTANCE || '').trim();
  const evolutionApiKey = (process.env.EVOLUTION_API_KEY || '').trim();
  const hasEvolution = Boolean(
    groupId && evolutionUrlRaw && evolutionInstance && evolutionApiKey
  );

  const zapiInstanceId = (process.env.ZAPI_INSTANCE_ID || '').trim();
  const zapiToken = (process.env.ZAPI_TOKEN || '').trim();
  const zapiClientToken = (process.env.ZAPI_CLIENT_TOKEN || '').trim();
  const hasZapi = Boolean(groupId && zapiInstanceId && zapiToken);

  if (explicitProvider === 'evolution' || (!explicitProvider && hasEvolution)) {
    const evolutionUrl = normalizeExternalBaseUrl(evolutionUrlRaw);
    if (!hasEvolution || !evolutionUrl) return null;
    return {
      provider: 'evolution',
      groupId,
      evolutionUrl,
      evolutionInstance,
      evolutionApiKey,
    };
  }

  if (explicitProvider === 'zapi' || (!explicitProvider && hasZapi)) {
    if (!hasZapi) return null;
    return {
      provider: 'zapi',
      groupId,
      zapiInstanceId,
      zapiToken,
      zapiClientToken,
    };
  }

  return null;
}

function buildRecordWhatsAppCaption(record: FuelRecord): string {
  const lines: string[] = [
    `Motorista: ${record.driverName}`,
    `Km: ${formatKm(record.kmTyped)}`,
    `Litragem: ${formatLiters(record.litersTyped)}`,
    `Placa: ${formatPlateDisplay(record.plate)}`,
  ];
  if (record.startTime) {
    lines.push(`Início: ${record.startTime}`);
  }
  if (record.endTime) {
    lines.push(`Final: ${record.endTime}`);
  }
  return lines.join('\n');
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendViaEvolutionApi(
  config: WhatsAppConfig,
  base64Png: string,
  filename: string,
  descriptionText: string
): Promise<void> {
  const instance = encodeURIComponent(config.evolutionInstance || '');
  const baseUrl = config.evolutionUrl || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: config.evolutionApiKey || '',
  };

  // 1. Print first (image only, no caption)
  const mediaRes = await fetch(`${baseUrl}/message/sendMedia/${instance}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      number: config.groupId,
      mediatype: 'image',
      mimetype: 'image/png',
      media: base64Png,
      fileName: filename,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!mediaRes.ok) {
    throw new Error(`Falha ao enviar print pela Evolution API (${mediaRes.status}).`);
  }

  // Brief gap so WhatsApp consistently orders print before description
  await delayMs(350);

  // 2. Description immediately after
  const textRes = await fetch(`${baseUrl}/message/sendText/${instance}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      number: config.groupId,
      text: descriptionText,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!textRes.ok) {
    throw new Error(`Print enviado, mas falhou ao enviar a descrição (${textRes.status}).`);
  }
}

async function sendViaZApi(
  config: WhatsAppConfig,
  imageDataUrl: string,
  descriptionText: string
): Promise<void> {
  const instanceId = encodeURIComponent(config.zapiInstanceId || '');
  const token = encodeURIComponent(config.zapiToken || '');
  const baseUrl = `https://api.z-api.io/instances/${instanceId}/token/${token}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.zapiClientToken) {
    headers['Client-Token'] = config.zapiClientToken;
  }

  // 1. Print first (image only, no caption)
  const mediaRes = await fetch(`${baseUrl}/send-image`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      phone: config.groupId,
      image: imageDataUrl,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!mediaRes.ok) {
    throw new Error(`Falha ao enviar print pela Z-API (${mediaRes.status}).`);
  }

  // Brief gap so WhatsApp consistently orders print before description
  await delayMs(350);

  // 2. Description immediately after
  const textRes = await fetch(`${baseUrl}/send-text`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      phone: config.groupId,
      message: descriptionText,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!textRes.ok) {
    throw new Error(`Print enviado, mas falhou ao enviar a descrição (${textRes.status}).`);
  }
}

app.get('/api/whatsapp/status', requireAuth, (_req, res) => {
  const config = getWhatsAppConfig();
  res.json({
    configured: Boolean(config),
    provider: config ? config.provider : null,
  });
});

app.post('/api/whatsapp/send', requireAuth, async (req, res) => {
  const config = getWhatsAppConfig();
  if (!config) {
    res.status(503).json({
      error:
        'Envio automático não configurado no servidor. Configure WHATSAPP_GROUP_ID e Evolution API ou Z-API em Settings → Secrets.',
    });
    return;
  }

  const recordId = typeof req.body?.recordId === 'string' ? req.body.recordId.trim() : '';
  const imageDataUrl =
    typeof req.body?.imageDataUrl === 'string' ? req.body.imageDataUrl.trim() : '';

  const record = store.records.find((r) => r.id === recordId);
  if (!record) {
    res.status(404).json({ error: 'Registro não encontrado.' });
    return;
  }

  const pngPrefix = 'data:image/png;base64,';
  if (!imageDataUrl.startsWith(pngPrefix)) {
    res.status(400).json({ error: 'Imagem do comprovante inválida (PNG obrigatório).' });
    return;
  }

  const base64Png = imageDataUrl.slice(pngPrefix.length);
  if (!base64Png || !/^[A-Za-z0-9+/=]+$/.test(base64Png)) {
    res.status(400).json({ error: 'Conteúdo da imagem inválido.' });
    return;
  }
  const estimatedBytes = Math.floor((base64Png.length * 3) / 4);
  if (estimatedBytes > MAX_RECEIPT_PNG_BYTES) {
    res.status(413).json({ error: 'Imagem do comprovante excede o limite de 10 MB.' });
    return;
  }

  const descriptionText = buildRecordWhatsAppCaption(record);
  const safeFilename = `abastecimento-${record.code}-${normalizePlate(record.plate)}.png`;

  try {
    if (config.provider === 'evolution') {
      await sendViaEvolutionApi(config, base64Png, safeFilename, descriptionText);
    } else {
      await sendViaZApi(config, imageDataUrl, descriptionText);
    }
    res.json({ ok: true, provider: config.provider });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Erro ao enviar para o grupo do WhatsApp.';
    res.status(502).json({ error: message });
  }
});

// Catch unknown API routes cleanly
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Rota não encontrada.' });
});

// ---------- Frontend serving (Vite in dev, dist in prod) ----------

async function startServer(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (isProd && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PostoControle rodando em http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Erro ao iniciar servidor:', err);
  process.exit(1);
});
