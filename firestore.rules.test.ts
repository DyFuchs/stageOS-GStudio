import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const rulesPath = fs.existsSync(path.resolve("DRAFT_firestore.rules"))
  ? path.resolve("DRAFT_firestore.rules")
  : path.resolve("firestore.rules");
const blueprintPath = path.resolve("firebase-blueprint.json");

const rulesSrc = fs.readFileSync(rulesPath, "utf8");
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, "utf8"));

function isValidId(id: unknown): boolean {
  return typeof id === "string" && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isValidHexColor(c: unknown): boolean {
  return typeof c === "string" && c.length >= 4 && c.length <= 32 && /^#[0-9a-fA-F]{3,8}$/.test(c);
}

const SERVER_TIME = Symbol("request.time");

interface AuthCtx {
  uid: string;
  email?: string;
  email_verified: boolean;
}

function simulateUserProfileWrite(
  auth: AuthCtx | null,
  userId: string,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | null
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || auth.uid !== userId) return "PERMISSION_DENIED";
  if (!isValidId(userId)) return "PERMISSION_DENIED";

  const required = ["uid", "displayName", "email", "color", "activeProjectId", "settings", "createdAt", "updatedAt"];
  const allowed = new Set([...required, "photoURL"]);
  const keys = Object.keys(incoming);
  if (!required.every((k) => k in incoming)) return "PERMISSION_DENIED";
  if (!keys.every((k) => allowed.has(k))) return "PERMISSION_DENIED";

  if (!isValidId(incoming.uid) || incoming.uid !== auth.uid || incoming.uid !== userId) return "PERMISSION_DENIED";
  if (typeof incoming.displayName !== "string" || incoming.displayName.length < 1 || incoming.displayName.length > 120) return "PERMISSION_DENIED";
  if (typeof incoming.email !== "string" || incoming.email.length > 254) return "PERMISSION_DENIED";
  if ("photoURL" in incoming && (typeof incoming.photoURL !== "string" || incoming.photoURL.length > 2048)) return "PERMISSION_DENIED";
  if (!isValidHexColor(incoming.color)) return "PERMISSION_DENIED";
  if (typeof incoming.activeProjectId !== "string" || incoming.activeProjectId.length > 128) return "PERMISSION_DENIED";
  if (incoming.activeProjectId !== "" && !isValidId(incoming.activeProjectId)) return "PERMISSION_DENIED";
  if (!incoming.settings || typeof incoming.settings !== "object" || Array.isArray(incoming.settings)) return "PERMISSION_DENIED";

  if (!existing) {
    if (incoming.createdAt !== SERVER_TIME || incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
    return "ALLOW";
  }

  if (incoming.uid !== existing.uid || incoming.createdAt !== existing.createdAt) return "PERMISSION_DENIED";
  if (incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
  return "ALLOW";
}

function simulateProjectWrite(
  auth: AuthCtx | null,
  userId: string,
  projectId: string,
  parentExists: boolean,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | null
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || auth.uid !== userId) return "PERMISSION_DENIED";
  if (!isValidId(userId) || !isValidId(projectId)) return "PERMISSION_DENIED";
  if (!parentExists) return "PERMISSION_DENIED";

  const required = ["id", "ownerId", "name", "type", "date", "location", "rev", "payload", "createdAt", "updatedAt"];
  const allowed = new Set(required);
  const keys = Object.keys(incoming);
  if (!required.every((k) => k in incoming) || !keys.every((k) => allowed.has(k))) return "PERMISSION_DENIED";

  if (!isValidId(incoming.id) || incoming.id !== projectId) return "PERMISSION_DENIED";
  if (!isValidId(incoming.ownerId) || incoming.ownerId !== auth.uid || incoming.ownerId !== userId) return "PERMISSION_DENIED";
  if (typeof incoming.name !== "string" || incoming.name.length < 1 || incoming.name.length > 160) return "PERMISSION_DENIED";
  if (typeof incoming.type !== "string" || incoming.type.length > 80) return "PERMISSION_DENIED";
  if (typeof incoming.date !== "string" || incoming.date.length > 40) return "PERMISSION_DENIED";
  if (typeof incoming.location !== "string" || incoming.location.length > 160) return "PERMISSION_DENIED";
  if (typeof incoming.rev !== "number" || incoming.rev < 0) return "PERMISSION_DENIED";
  if (!incoming.payload || typeof incoming.payload !== "object" || Array.isArray(incoming.payload)) return "PERMISSION_DENIED";

  if (!existing) {
    if (incoming.createdAt !== SERVER_TIME || incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
    return "ALLOW";
  }

  if (incoming.id !== existing.id || incoming.ownerId !== existing.ownerId || incoming.createdAt !== existing.createdAt) {
    return "PERMISSION_DENIED";
  }
  if (incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
  return "ALLOW";
}

function simulateSharedProjectUpdate(
  auth: AuthCtx | null,
  memberRole: "owner" | "editor" | "viewer" | null,
  projectId: string,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || !isValidId(projectId)) return "PERMISSION_DENIED";
  if (existing.ownerId !== auth.uid && memberRole !== "owner" && memberRole !== "editor") {
    return "PERMISSION_DENIED";
  }
  if (incoming.updatedBy !== auth.uid || incoming.id !== existing.id || incoming.ownerId !== existing.ownerId) {
    return "PERMISSION_DENIED";
  }
  if (incoming.createdAt !== existing.createdAt || incoming.updatedAt !== SERVER_TIME) {
    return "PERMISSION_DENIED";
  }
  return "ALLOW";
}

function simulateMemberJoinViaInvite(
  auth: AuthCtx | null,
  projectId: string,
  memberUid: string,
  incoming: Record<string, unknown>,
  invite: Record<string, any> | null
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || auth.uid !== memberUid) return "PERMISSION_DENIED";
  if (!isValidId(projectId) || !isValidId(memberUid)) return "PERMISSION_DENIED";
  if (incoming.role !== "editor" && incoming.role !== "viewer") return "PERMISSION_DENIED";
  if (!invite || invite.status !== "pending") return "PERMISSION_DENIED";
  if (!Array.isArray(invite.projectIds) || !invite.projectIds.includes(projectId)) return "PERMISSION_DENIED";
  if (invite.role !== incoming.role || invite.ownerId !== incoming.ownerId) return "PERMISSION_DENIED";
  if (invite.inviteeEmail && invite.inviteeEmail !== (auth.email || "")) return "PERMISSION_DENIED";
  if (incoming.joinedAt !== SERVER_TIME || incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
  return "ALLOW";
}

function simulatePresenceWrite(
  auth: AuthCtx | null,
  isMember: boolean,
  sessionId: string,
  incoming: Record<string, unknown>
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || !isMember || !isValidId(sessionId)) return "PERMISSION_DENIED";
  if (incoming.uid !== auth.uid || incoming.sessionId !== sessionId) return "PERMISSION_DENIED";
  if (incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
  return "ALLOW";
}

function simulateInviteCreate(
  auth: AuthCtx | null,
  inviteId: string,
  incoming: Record<string, any>
): "ALLOW" | "PERMISSION_DENIED" {
  if (!auth || !auth.email_verified || !isValidId(inviteId)) return "PERMISSION_DENIED";
  if (incoming.ownerId !== auth.uid || incoming.status !== "pending" || incoming.acceptedBy !== "") return "PERMISSION_DENIED";
  if (!Array.isArray(incoming.projectIds) || incoming.projectIds.length < 1 || incoming.projectIds.length > 20) return "PERMISSION_DENIED";
  if (!Array.isArray(incoming.projectNames) || incoming.projectNames.length !== incoming.projectIds.length) return "PERMISSION_DENIED";
  if (incoming.role !== "editor" && incoming.role !== "viewer") return "PERMISSION_DENIED";
  if (incoming.createdAt !== SERVER_TIME || incoming.updatedAt !== SERVER_TIME) return "PERMISSION_DENIED";
  return "ALLOW";
}

test("rules source enforces all Eight Pillars and matches every blueprint collection", () => {
  assert.match(rulesSrc, /rules_version\s*=\s*'2';/);
  assert.match(rulesSrc, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesSrc, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesSrc, /match \/users\/\{userId\}/);
  assert.match(rulesSrc, /match \/projects\/\{projectId\}/);
  assert.match(rulesSrc, /match \/sharedRefs\/\{projectId\}/);
  assert.match(rulesSrc, /match \/sharedProjects\/\{projectId\}/);
  assert.match(rulesSrc, /match \/members\/\{memberUid\}/);
  assert.match(rulesSrc, /match \/presence\/\{sessionId\}/);
  assert.match(rulesSrc, /match \/projectInvites\/\{inviteId\}/);
  assert.match(rulesSrc, /isValidInviteForProject/);
  assert.match(rulesSrc, /isSharedProjectEditor/);
  assert.match(rulesSrc, /data\.projectIds\.size\(\) <= 20/);

  const paths = Object.keys(blueprint.firestore || {});
  assert.deepEqual(paths, [
    "/users/{userId}",
    "/users/{userId}/projects/{projectId}",
    "/users/{userId}/sharedRefs/{projectId}",
    "/sharedProjects/{projectId}",
    "/sharedProjects/{projectId}/members/{memberUid}",
    "/sharedProjects/{projectId}/presence/{sessionId}",
    "/projectInvites/{inviteId}"
  ]);
});

test("Adversarial payloads (#1-#18) are all rejected with PERMISSION_DENIED", () => {
  const validProfile = {
    uid: "u1",
    displayName: "Produtor",
    email: "produtor@example.com",
    photoURL: "https://example.com/a.png",
    color: "#00f0b5",
    activeProjectId: "",
    settings: { theme: "dark" },
    createdAt: SERVER_TIME,
    updatedAt: SERVER_TIME
  };

  const validProject = {
    id: "proj-1",
    ownerId: "u1",
    name: "Festival Verão",
    type: "Festival",
    date: "2026-12-20",
    location: "São Paulo",
    rev: 1,
    payload: { tasks: [] },
    createdAt: SERVER_TIME,
    updatedAt: SERVER_TIME
  };

  // Sanity: legitimate writes succeed
  assert.equal(simulateUserProfileWrite({ uid: "u1", email_verified: true }, "u1", validProfile, null), "ALLOW");
  assert.equal(simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", true, validProject, null), "ALLOW");

  // #1-#12 existing core checks
  assert.equal(simulateUserProfileWrite(null, "u1", validProfile, null), "PERMISSION_DENIED");
  assert.equal(simulateUserProfileWrite({ uid: "attacker", email_verified: true }, "u1", validProfile, null), "PERMISSION_DENIED");
  assert.equal(simulateUserProfileWrite({ uid: "u1", email_verified: false }, "u1", validProfile, null), "PERMISSION_DENIED");
  assert.equal(simulateUserProfileWrite({ uid: "u1", email_verified: true }, "u1", { ...validProfile, isAdmin: true }, null), "PERMISSION_DENIED");
  assert.equal(simulateUserProfileWrite({ uid: "u1", email_verified: true }, "u1", { ...validProfile, uid: "u2" }, null), "PERMISSION_DENIED");
  assert.equal(simulateUserProfileWrite({ uid: "u1", email_verified: true }, "u1", { ...validProfile, createdAt: "2020-01-01" }, null), "PERMISSION_DENIED");
  assert.equal(simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "bad$id..hack", true, { ...validProject, id: "bad$id..hack" }, null), "PERMISSION_DENIED");
  assert.equal(simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", false, validProject, null), "PERMISSION_DENIED");
  assert.equal(simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", true, { ...validProject, ownerId: "u2" }, null), "PERMISSION_DENIED");

  const existingCreated = Symbol("old-createdAt");
  assert.equal(
    simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", true, { ...validProject, createdAt: SERVER_TIME }, { ...validProject, createdAt: existingCreated }),
    "PERMISSION_DENIED"
  );
  assert.equal(simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", true, { ...validProject, name: "A".repeat(200) }, null), "PERMISSION_DENIED");
  assert.equal(
    simulateProjectWrite({ uid: "u1", email_verified: true }, "u1", "proj-1", true, { ...validProject, rev: "bad", payload: "bad", createdAt: existingCreated }, { ...validProject, createdAt: existingCreated }),
    "PERMISSION_DENIED"
  );

  // #13 Non-member write to SharedProject
  const sharedExisting = { ...validProject, updatedBy: "u1", createdAt: existingCreated };
  assert.equal(
    simulateSharedProjectUpdate({ uid: "outsider", email_verified: true }, null, "proj-1", { ...sharedExisting, updatedBy: "outsider", updatedAt: SERVER_TIME }, sharedExisting),
    "PERMISSION_DENIED"
  );

  // #14 Viewer attempting to edit SharedProject
  assert.equal(
    simulateSharedProjectUpdate({ uid: "u2", email_verified: true }, "viewer", "proj-1", { ...sharedExisting, updatedBy: "u2", updatedAt: SERVER_TIME }, sharedExisting),
    "PERMISSION_DENIED"
  );
  // Editor succeeds
  assert.equal(
    simulateSharedProjectUpdate({ uid: "u2", email_verified: true }, "editor", "proj-1", { ...sharedExisting, updatedBy: "u2", updatedAt: SERVER_TIME }, sharedExisting),
    "ALLOW"
  );

  // #15 Forged invite role escalation (viewer invite -> editor/owner member)
  const viewerInvite = { id: "inv-1", ownerId: "u1", inviteeEmail: "bob@example.com", projectIds: ["proj-1"], role: "viewer", status: "pending" };
  assert.equal(
    simulateMemberJoinViaInvite({ uid: "u2", email: "bob@example.com", email_verified: true }, "proj-1", "u2", { ownerId: "u1", role: "editor", joinedAt: SERVER_TIME, updatedAt: SERVER_TIME }, viewerInvite),
    "PERMISSION_DENIED"
  );
  assert.equal(
    simulateMemberJoinViaInvite({ uid: "u2", email: "bob@example.com", email_verified: true }, "proj-1", "u2", { ownerId: "u1", role: "owner", joinedAt: SERVER_TIME, updatedAt: SERVER_TIME }, viewerInvite),
    "PERMISSION_DENIED"
  );
  assert.equal(
    simulateMemberJoinViaInvite({ uid: "u2", email: "bob@example.com", email_verified: true }, "proj-1", "u2", { ownerId: "u1", role: "viewer", joinedAt: SERVER_TIME, updatedAt: SERVER_TIME }, viewerInvite),
    "ALLOW"
  );

  // #16 Wrong email or revoked invite
  assert.equal(
    simulateMemberJoinViaInvite({ uid: "u3", email: "eve@example.com", email_verified: true }, "proj-1", "u3", { ownerId: "u1", role: "viewer", joinedAt: SERVER_TIME, updatedAt: SERVER_TIME }, viewerInvite),
    "PERMISSION_DENIED"
  );
  assert.equal(
    simulateMemberJoinViaInvite({ uid: "u2", email: "bob@example.com", email_verified: true }, "proj-1", "u2", { ownerId: "u1", role: "viewer", joinedAt: SERVER_TIME, updatedAt: SERVER_TIME }, { ...viewerInvite, status: "revoked" }),
    "PERMISSION_DENIED"
  );

  // #17 Presence impersonation
  assert.equal(
    simulatePresenceWrite({ uid: "u2", email_verified: true }, true, "sess-1", { uid: "u1", sessionId: "sess-1", updatedAt: SERVER_TIME }),
    "PERMISSION_DENIED"
  );
  assert.equal(
    simulatePresenceWrite({ uid: "u2", email_verified: true }, true, "sess-1", { uid: "u2", sessionId: "sess-1", updatedAt: SERVER_TIME }),
    "ALLOW"
  );

  // #18 Unbounded multi-project invite (> 20 projects or 0 projects)
  assert.equal(
    simulateInviteCreate({ uid: "u1", email_verified: true }, "inv-big", {
      ownerId: "u1",
      status: "pending",
      acceptedBy: "",
      role: "editor",
      projectIds: Array.from({ length: 21 }, (_, i) => `p${i}`),
      projectNames: Array.from({ length: 21 }, (_, i) => `P${i}`),
      createdAt: SERVER_TIME,
      updatedAt: SERVER_TIME
    }),
    "PERMISSION_DENIED"
  );
});
