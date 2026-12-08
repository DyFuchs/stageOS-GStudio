# STAGE//OS Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants

1. **Strict Account Ownership & PII Isolation**: A `/users/{userId}` document contains PII (`email`, `displayName`, `photoURL`) and may only be read, created, updated, or deleted by the authenticated, email-verified user whose `request.auth.uid == userId`. No blanket `allow read` or `allow list` on `/users` is permitted.
2. **Master Gate for Private Projects & Shared Refs**: `/users/{userId}/projects/{projectId}` and `/users/{userId}/sharedRefs/{projectId}` require `userId == request.auth.uid` and parent `/users/{userId}` existence. Non-owner `sharedRefs` creation also requires proven membership in `/sharedProjects/{projectId}/members/{uid}`.
3. **Master Gate & RBAC for Shared Projects**:
   - `/sharedProjects/{projectId}` has `allow list: if false` (no global enumeration).
   - `allow get` requires verified membership (`exists(/databases/$(database)/documents/sharedProjects/$(projectId)/members/$(request.auth.uid))`) or ownership.
   - `allow update` requires ownership or `'editor'` role in `members/{uid}` (`'viewer'` members are strictly read-only on project payloads).
   - `allow delete` is restricted strictly to `existing().ownerId == request.auth.uid`.
4. **Zero-Trust Invite Acceptance (No Role Escalation)**:
   - Creating a non-owner `/sharedProjects/{projectId}/members/{memberUid}` document requires `memberUid == request.auth.uid`, `role in ['editor', 'viewer']`, and a live `get()` check proving `/projectInvites/{inviteId}` exists, has `status == 'pending'`, includes `projectId` in `projectIds`, matches `role` and `ownerId`, and matches `request.auth.token.email` (unless `inviteeEmail == ''` for an unguessable link invite).
   - A member can NEVER self-promote to `'owner'` or `'editor'` when invited as `'viewer'`, nor accept a `'revoked'` invite, nor accept an invite addressed to another email.
5. **Presence Anti-Spoofing**: `/sharedProjects/{projectId}/presence/{sessionId}` requires shared project membership, enforces `incoming().uid == request.auth.uid` (immutable on update), `incoming().sessionId == sessionId`, bounded cursor coordinates (`-1..2`), bounded strings (`targetId <= 160`, `selectionText <= 64`), and `updatedAt == request.time`.
6. **Immutable Identity & Server Timestamps**: `id`, `uid`, `ownerId`, `createdAt`, `joinedAt` are immutable after create; `updatedAt == request.time` on every write.
7. **Volumetric & Structural Bounds**: All document IDs match `^[a-zA-Z0-9_\-]+$` (`1..128`), `projectInvites.projectIds` is bounded to `1..20` entries, and `hasOnly` / `affectedKeys().hasOnly(...)` blocks all shadow fields (`isAdmin`, `role` tampering, etc.).
8. **Scoped Invite Queries**: `allow list` on `/projectInvites` strictly requires `resource.data.ownerId == request.auth.uid || resource.data.inviteeEmail == request.auth.token.email` — open link invites (`inviteeEmail == ''`) cannot be enumerated via list queries.

## 2. Adversarial Payloads Matrix

| # | Attack Vector | Target Path | Malicious Payload / Context | Expected Result |
|---|---|---|---|---|
| 1 | Unauthenticated Read | `/users/u1` | `auth: null`, GET | `PERMISSION_DENIED` |
| 2 | Cross-User PII Read | `/users/victim` | `auth: { uid: "attacker", email_verified: true }`, GET | `PERMISSION_DENIED` |
| 3 | Unverified Email Write | `/users/u1` | `auth: { uid: "u1", email_verified: false }`, CREATE | `PERMISSION_DENIED` |
| 4 | Shadow / Privilege Escalation Field | `/users/u1` | `{ uid: "u1", ..., isAdmin: true, role: "admin" }` | `PERMISSION_DENIED` |
| 5 | Identity Spoofing on Profile | `/users/u1` | `auth.uid = "u1"`, `{ uid: "u2", ... }` | `PERMISSION_DENIED` |
| 6 | Client Timestamp Forgery | `/users/u1` | `{ ..., createdAt: "2020-01-01" }` | `PERMISSION_DENIED` |
| 7 | Path Variable / ID Poisoning | `/users/u1/projects/bad$id..hack` | CREATE with invalid characters or >128 char ID | `PERMISSION_DENIED` |
| 8 | Orphaned Project (Missing Parent User) | `/users/u1/projects/p1` | CREATE when `/users/u1` does not exist | `PERMISSION_DENIED` |
| 9 | Cross-User Project Write / Owner Spoof | `/users/u1/projects/p1` | `auth.uid = "u1"`, `{ id: "p1", ownerId: "u2", ... }` | `PERMISSION_DENIED` |
| 10 | Immutable Field Tampering on Update | `/users/u1/projects/p1` | UPDATE changing `ownerId`, `id`, or `createdAt` | `PERMISSION_DENIED` |
| 11 | Volumetric String Poisoning | `/users/u1/projects/p1` | `{ ..., name: "A".repeat(200) }` | `PERMISSION_DENIED` |
| 12 | Value Poisoning on Allowed Update Key | `/users/u1/projects/p1` | UPDATE `{ rev: "bad", payload: "bad" }` | `PERMISSION_DENIED` |
| 13 | Non-Member Shared Project Read/Write | `/sharedProjects/p1` | `auth: { uid: "outsider" }`, no member doc | `PERMISSION_DENIED` |
| 14 | Viewer Escalation to Project Write | `/sharedProjects/p1` | Member with `role: "viewer"` attempts UPDATE | `PERMISSION_DENIED` |
| 15 | Forged Invite Role Escalation | `/sharedProjects/p1/members/u2` | Invite has `role: "viewer"`, user creates member with `role: "editor"` or `"owner"` | `PERMISSION_DENIED` |
| 16 | Wrong-Email or Revoked Invite Acceptance | `/sharedProjects/p1/members/u3` | Invite addressed to `alice@x.com` or `status: "revoked"` | `PERMISSION_DENIED` |
| 17 | Presence Impersonation | `/sharedProjects/p1/presence/sess1` | Member `u2` writes `{ uid: "u1", ... }` | `PERMISSION_DENIED` |
| 18 | Unbounded Multi-Project Invite | `/projectInvites/inv1` | `projectIds` has 0 or 25 entries (>20 cap) | `PERMISSION_DENIED` |
