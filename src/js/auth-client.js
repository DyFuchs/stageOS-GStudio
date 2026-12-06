/**
 * STAGE//OS — Sessão do navegador (acesso externo/mobile)
 * O servidor embutido autentica por cookie HttpOnly; o app nunca guarda senha.
 */
import { esc } from "./utils/helpers.js";
import { svgIcon } from "./utils/icons.js";

export async function fetchSession() {
  try {
    const res = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { authenticated: false, status: res.status, ...data };
    return { authenticated: Boolean(data.authenticated), ...data };
  } catch (err) {
    return { authenticated: false, offline: true, error: err?.message || String(err) };
  }
}

export async function loginWithPassword(username, password) {
  const res = await fetch("/api/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, ...data };
}

export function openBrowserLogin(ui) {
  ui.openModal("Acesso ao STAGE//OS", `
    <div class="info-banner">
      ${svgIcon("shield", 14)} Esta sala é protegida. Use o <strong>usuário e senha de acesso</strong> que o Host criou em Configurações → Acesso Externo.
    </div>
    <div class="field"><label>Usuário</label><input type="text" id="blUser" autocomplete="username" placeholder="seu usuário"></div>
    <div class="field"><label>Senha</label><input type="password" id="blPass" autocomplete="current-password" placeholder="••••••••"></div>
    <div id="blErr" style="color:var(--danger);font-size:12.5px;display:none;"></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
      <button type="button" class="btn btn-neon" id="blGo">${svgIcon("logout", 13)} Entrar</button>
    </div>
    <div style="font-size:11px;color:var(--muted);margin-top:8px;">
      Se você recebeu um link de convite, abra o link completo — ele já autentica este navegador.
    </div>
  `, (body) => {
    const err = body.querySelector("#blErr");
    const go = async () => {
      const username = body.querySelector("#blUser").value.trim();
      const password = body.querySelector("#blPass").value;
      if (!username || !password) {
        err.textContent = "Informe usuário e senha.";
        err.style.display = "block";
        return;
      }
      err.style.display = "none";
      const res = await loginWithPassword(username, password);
      if (!res.ok) {
        err.textContent = res.reason || (res.status === 429 ? "Muitas tentativas. Aguarde 1 minuto." : "Usuário ou senha inválidos.");
        err.style.display = "block";
        return;
      }
      window.location.reload();
    };
    body.querySelector("#blGo").onclick = go;
    body.querySelector("#blPass").addEventListener("keydown", (e) => {
      if (e.key === "Enter") go();
    });
    setTimeout(() => body.querySelector("#blUser")?.focus(), 80);
  });
}
