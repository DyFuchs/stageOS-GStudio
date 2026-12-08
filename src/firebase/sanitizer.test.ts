import test from "node:test";
import assert from "node:assert/strict";
import {
  BLUEPRINT_LIMITS,
  sanitizeId,
  sanitizeHexColor,
  sanitizeForFirestore,
  restoreFromFirestore,
  buildUserProfileDoc,
  buildProjectDoc,
  buildSharedProjectDoc,
  buildSharedMemberDoc,
  buildSharedRefDoc,
  buildProjectInviteDoc,
  buildPresenceDoc,
  hydrateProjectFromDoc,
  stableHash
} from "./sanitizer";

test("sanitizeId enforces regex and length constraints", () => {
  assert.equal(sanitizeId("proj-123_abc"), "proj-123_abc");
  assert.equal(sanitizeId("bad$id/with spaces!"), "bad-id-with-spaces");
  const longId = sanitizeId("a".repeat(200));
  assert.equal(longId.length, BLUEPRINT_LIMITS.MAX_ID_LEN);
  assert.match(longId, BLUEPRINT_LIMITS.ID_PATTERN);
});

test("sanitizeHexColor validates hex codes and falls back safely", () => {
  assert.equal(sanitizeHexColor("#a855f7"), "#a855f7");
  assert.equal(sanitizeHexColor("not-a-color"), "#00f0b5");
});

test("sanitizeForFirestore strips undefined, large data URLs, NaN, and safely round-trips nested arrays", () => {
  const input = {
    title: "Festival",
    missing: undefined,
    brokenNum: NaN,
    avatar: "data:image/png;base64," + "A".repeat(400),
    matrix: [
      ["Col A", "Col B"],
      [100, 200]
    ]
  };
  const clean = sanitizeForFirestore(input) as Record<string, any>;
  assert.equal("missing" in clean, false);
  assert.equal(clean.brokenNum, 0);
  assert.equal(clean.avatar, "");
  // No direct array-of-arrays for Firestore compatibility
  assert.equal(Array.isArray(clean.matrix), true);
  assert.equal(Array.isArray(clean.matrix[0]), false);

  const restored = restoreFromFirestore(clean) as Record<string, any>;
  assert.deepEqual(restored.matrix, [
    ["Col A", "Col B"],
    [100, 200]
  ]);
});

test("buildUserProfileDoc & buildProjectDoc satisfy blueprint field bounds and round-trip cleanly", () => {
  const ts = { _ts: true };
  const profile = buildUserProfileDoc({
    uid: "user_1",
    displayName: "A".repeat(200),
    email: "produtor@example.com",
    photoURL: "https://example.com/pic.png",
    color: "#38bdf8",
    activeProjectId: "proj-1",
    settings: { theme: "dark" },
    createdAt: ts,
    updatedAt: ts
  });
  assert.equal((profile.displayName as string).length, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LEN);
  assert.equal(profile.uid, "user_1");
  assert.equal(profile.activeProjectId, "proj-1");

  const { projectId, data } = buildProjectDoc({
    ownerId: "user_1",
    project: {
      id: "proj-1",
      name: "Turnê Sul 2026",
      type: "Festival",
      date: "2026-11-12",
      location: "Curitiba",
      rev: 3,
      tasks: [{ id: "T1", title: "Som" }],
      grid: [["a", "b"]]
    },
    createdAt: ts,
    updatedAt: ts
  });
  assert.equal(projectId, "proj-1");
  assert.equal(data.ownerId, "user_1");
  assert.equal(data.rev, 3);

  const hydrated = hydrateProjectFromDoc(data);
  assert.equal(hydrated.id, "proj-1");
  assert.equal(hydrated.name, "Turnê Sul 2026");
  assert.deepEqual(hydrated.grid, [["a", "b"]]);
  assert.equal(stableHash(data), stableHash({ ...data }));
});

test("shared collaboration document builders enforce bounds and strip local flags", () => {
  const ts = { _ts: true };
  const { projectId, data } = buildSharedProjectDoc({
    ownerId: "u1",
    updatedBy: "u2",
    project: { id: "p1", name: "Show", _shared: true, _sharedRole: "editor", tasks: [] },
    createdAt: ts,
    updatedAt: ts
  });
  assert.equal(projectId, "p1");
  assert.equal(data.updatedBy, "u2");
  assert.equal("_shared" in (data.payload as Record<string, unknown>), false);

  const inv = buildProjectInviteDoc({
    inviteId: "inv-abc",
    ownerId: "u1",
    ownerName: "Host",
    ownerEmail: "HOST@Test.com",
    inviteeEmail: "Guest@Test.com",
    projectIds: Array.from({ length: 25 }, (_, i) => `p-${i}`),
    projectNames: Array.from({ length: 25 }, (_, i) => `Proj ${i}`),
    role: "viewer",
    createdAt: ts,
    updatedAt: ts
  });
  assert.equal((inv.projectIds as string[]).length, 20);
  assert.equal(inv.inviteeEmail, "guest@test.com");
  assert.equal(inv.role, "viewer");

  const mem = buildSharedMemberDoc({
    uid: "u2",
    projectId: "p1",
    ownerId: "u1",
    role: "editor",
    displayName: "Colab",
    email: "Guest@Test.com",
    color: "#ff2a85",
    inviteId: "inv-abc",
    joinedAt: ts,
    updatedAt: ts
  });
  assert.equal(mem.role, "editor");
  assert.equal(mem.email, "guest@test.com");

  const ref = buildSharedRefDoc({
    projectId: "p1",
    ownerId: "u1",
    projectName: "Show",
    role: "editor",
    inviteId: "inv-abc",
    joinedAt: ts,
    updatedAt: ts
  });
  assert.equal(ref.projectId, "p1");

  const pres = buildPresenceDoc({
    sessionId: "sess-1",
    uid: "u2",
    displayName: "Colab",
    color: "invalid",
    activeModule: "calendar",
    cursorX: 5,
    cursorY: -9,
    targetId: "cal-2026-12-06",
    selectionText: "X".repeat(120),
    updatedAt: ts
  });
  assert.equal(pres.color, "#00f0b5");
  assert.equal(pres.cursorX, 2);
  assert.equal(pres.cursorY, -1);
  assert.equal((pres.selectionText as string).length, 64);
});
