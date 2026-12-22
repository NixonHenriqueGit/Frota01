# Security Specification — PostoControle Firestore Rules

## 1. Data Invariants
1. **Default-Deny Baseline**: Every path not explicitly matched is denied for both read and write.
2. **Verified Identity**: All reads and writes require a signed-in Firebase user with `request.auth.token.email_verified == true`.
3. **Admin RBAC Without Custom Claims**: Only the bootstrapped verified admin email (`nixon.a.a100.NH@gmail.com`) or a user with an existing `/admins/{uid}` document can administer global fleet data.
4. **Master Plate Reference**: Creating a `/records/{recordId}` document requires `exists(/databases/$(database)/documents/plates/$(incoming().plate))` so orphaned records cannot be created for unknown plates.
5. **Strict Schema & No Shadow Fields**: Every `create` verifies `keys().hasAll(...)` and `keys().hasOnly(...)`; every `update` starts with the entity validator and restricts mutations with `incoming().diff(existing()).affectedKeys().hasOnly(...)`.
6. **Temporal & Ownership Integrity**: `createdAt == request.time` on create, `updatedAt == request.time` on create and update, `ownerId == request.auth.uid` on create, and `ownerId` + `createdAt` + `id` + `code` are immutable on update.
7. **No Blanket List Scraping**: `allow list` checks `isAdmin()` or `resource.data.ownerId == request.auth.uid` directly in the rule.
8. **Bounded Sizes & Zero Blobs**: Every string field enforces `.size() <= MAX`; no base64 images or unbounded arrays are permitted in Firestore.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated read on `/records`**: No `request.auth` → DENIED.
2. **Unverified admin email spoofing**: `email: "nixon.a.a100.NH@gmail.com"`, `email_verified: false` writing `/admins/{uid}` → DENIED.
3. **Self-assigned admin escalation**: Non-admin verified user creating `/admins/{otherUid}` or `/admins/{ownUid}` → DENIED.
4. **Shadow field injection on `/plates`**: Valid plate fields plus `isVerified: true` → DENIED.
5. **Poisoned document ID**: Creating `/plates/invalid..$$id` or 200-char ID → DENIED.
6. **Invalid plate format**: Creating `/plates/1234567` with `plate: "1234567"` → DENIED.
7. **Orphaned fuel record**: Creating `/records/{id}` referencing a `plate` that does not exist in `/plates` → DENIED.
8. **Owner ID spoofing**: Creating `/records/{id}` with `ownerId: "someone-else"` != `request.auth.uid` → DENIED.
9. **Client-forged timestamp**: Creating `/records/{id}` with `createdAt: "2020-01-01T00:00:00Z"` != `request.time` → DENIED.
10. **Value poisoning on update**: Updating `/records/{id}` setting `observation` to a 2,000-character string or `kmTyped` to a string → DENIED.
11. **Immutable field tampering**: Updating `/records/{id}` changing `createdAt`, `ownerId`, `id`, or `code` → DENIED.
12. **Blanket non-owner list query**: Non-admin user attempting to list `/records` without scoping to `ownerId == request.auth.uid` → DENIED.
