# CONTRATO v1.6 — STAGE//OS

Fonte única para integração entre módulos. Mudou algo compartilhado? Atualize este arquivo antes do código.

## 1. Store v8 (`src/js/store.js`)

Chaves locais:

| Chave | Conteúdo |
| --- | --- |
| `stageos_accounts_v8` | `{ deviceId, activeUserId, list: [{ userId, name, email, color, avatar, createdAt, lastLoginAt, claimedFromMember? }] }` |
| `stageos_db_v8::<userId>` | estado completo da conta |
| `stageos_db_v8::guest` | estado de convidado (janela limpa/sem conta) |
| `stageos_db_v4` | legado; migrado uma vez para a primeira conta |

Estado (`store.state`):

```js
{
  schemaVersion: 8,
  onboardingDone: false,
  activeProfileId: "...",
  user: { userId, name, email, color, avatar, bio, socials, contacts, pixKey, github, loggedIn },
  settings: { /* ... */, separateRoomPassword: false, shotgunApiKey: "" },
  rooms: [{ id, label, ws, room, token, pwd, hostId, hostName, lastUsedAt }],
  templates: { task: [], finance: [], calendar: [], text: [], tagset: [], personal: [], team: [] },
  fileFolders: [{ id, name, color, createdAt }],
  projects: [{
    id, name, /* ... */,
    hostId: "", rev: 0,
    phases: [...],
    files: [{ id, name, folderId, ... }],
    team: {
      members: [{ id, userId, name, color, avatar, bio, role, claimed, aliases: [], isLocalOwner, peerId }],
      activities: [], board: { nodes: [], edges: [] }, roles: {}
    }
  }]
}
```

Sessão (`store.session`): `{ userId, sessionId, name, color, avatar, email, loggedIn, isHost, isTestPeer, isCleanWindow }`.

`store.save(broadcast = true, silent = false)` — `broadcast` só controla o envio de `sync-projects`; persistência é sempre por conta.

## 2. WebSocket (`src/js/collab.js`)

Transporte: um único servidor HTTP/WS na porta **8787** (`/ws`). O host **não** abre um segundo WebSocket ao ligar o acesso externo.

| Mensagem | Direção | Payload |
| --- | --- | --- |
| `join` / `auth` | cliente → servidor | `{ room, password, token, isHost, user, profile, hostId, state }` |
| `sync-projects` | host → todos / convidado → host | `{ projects, activeProjectId, hostId, fromHost, fromUserId, rev }` |
| `profile-update` | qualquer → todos | `{ userId, name, color, avatar, bio }` |
| `member-delete` | host → todos | `{ userId }` |
| `member-claim` | host → todos | `{ userId, memberId }` |
| `call-here` | qualquer → alvo(s) | `{ module, targetId, label, to, from }` |
| `mention-all` | qualquer → todos | `{ from }` |

Regras:
- `avatar` em base64 **nunca** viaja em `sync-projects` nem no snapshot inicial (`stripInlineAvatars`).
- Cursor (`cursor`) não carrega perfil/avatar.
- Host é autoritativo para `team.members` (papéis, `userId`, `claimed`) e para `proj.hostId/rev`; dados dos convidados são mesclados.
- Convite nunca coloca token no estado sincronizado.

## 3. IPC (`electron/preload.js`)

```js
// Acesso externo (servidor único 8787)
startExternalAccess(opts) -> { running, port, token, hostToken, room, publicUrl, publicLink, lanLink, localLink, clientsCount, tunnel }
stopExternalAccess() -> { running }
getExternalAccessStatus() -> idem

// Contas de navegador (scrypt no main)
authListUsers() -> { ok, users: [{ id, username, createdAt, lastLoginAt }] }
authCreateUser(username, password) -> { ok, user } | { ok:false, reason }
authDeleteUser(id) -> { ok } | { ok:false, reason }
authHasUsers() -> { ok, hasUsers }

// Anexos e planilhas
attachmentSave({ name, mime, dataBase64, textContent }) -> { ok, id, meta }
attachmentRead(id) -> { ok, meta, dataUrl }
parseSpreadsheet({ name, dataBase64 }) -> { ok, rows } | { ok:false, reason }

// Google Drive (OAuth PKCE loopback, escopo drive.file)
driveStatus() -> { connected, configured, email }
driveConnect() -> { ok } | { ok:false, reason, needsConfig }
driveSyncFile({ name, mime, dataBase64, remoteId }) -> { ok, remoteId }
driveSetConfig(clientId, clientSecret) -> { ok }
```

## 4. Link de convite (`src/js/rooms.js`)

```
stageos://join?ws=ws://192.168.0.10:8787&room=sala-producao&token=TOKEN&pwd=SENHA&hostId=usr_x&name=Host
```

- `pwd` só é incluído quando `settings.separateRoomPassword` é falso.
- `buildJoinLink` produz também `https`/`wss` quando recebe URL pública do túnel.
- Parser aceita URL completa, JSON (`{ ws, room, token, pwd }`) e o formato curto `ws=..;room=..;token=..`.
- No navegador o cliente só fala `https/wss` da própria origem; link `ws://` é usado pelo app desktop.

## 5. Autenticação web (`electron/access.js`, `electron/web-layer.js`)

- `GET /` sem sessão → redirect `/login`; `GET /?token=...` troca por cookie `stageos_sess` (HttpOnly, SameSite=Lax, Secure em https) e redireciona sem token.
- `POST /api/login` `{ username, password }` → cookie; rate-limit 5/min por IP.
- `POST /api/logout`; `GET /api/session` → `{ authenticated, user, room }`; `GET /api/health`.
- `GET /join?token=...&room=...&pwd=...` → cookie de convite + redirect `/#pwd=...`; a SPA usa a senha no handshake WS e apaga o fragmento da URL.
- `GET /files/:id` exige sessão (ou token de convite válido no query).
- Mutação com `Origin` estrangeira → 403.
- `index.html` recebe `window.__STAGEOS_BOOT__ = { room, wsToken, user }`.
