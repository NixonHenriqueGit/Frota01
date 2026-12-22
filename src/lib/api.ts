import type {
  AuthStatusResponse,
  AuthUser,
  FuelRecord,
  OcrReading,
  RecordsSummary,
  UserRole,
} from '../types.ts';
import { analyzePhotoInBrowser } from './clientOcr.ts';
import {
  localAddPlate,
  localAnalyzePhoto,
  localChangeRolePassword,
  localCreateRecord,
  localDeletePlate,
  localDeleteRecord,
  localFetchAuthStatus,
  localFetchPlates,
  localFetchProtectedPhotoDataUrl,
  localFetchRecords,
  localFetchWhatsAppStatus,
  localLoginWithPassword,
  localRestoreSession,
  localSendReceiptToWhatsApp,
  localSetSessionToken,
  localSetupInitialPasswords,
} from './localBackend.ts';

let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
  localSetSessionToken(token);
}

export function restoreSession(): { token: string; user: AuthUser } | null {
  const restored = localRestoreSession();
  if (restored) {
    authToken = restored.token;
    return restored;
  }
  authToken = null;
  return null;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return localFetchAuthStatus();
}

export function setupInitialPasswords(payload: {
  adminName: string;
  adminPassword: string;
}): Promise<{ token: string; user: AuthUser }> {
  return localSetupInitialPasswords(payload);
}

export function loginWithPassword(payload: {
  role: UserRole;
  name: string;
  password?: string;
}): Promise<{ token: string; user: AuthUser }> {
  return localLoginWithPassword(payload);
}

export function changeRolePassword(payload: {
  targetRole: UserRole;
  newPassword: string;
}): Promise<{ ok: boolean }> {
  return localChangeRolePassword(payload);
}

export function fetchPlates(): Promise<{
  plates: string[];
  lastKmByPlate: Record<string, number>;
}> {
  return localFetchPlates();
}

export function addPlate(plate: string): Promise<{ plate: string; plates: string[] }> {
  return localAddPlate(plate);
}

export function deletePlate(plate: string): Promise<{ ok: boolean; plates: string[] }> {
  return localDeletePlate(plate);
}

export async function analyzePhoto(
  imageDataUrl: string,
  kind: 'odometer' | 'liters'
): Promise<{ reading: OcrReading }> {
  try {
    const reading = await analyzePhotoInBrowser(imageDataUrl, kind);
    return { reading };
  } catch {
    return localAnalyzePhoto();
  }
}

export function fetchRecords(): Promise<{
  records: FuelRecord[];
  summary: RecordsSummary;
}> {
  return localFetchRecords();
}

export function createRecord(payload: {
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
  return localCreateRecord(payload);
}

export function deleteRecord(id: string): Promise<{
  ok: boolean;
  summary: RecordsSummary;
}> {
  return localDeleteRecord(id);
}

export function fetchProtectedPhotoDataUrl(
  recordId: string,
  kind: 'km' | 'liters' | 'plate'
): Promise<string | null> {
  return localFetchProtectedPhotoDataUrl(recordId, kind);
}

export function fetchWhatsAppStatus(): Promise<{
  configured: boolean;
  provider: 'evolution' | 'zapi' | null;
}> {
  return localFetchWhatsAppStatus();
}

export function sendReceiptToWhatsApp(_payload: {
  recordId: string;
  imageDataUrl: string;
}): Promise<{ ok: boolean; provider: 'evolution' | 'zapi' }> {
  return localSendReceiptToWhatsApp();
}
