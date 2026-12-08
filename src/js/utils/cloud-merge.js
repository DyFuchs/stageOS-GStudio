/**
 * STAGE//OS — Pure Conflict Detection & Safe Entity Merge Engine
 *
 * Prevents silent last-write-wins overwrites when two collaborators edit the
 * same shared project concurrently or when an offline editor reconnects.
 */

const ENTITY_ARRAY_KEYS = ["tasks", "crm", "calendar", "notes", "files"];

function itemKey(item) {
  if (!item || typeof item !== "object") return null;
  return item.id || item.uid || null;
}

function itemFingerprint(item) {
  try {
    return JSON.stringify(item);
  } catch (_) {
    return "";
  }
}

function itemUpdatedAt(item) {
  const raw = item?.updatedAt || item?.modifiedAt || item?.doneAt || item?.createdAt || 0;
  if (typeof raw === "number") return raw;
  const parsed = Date.parse(String(raw || ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Merges an array of identifiable items (tasks, crm, calendar, notes, files, ledger)
 * between local and remote versions. Non-overlapping additions and edits merge cleanly;
 * genuine same-item divergences are recorded in `conflicts`.
 */
export function mergeEntityList(localList = [], remoteList = [], entityName = "item") {
  const localArr = Array.isArray(localList) ? localList : [];
  const remoteArr = Array.isArray(remoteList) ? remoteList : [];

  const localMap = new Map();
  const remoteMap = new Map();
  const orderedIds = [];

  for (const item of remoteArr) {
    const id = itemKey(item);
    if (!id) continue;
    remoteMap.set(id, item);
    orderedIds.push(id);
  }
  for (const item of localArr) {
    const id = itemKey(item);
    if (!id) continue;
    localMap.set(id, item);
    if (!remoteMap.has(id)) orderedIds.push(id);
  }

  const merged = [];
  const conflicts = [];

  for (const id of orderedIds) {
    const loc = localMap.get(id);
    const rem = remoteMap.get(id);
    if (loc && !rem) {
      merged.push(structuredClone(loc));
      continue;
    }
    if (rem && !loc) {
      merged.push(structuredClone(rem));
      continue;
    }
    if (itemFingerprint(loc) === itemFingerprint(rem)) {
      merged.push(structuredClone(rem));
      continue;
    }

    // Both exist and differ: prefer newer timestamp, and report conflict for visibility
    const locTs = itemUpdatedAt(loc);
    const remTs = itemUpdatedAt(rem);
    const winner = locTs > remTs ? loc : rem;
    merged.push(structuredClone(winner));
    conflicts.push({
      entity: entityName,
      id,
      label: String(loc.title || loc.name || loc.desc || rem.title || rem.name || rem.desc || id),
      localUpdatedAt: locTs,
      remoteUpdatedAt: remTs,
      chosen: locTs > remTs ? "local" : "remote"
    });
  }

  return { merged, conflicts };
}

/**
 * Detects whether a remote project revision diverges from a dirty local project.
 */
export function detectRevisionConflict({ localRev = 0, remoteRev = 0, hasLocalPendingChanges = false } = {}) {
  const lRev = Number(localRev) || 0;
  const rRev = Number(remoteRev) || 0;
  if (!hasLocalPendingChanges) return { conflict: false, reason: "clean-local" };
  if (rRev > lRev) return { conflict: true, reason: "remote-ahead", localRev: lRev, remoteRev: rRev };
  return { conflict: false, reason: "local-current" };
}

/**
 * Performs safe non-destructive merge of two diverged project snapshots.
 * Returns merged project with bumped revision + detailed conflict list.
 */
export function mergeSharedProjects(localProject, remoteProject) {
  if (!localProject) return { project: structuredClone(remoteProject), conflicts: [], autoMerged: true };
  if (!remoteProject) return { project: structuredClone(localProject), conflicts: [], autoMerged: true };

  const base = structuredClone(remoteProject);
  const allConflicts = [];

  for (const key of ENTITY_ARRAY_KEYS) {
    const res = mergeEntityList(localProject[key], remoteProject[key], key);
    base[key] = res.merged;
    allConflicts.push(...res.conflicts);
  }

  // Merge finance ledger + ticketing lots safely
  if (localProject.finance || remoteProject.finance) {
    base.finance = structuredClone(remoteProject.finance || localProject.finance || {});
    const ledgerRes = mergeEntityList(
      localProject.finance?.ledger || [],
      remoteProject.finance?.ledger || [],
      "finance.ledger"
    );
    base.finance.ledger = ledgerRes.merged;
    allConflicts.push(...ledgerRes.conflicts);

    if (localProject.finance?.ticketing || remoteProject.finance?.ticketing) {
      base.finance.ticketing = structuredClone(remoteProject.finance?.ticketing || localProject.finance?.ticketing || {});
      const lotsRes = mergeEntityList(
        localProject.finance?.ticketing?.lots || [],
        remoteProject.finance?.ticketing?.lots || [],
        "finance.ticketing.lots"
      );
      base.finance.ticketing.lots = lotsRes.merged;
      allConflicts.push(...lotsRes.conflicts);
    }
  }

  // Keep highest revision + 1 so next save cleanly advances history
  base.rev = Math.max(Number(localProject.rev) || 0, Number(remoteProject.rev) || 0) + 1;
  base._shared = Boolean(localProject._shared || remoteProject._shared);
  base._sharedRole = localProject._sharedRole || remoteProject._sharedRole;

  return {
    project: base,
    conflicts: allConflicts,
    autoMerged: allConflicts.length === 0
  };
}
