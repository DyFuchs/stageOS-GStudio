const { contextBridge, ipcRenderer, webFrame } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  getInfo: () => ipcRenderer.invoke("app:getInfo"),
  startCollabHost: (opts) => ipcRenderer.invoke("collab:startHost", opts),
  stopCollabHost: () => ipcRenderer.invoke("collab:stopHost"),

  // Auto-updater (manual download & explicit user confirmation only)
  checkUpdates: () => ipcRenderer.invoke("updater:check"),
  downloadUpdate: () => ipcRenderer.invoke("updater:download"),
  installUpdate: () => ipcRenderer.invoke("updater:install"),
  setInstallOnQuit: (enabled) => ipcRenderer.invoke("updater:setInstallOnQuit", Boolean(enabled)),
  restartApp: () => ipcRenderer.invoke("app:restart"),
  onUpdaterStatus: (cb) => {
    if (typeof cb !== "function") return () => {};
    const listener = (_e, data) => cb(data);
    ipcRenderer.on("updater:status", listener);
    return () => ipcRenderer.removeListener("updater:status", listener);
  },

  // Release asset download with proper unsubscribe and cancel support
  downloadAsset: (url, filename) => ipcRenderer.invoke("asset:download", { url, filename }),
  cancelAssetDownload: () => ipcRenderer.invoke("asset:download:cancel"),
  onAssetDownloadProgress: (cb) => {
    if (typeof cb !== "function") return () => {};
    const listener = (_e, data) => cb(data);
    ipcRenderer.on("asset:download:progress", listener);
    return () => ipcRenderer.removeListener("asset:download:progress", listener);
  },

  // Window & system utilities
  setWindowMode: (mode) => ipcRenderer.invoke("window:setMode", mode),
  setZoomFactor: (factor) => webFrame.setZoomFactor(Math.min(1.6, Math.max(0.7, Number(factor) || 1))),
  openNewWindow: (peerFlag = false) => ipcRenderer.invoke("app:openNewWindow", peerFlag),
  openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
  exportDB: (jsonText) => ipcRenderer.invoke("db:export", jsonText),
  importDB: () => ipcRenderer.invoke("db:import"),
  saveTxt: (payload) => ipcRenderer.invoke("file:saveTxt", payload),
  saveAutoBackup: (jsonText, maxBackups = 10) => ipcRenderer.invoke("backup:save", { jsonText, maxBackups }),
  listAutoBackups: () => ipcRenderer.invoke("backup:list"),
  restoreAutoBackup: (filename) => ipcRenderer.invoke("backup:restore", filename),
  exportPdf: (htmlContent, suggestedName = "relatorio_stageos.pdf") => ipcRenderer.invoke("app:exportPdf", { htmlContent, suggestedName }),
  shotgunRequest: (opts) => ipcRenderer.invoke("shotgun:request", opts),
  pickFiles: (opts) => ipcRenderer.invoke("files:pick", opts),
  readLocalFile: (filePath) => ipcRenderer.invoke("files:readLocal", filePath),
  saveAttachment: (opts) => ipcRenderer.invoke("files:saveAttachment", opts),
  startExternalAccess: (opts) => ipcRenderer.invoke("external:start", opts),
  stopExternalAccess: () => ipcRenderer.invoke("external:stop"),
  getExternalAccessStatus: () => ipcRenderer.invoke("external:status"),

  // Contas de acesso ao navegador (login/senha criados pelo Host)
  authListUsers: () => ipcRenderer.invoke("auth:listUsers"),
  authCreateUser: (username, password) => ipcRenderer.invoke("auth:createUser", { username, password }),
  authDeleteUser: (id) => ipcRenderer.invoke("auth:deleteUser", id),
  authHasUsers: () => ipcRenderer.invoke("auth:hasUsers"),

  // Anexos persistentes (fora do estado sincronizado)
  attachmentSave: (opts) => ipcRenderer.invoke("attachment:save", opts),
  attachmentRead: (id) => ipcRenderer.invoke("attachment:read", id),
  parseSpreadsheet: (opts) => ipcRenderer.invoke("files:parseSpreadsheet", opts),

  // Google Drive (OAuth PKCE loopback)
  driveStatus: () => ipcRenderer.invoke("drive:status"),
  driveConnect: () => ipcRenderer.invoke("drive:connect"),
  driveSyncFile: (opts) => ipcRenderer.invoke("drive:syncFile", opts),
  driveSetConfig: (clientId, clientSecret) => ipcRenderer.invoke("drive:setConfig", { clientId, clientSecret }),

  // Agent HTTP bridge
  onAgentRequest: (cb) => {
    if (typeof cb !== "function") return () => {};
    const listener = (_e, req) => cb(req);
    ipcRenderer.on("agent:request", listener);
    return () => ipcRenderer.removeListener("agent:request", listener);
  },
  sendAgentResponse: (reqId, result) => ipcRenderer.send("agent:response", { reqId, result })
});
