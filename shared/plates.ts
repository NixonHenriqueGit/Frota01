export const DEFAULT_PLATES: string[] = [
  'NPR2601',
  'OXO0532',
  'OXO0542',
  'OXO0552',
  'OXO0782',
  'QFG1259',
  'QSK7D92',
  'RLR8G79',
  'RLT5J44',
  'RLT5J54',
  'RLU3F59',
  'RLU4H49',
  'RLW0C17',
  'SLB3J76',
  'SLB4A26',
  'SLB4A56',
  'TOU7F39',
  'TOZ8B20',
  'TOZ8B50',
];

/** Mercosul plates have a letter in index 4 (e.g., QSK7D92). Classic plates have a digit (e.g., NPR2601). */
export function isMercosulPlate(plate: string): boolean {
  const clean = plate.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{3}[0-9][A-Z][0-9]{2}$/.test(clean);
}

export function normalizePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
}

export function formatPlateDisplay(plate: string): string {
  const clean = normalizePlate(plate);
  if (clean.length === 7 && !isMercosulPlate(clean)) {
    return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  }
  return clean;
}

export function isValidPlate(plate: string): boolean {
  const clean = normalizePlate(plate);
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(clean);
}
