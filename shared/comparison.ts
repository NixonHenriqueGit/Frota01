import type { FieldMatchStatus, OverallStatus } from '../src/types.ts';

export const LITERS_TOLERANCE = 0.05;
export const KM_TOLERANCE = 0;

export function compareKm(
  typed: number | null,
  detected: number | null,
  hasPhoto: boolean
): { status: FieldMatchStatus; diff: number | null } {
  if (typed === null || !Number.isFinite(typed)) {
    return { status: 'pending', diff: null };
  }
  if (!hasPhoto) {
    return { status: 'pending', diff: null };
  }
  if (detected === null || !Number.isFinite(detected)) {
    return { status: 'unreadable', diff: null };
  }
  const diff = Math.round(typed - detected);
  const status: FieldMatchStatus = Math.abs(diff) <= KM_TOLERANCE ? 'match' : 'mismatch';
  return { status, diff };
}

export function compareLiters(
  typed: number | null,
  detected: number | null,
  hasPhoto: boolean
): { status: FieldMatchStatus; diff: number | null } {
  if (typed === null || !Number.isFinite(typed)) {
    return { status: 'pending', diff: null };
  }
  if (!hasPhoto) {
    return { status: 'pending', diff: null };
  }
  if (detected === null || !Number.isFinite(detected)) {
    return { status: 'unreadable', diff: null };
  }
  const diff = Number((typed - detected).toFixed(2));
  const status: FieldMatchStatus = Math.abs(diff) <= LITERS_TOLERANCE ? 'match' : 'mismatch';
  return { status, diff };
}

export function computeOverallStatus(
  kmStatus: FieldMatchStatus,
  litersStatus: FieldMatchStatus,
  kmBelowPrevious: boolean
): OverallStatus {
  if (kmStatus === 'mismatch' || litersStatus === 'mismatch' || kmBelowPrevious) {
    return 'divergente';
  }
  if (kmStatus === 'match' && litersStatus === 'match') {
    return 'conferido';
  }
  return 'revisao';
}

export function parseLocaleNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  // Handle Brazilian formatting like "1.234,56" or "1234,56" or "45.67"
  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function parseIntegerKm(raw: string): number | null {
  const digitsOnly = raw.replace(/\D/g, '');
  if (!digitsOnly) return null;
  const parsed = Number.parseInt(digitsOnly, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function formatKm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value).toLocaleString('pt-BR')} km`;
}

export function formatLiters(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`;
}

export function isValidTimeString(raw: unknown): raw is string {
  return typeof raw === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

export function formatDuration(startTime: string | null | undefined, endTime: string | null | undefined): string {
  if (!isValidTimeString(startTime) || !isValidTimeString(endTime)) return '';
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  let diff = eh * 60 + em - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  if (diff === 0) return '0 min';
  const hours = Math.floor(diff / 60);
  const mins = diff % 60;
  if (hours === 0) return `${mins} min`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}min`;
}

export function currentTimeHHMM(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

