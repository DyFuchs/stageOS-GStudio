/**
 * STAGE//OS — Firebase Auth & Firestore Client Layer
 * Uses Firebase Client SDK with strict structured error handling,
 * startup connectivity validation, quota-efficient diff syncing,
 * multi-project cloud invites, and real-time collaborative presence.
 */
import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User
} from "firebase/auth";
import {
  getFirestore,
  doc,
  collection,
  query,
  where,
  limit,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe
} from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import {
  sanitizeId,
  extractCompactSettings,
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

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write"
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function generateSecureInviteId(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `inv-${hex}`;
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
      return false;
    }
    // Permission-denied on /test/connection confirms Firestore is online and rules are enforced
    return true;
  }
}

void testConnection();

export function onAuthChange(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, cb);
}

export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export interface LoadedWorkspace {
  profile: Record<string, any>;
  projects: Record<string, any>[];
  knownProjectHashes: Map<string, string>;
  profileHash: string;
}

export async function loadUserWorkspace(
  user: User,
  fallbackState: Record<string, any>
): Promise<LoadedWorkspace> {
  const uid = sanitizeId(user.uid, "usr");
  const userPath = `users/${uid}`;
  const userRef = doc(db, "users", uid);

  let profileData: Record<string, any> | null = null;
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      profileData = snap.data();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!profileData) {
    const initialSettings = extractCompactSettings(fallbackState);
    const newProfile = buildUserProfileDoc({
      uid,
      displayName: user.displayName || user.email?.split("@")[0] || "Produtor",
      email: user.email || "",
      photoURL: user.photoURL || "",
      color: fallbackState?.user?.color || "#00f0b5",
      activeProjectId: "",
      settings: initialSettings as unknown as Record<string, unknown>,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    try {
      await setDoc(userRef, newProfile);
      profileData = newProfile;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  }

  const projectsPath = `users/${uid}/projects`;
  const projects: Record<string, any>[] = [];
  const knownProjectHashes = new Map<string, string>();

  try {
    const q = query(
      collection(db, "users", uid, "projects"),
      where("ownerId", "==", uid),
      limit(50)
    );
    const snaps = await getDocs(q);
    snaps.forEach((d) => {
      const raw = d.data();
      const hydrated = hydrateProjectFromDoc(raw);
      projects.push(hydrated);
      const { projectId, data } = buildProjectDoc({
        ownerId: uid,
        project: hydrated,
        updatedAt: null
      });
      knownProjectHashes.set(projectId, stableHash(data));
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, projectsPath);
  }

  const profileCompare = buildUserProfileDoc({
    uid,
    displayName: profileData.displayName,
    email: profileData.email,
    photoURL: profileData.photoURL,
    color: profileData.color,
    activeProjectId: profileData.activeProjectId,
    settings: profileData.settings,
    updatedAt: null
  });

  return {
    profile: profileData,
    projects,
    knownProjectHashes,
    profileHash: stableHash(profileCompare)
  };
}

export async function syncUserWorkspace(params: {
  user: User;
  state: Record<string, any>;
  knownProjectHashes: Map<string, string>;
  lastProfileHash: string;
}): Promise<{ nextProfileHash: string; writes: number }> {
  const { user, state, knownProjectHashes } = params;
  let lastProfileHash = params.lastProfileHash;
  let writes = 0;

  const uid = sanitizeId(user.uid, "usr");
  const userPath = `users/${uid}`;
  const userRef = doc(db, "users", uid);

  // 1. Update user profile/settings only if changed
  const compactSettings = extractCompactSettings(state);
  const profileCompare = buildUserProfileDoc({
    uid,
    displayName: state?.user?.name || user.displayName || user.email?.split("@")[0] || "Produtor",
    email: user.email || state?.user?.email || "",
    photoURL: user.photoURL || "",
    color: state?.user?.color || "#00f0b5",
    activeProjectId: state?.activeProjectId || "",
    settings: compactSettings as unknown as Record<string, unknown>,
    updatedAt: null
  });
  const nextProfileHash = stableHash(profileCompare);

  if (nextProfileHash !== lastProfileHash) {
    const updatePayload = {
      displayName: profileCompare.displayName,
      email: profileCompare.email,
      photoURL: profileCompare.photoURL,
      color: profileCompare.color,
      activeProjectId: profileCompare.activeProjectId,
      settings: profileCompare.settings,
      updatedAt: serverTimestamp()
    };
    try {
      await updateDoc(userRef, updatePayload);
      lastProfileHash = nextProfileHash;
      writes++;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }

  // 2. Diff OWNED projects only (shared projects owned by another user sync via /sharedProjects)
  const currentProjects = Array.isArray(state?.projects) ? state.projects : [];
  const activeOwnedIds = new Set<string>();

  for (const proj of currentProjects) {
    if (proj?._shared && proj.ownerId && proj.ownerId !== uid) {
      continue;
    }

    const cleanProj = { ...proj };
    delete cleanProj._shared;
    delete cleanProj._sharedRole;
    delete cleanProj._sharedOwnerName;

    const { projectId, data: compareData } = buildProjectDoc({
      ownerId: uid,
      project: cleanProj,
      updatedAt: null
    });
    if (proj.id !== projectId) {
      proj.id = projectId;
    }
    activeOwnedIds.add(projectId);

    const hash = stableHash(compareData);
    const prevHash = knownProjectHashes.get(projectId);
    if (prevHash === hash) continue;

    const projPath = `users/${uid}/projects/${projectId}`;
    const projRef = doc(db, "users", uid, "projects", projectId);

    if (!prevHash) {
      const { data: createData } = buildProjectDoc({
        ownerId: uid,
        project: cleanProj,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      try {
        await setDoc(projRef, createData);
        knownProjectHashes.set(projectId, hash);
        writes++;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, projPath);
      }
    } else {
      const updateData = {
        name: compareData.name,
        type: compareData.type,
        date: compareData.date,
        location: compareData.location,
        rev: compareData.rev,
        payload: compareData.payload,
        updatedAt: serverTimestamp()
      };
      try {
        await updateDoc(projRef, updateData);
        knownProjectHashes.set(projectId, hash);
        writes++;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, projPath);
      }
    }
  }

  for (const existingId of Array.from(knownProjectHashes.keys())) {
    if (!activeOwnedIds.has(existingId)) {
      const projPath = `users/${uid}/projects/${existingId}`;
      const projRef = doc(db, "users", uid, "projects", existingId);
      try {
        await deleteDoc(projRef);
        knownProjectHashes.delete(existingId);
        writes++;
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, projPath);
      }
    }
  }

  return { nextProfileHash: lastProfileHash, writes };
}

// ==================== SHARED PROJECTS & MULTI-PROJECT INVITES ====================

export async function ensureSharedProjectPublished(
  user: User,
  project: Record<string, any>,
  profileMeta: { displayName?: string; color?: string } = {}
): Promise<string> {
  const uid = sanitizeId(user.uid, "usr");
  const { projectId, data: createData } = buildSharedProjectDoc({
    ownerId: uid,
    updatedBy: uid,
    project,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  const sharedRef = doc(db, "sharedProjects", projectId);
  const sharedPath = `sharedProjects/${projectId}`;
  try {
    const existingSnap = await getDoc(sharedRef);
    if (!existingSnap.exists()) {
      await setDoc(sharedRef, createData);
    } else {
      await updateDoc(sharedRef, {
        name: createData.name,
        type: createData.type,
        date: createData.date,
        location: createData.location,
        rev: createData.rev,
        payload: createData.payload,
        updatedBy: uid,
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, sharedPath);
  }

  // Ensure owner member gate exists
  const memRef = doc(db, "sharedProjects", projectId, "members", uid);
  const memPath = `sharedProjects/${projectId}/members/${uid}`;
  try {
    const memSnap = await getDoc(memRef);
    if (!memSnap.exists()) {
      const memDoc = buildSharedMemberDoc({
        uid,
        projectId,
        ownerId: uid,
        role: "owner",
        displayName: profileMeta.displayName || user.displayName || user.email?.split("@")[0] || "Produtor",
        email: user.email || "",
        color: profileMeta.color || "#00f0b5",
        inviteId: "",
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      await setDoc(memRef, memDoc);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, memPath);
  }

  // Ensure owner's sharedRef bookmark exists
  const userSharedRef = doc(db, "users", uid, "sharedRefs", projectId);
  const userSharedPath = `users/${uid}/sharedRefs/${projectId}`;
  try {
    const refSnap = await getDoc(userSharedRef);
    if (!refSnap.exists()) {
      await setDoc(
        userSharedRef,
        buildSharedRefDoc({
          projectId,
          ownerId: uid,
          projectName: String(createData.name || project.name || "Projeto"),
          role: "owner",
          inviteId: "",
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        })
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userSharedPath);
  }

  return projectId;
}

export async function createProjectInvite(params: {
  user: User;
  projects: Record<string, any>[];
  inviteeEmail?: string;
  role?: "editor" | "viewer";
  profileMeta?: { displayName?: string; color?: string };
}): Promise<{ inviteId: string; projectIds: string[]; projectNames: string[]; role: "editor" | "viewer"; inviteeEmail: string }> {
  const { user, projects, profileMeta = {} } = params;
  const uid = sanitizeId(user.uid, "usr");
  const selected = (projects || []).slice(0, 20);
  if (!selected.length) {
    throw new Error("Selecione pelo menos um projeto para compartilhar.");
  }

  const projectIds: string[] = [];
  const projectNames: string[] = [];
  for (const proj of selected) {
    const pid = await ensureSharedProjectPublished(user, proj, profileMeta);
    projectIds.push(pid);
    projectNames.push(String(proj.name || "Projeto"));
  }

  const inviteId = generateSecureInviteId();
  const role: "editor" | "viewer" = params.role === "viewer" ? "viewer" : "editor";
  const inviteeEmail = String(params.inviteeEmail || "").trim().toLowerCase();

  const inviteDoc = buildProjectInviteDoc({
    inviteId,
    ownerId: uid,
    ownerName: profileMeta.displayName || user.displayName || user.email?.split("@")[0] || "Produtor",
    ownerEmail: user.email || "",
    inviteeEmail,
    projectIds,
    projectNames,
    role,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  const invPath = `projectInvites/${inviteId}`;
  try {
    await setDoc(doc(db, "projectInvites", inviteId), inviteDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, invPath);
  }

  return { inviteId, projectIds, projectNames, role, inviteeEmail };
}

export async function getProjectInvite(inviteId: string): Promise<Record<string, any> | null> {
  const cleanId = sanitizeId(inviteId, "inv");
  const invPath = `projectInvites/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, "projectInvites", cleanId));
    return snap.exists() ? snap.data() : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, invPath);
  }
}

export async function listOutgoingInvites(user: User): Promise<Record<string, any>[]> {
  const uid = sanitizeId(user.uid, "usr");
  try {
    const q = query(collection(db, "projectInvites"), where("ownerId", "==", uid), limit(30));
    const snaps = await getDocs(q);
    return snaps.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "projectInvites");
  }
}

export async function listIncomingInvites(user: User): Promise<Record<string, any>[]> {
  const email = String(user.email || "").trim().toLowerCase();
  if (!email) return [];
  try {
    const q = query(collection(db, "projectInvites"), where("inviteeEmail", "==", email), limit(30));
    const snaps = await getDocs(q);
    return snaps.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "projectInvites");
  }
}

export async function acceptProjectInvite(
  user: User,
  inviteId: string,
  profileMeta: { displayName?: string; color?: string } = {}
): Promise<{ invite: Record<string, any>; joinedProjectIds: string[]; role: "editor" | "viewer" }> {
  const uid = sanitizeId(user.uid, "usr");
  const cleanInviteId = sanitizeId(inviteId, "inv");
  const invite = await getProjectInvite(cleanInviteId);
  if (!invite) throw new Error("Convite não encontrado ou expirado.");
  if (invite.status === "revoked") throw new Error("Este convite foi revogado pelo dono do projeto.");
  if (invite.ownerId === uid) throw new Error("Você já é o dono destes projetos.");

  const userEmail = String(user.email || "").trim().toLowerCase();
  if (invite.inviteeEmail && invite.inviteeEmail !== userEmail) {
    throw new Error(`Este convite foi enviado exclusivamente para ${invite.inviteeEmail}.`);
  }

  const projectIds: string[] = Array.isArray(invite.projectIds) ? invite.projectIds : [];
  const projectNames: string[] = Array.isArray(invite.projectNames) ? invite.projectNames : [];
  const role: "editor" | "viewer" = invite.role === "viewer" ? "viewer" : "editor";
  const joinedProjectIds: string[] = [];

  for (let i = 0; i < projectIds.length; i++) {
    const pid = sanitizeId(projectIds[i], "proj");
    const pname = projectNames[i] || "Projeto compartilhado";

    const memRef = doc(db, "sharedProjects", pid, "members", uid);
    const memPath = `sharedProjects/${pid}/members/${uid}`;
    try {
      const memSnap = await getDoc(memRef);
      if (!memSnap.exists()) {
        await setDoc(
          memRef,
          buildSharedMemberDoc({
            uid,
            projectId: pid,
            ownerId: invite.ownerId,
            role,
            displayName: profileMeta.displayName || user.displayName || user.email?.split("@")[0] || "Colab",
            email: userEmail,
            color: profileMeta.color || "#ff2a85",
            inviteId: cleanInviteId,
            joinedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          })
        );
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, memPath);
    }

    const refDoc = doc(db, "users", uid, "sharedRefs", pid);
    const refPath = `users/${uid}/sharedRefs/${pid}`;
    try {
      const existingRef = await getDoc(refDoc);
      if (!existingRef.exists()) {
        await setDoc(
          refDoc,
          buildSharedRefDoc({
            projectId: pid,
            ownerId: invite.ownerId,
            projectName: pname,
            role,
            inviteId: cleanInviteId,
            joinedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          })
        );
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, refPath);
    }

    joinedProjectIds.push(pid);
  }

  // Mark direct email invites as accepted (keep link invites reusable or mark accepted if single-email)
  if (invite.status === "pending" && invite.inviteeEmail) {
    try {
      await updateDoc(doc(db, "projectInvites", cleanInviteId), {
        status: "accepted",
        acceptedBy: uid,
        updatedAt: serverTimestamp()
      });
    } catch (_) {
      // Non-fatal if already accepted
    }
  }

  return { invite, joinedProjectIds, role };
}

export async function revokeProjectInvite(inviteId: string): Promise<void> {
  const cleanId = sanitizeId(inviteId, "inv");
  const invPath = `projectInvites/${cleanId}`;
  try {
    await updateDoc(doc(db, "projectInvites", cleanId), {
      status: "revoked",
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, invPath);
  }
}

export async function loadSharedProjectsForUser(user: User): Promise<{
  refs: Record<string, any>[];
  projects: Record<string, any>[];
}> {
  const uid = sanitizeId(user.uid, "usr");
  const refsPath = `users/${uid}/sharedRefs`;
  let refs: Record<string, any>[] = [];
  try {
    const q = query(collection(db, "users", uid, "sharedRefs"), limit(40));
    const snaps = await getDocs(q);
    refs = snaps.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, refsPath);
  }

  const projects: Record<string, any>[] = [];
  for (const r of refs) {
    const pid = String(r.projectId || "");
    if (!pid) continue;
    try {
      const snap = await getDoc(doc(db, "sharedProjects", pid));
      if (!snap.exists()) continue;
      const hydrated = hydrateProjectFromDoc(snap.data());
      hydrated._shared = true;
      hydrated._sharedRole = r.role || (hydrated.ownerId === uid ? "owner" : "editor");
      projects.push(hydrated);
    } catch (_) {
      // Member may have been removed or project deleted
    }
  }

  return { refs, projects };
}

export async function listSharedProjectMembers(projectId: string): Promise<Record<string, any>[]> {
  const pid = sanitizeId(projectId, "proj");
  const path = `sharedProjects/${pid}/members`;
  try {
    const q = query(collection(db, "sharedProjects", pid, "members"), limit(40));
    const snaps = await getDocs(q);
    return snaps.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateSharedProjectMemberRole(
  projectId: string,
  memberUid: string,
  role: "editor" | "viewer"
): Promise<void> {
  const pid = sanitizeId(projectId, "proj");
  const muid = sanitizeId(memberUid, "usr");
  const path = `sharedProjects/${pid}/members/${muid}`;
  try {
    await updateDoc(doc(db, "sharedProjects", pid, "members", muid), {
      role: role === "viewer" ? "viewer" : "editor",
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeSharedProjectMember(projectId: string, memberUid: string): Promise<void> {
  const pid = sanitizeId(projectId, "proj");
  const muid = sanitizeId(memberUid, "usr");
  const path = `sharedProjects/${pid}/members/${muid}`;
  try {
    await deleteDoc(doc(db, "sharedProjects", pid, "members", muid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function leaveSharedProject(user: User, projectId: string): Promise<void> {
  const uid = sanitizeId(user.uid, "usr");
  const pid = sanitizeId(projectId, "proj");
  try {
    await deleteDoc(doc(db, "sharedProjects", pid, "members", uid));
  } catch (_) {}
  try {
    await deleteDoc(doc(db, "users", uid, "sharedRefs", pid));
  } catch (_) {}
}

export async function saveSharedProject(
  user: User,
  project: Record<string, any>
): Promise<string> {
  const uid = sanitizeId(user.uid, "usr");
  const ownerId = sanitizeId(project.ownerId || uid, "usr");
  const { projectId, data } = buildSharedProjectDoc({
    ownerId,
    updatedBy: uid,
    project,
    updatedAt: serverTimestamp()
  });
  const path = `sharedProjects/${projectId}`;
  try {
    await updateDoc(doc(db, "sharedProjects", projectId), {
      name: data.name,
      type: data.type,
      date: data.date,
      location: data.location,
      rev: data.rev,
      payload: data.payload,
      updatedBy: uid,
      updatedAt: serverTimestamp()
    });
    return stableHash({ ...data, updatedAt: null });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeSharedProject(
  projectId: string,
  onUpdate: (hydrated: Record<string, any>, raw: Record<string, any>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const pid = sanitizeId(projectId, "proj");
  return onSnapshot(
    doc(db, "sharedProjects", pid),
    (snap) => {
      if (!snap.exists()) return;
      const raw = snap.data();
      const hydrated = hydrateProjectFromDoc(raw);
      hydrated._shared = true;
      onUpdate(hydrated, raw);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeSharedPresence(
  projectId: string,
  onPeers: (entries: Record<string, any>[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const pid = sanitizeId(projectId, "proj");
  const q = query(collection(db, "sharedProjects", pid, "presence"), limit(25));
  return onSnapshot(
    q,
    (snaps) => {
      onPeers(snaps.docs.map((d) => d.data()));
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function upsertSharedPresence(
  user: User,
  projectId: string,
  sessionId: string,
  payload: {
    displayName?: string;
    color?: string;
    activeModule?: string;
    cursorX?: number;
    cursorY?: number;
    targetId?: string;
    selectionText?: string;
    windowState?: Record<string, unknown> | null;
    callHere?: Record<string, unknown> | null;
    lastPingMs?: number;
  }
): Promise<void> {
  const pid = sanitizeId(projectId, "proj");
  const sid = sanitizeId(sessionId, "sess");
  const docData = buildPresenceDoc({
    sessionId: sid,
    uid: user.uid,
    ...payload,
    updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "sharedProjects", pid, "presence", sid), docData);
}

export async function deleteSharedPresence(projectId: string, sessionId: string): Promise<void> {
  const pid = sanitizeId(projectId, "proj");
  const sid = sanitizeId(sessionId, "sess");
  try {
    await deleteDoc(doc(db, "sharedProjects", pid, "presence", sid));
  } catch (_) {}
}

export function getFirebaseProjectInfo() {
  return {
    projectId: firebaseConfig.projectId,
    databaseId: firebaseConfig.firestoreDatabaseId
  };
}
