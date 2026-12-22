/**
 * Security Rules Specification Verification Matrix (Dirty Dozen)
 * Run against the Firestore Emulator with @firebase/rules-unit-testing when configured locally.
 */
export interface DirtyCase {
  id: number;
  name: string;
  collection: 'admins' | 'plates' | 'records';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  reason: string;
}

export const DIRTY_DOZEN_CASES: DirtyCase[] = [
  {
    id: 1,
    name: 'Unauthenticated read on /records',
    collection: 'records',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    reason: 'request.auth is null.',
  },
  {
    id: 2,
    name: 'Unverified email spoofing on /admins',
    collection: 'admins',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'request.auth.token.email_verified must be true.',
  },
  {
    id: 3,
    name: 'Self-assigned admin escalation by non-bootstrapped user',
    collection: 'admins',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'isBootstrappedAdmin() rejects non-admin emails.',
  },
  {
    id: 4,
    name: 'Shadow field injection (isVerified: true) on /plates',
    collection: 'plates',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'keys().hasOnly() rejects undeclared fields.',
  },
  {
    id: 5,
    name: 'Poisoned document ID with invalid characters or > 128 chars',
    collection: 'plates',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'isValidId() enforces length <= 128 and alphanumeric/_/- regex.',
  },
  {
    id: 6,
    name: 'Invalid plate format on /plates',
    collection: 'plates',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'isValidPlateStr() requires Brazilian Mercosul or classic 7-char pattern.',
  },
  {
    id: 7,
    name: 'Orphaned fuel record referencing missing plate',
    collection: 'records',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'exists(/databases/$(database)/documents/plates/$(incoming().plate)) fails.',
  },
  {
    id: 8,
    name: 'Owner ID spoofing on /records create',
    collection: 'records',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'incoming().ownerId must strictly equal request.auth.uid.',
  },
  {
    id: 9,
    name: 'Client-forged createdAt timestamp on /records create',
    collection: 'records',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'incoming().createdAt must equal server request.time.',
  },
  {
    id: 10,
    name: 'Value poisoning on update (oversized observation or wrong kmTyped type)',
    collection: 'records',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'isValidFuelRecord() wraps the entire update rule and enforces types/sizes.',
  },
  {
    id: 11,
    name: 'Tampering with immutable fields (id, code, plate, ownerId, createdAt)',
    collection: 'records',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'Immutable fields are pinned to existing() and excluded from affectedKeys().hasOnly().',
  },
  {
    id: 12,
    name: 'Blanket list query by non-admin user without ownerId filter',
    collection: 'records',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    reason: 'allow list requires isAdmin() || resource.data.ownerId == request.auth.uid.',
  },
];
