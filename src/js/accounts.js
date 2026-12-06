/**
 * STAGE//OS — Contas locais persistentes (v1.6)
 * Cada conta tem seu próprio banco (stageos_db_v8::<userId>) e pode retomar
 * o trabalho depois de fechar o app. A janela limpa (?clean=1) abre o login.
 */
import { store } from "./store.js";
import { esc } from "./utils/helpers.js";
import { svgIcon } from "./utils/icons.js";

function reloadIntoAccount() {
  const url = new URL(window.location.href);
  url.searchParams.delete("clean");
  url.searchParams.delete("profile");
  url.searchParams.delete("peer");
  window.location.replace(url.toString());
}

export function hasAccount() {
  return Boolean(store.userId && store.getAccount());
}

export function openAccountModal(ui, { reason = "", allowSkip = true } = {}) {
  const accounts = [...(store.getAccounts().list || [])].sort((a, b) => (b.lastLoginAt || 0) - (a.lastLoginAt || 0));
  const activeId = store.userId;

  ui.openModal("Entrar no STAGE//OS", `
    <div class="info-banner">
      ${svgIcon("user", 14)} ${reason ? esc(reason) : "Cada conta guarda seu próprio banco de dados neste computador — ao voltar, tudo estará como você deixou."}
    </div>
    ${accounts.length ? `
      <div class="section-micro"><span>CONTAS NESTE DISPOSITIVO</span></div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;">
        ${accounts.map(a => `
          <button type="button" class="btn" data-acct="${esc(a.userId)}" style="justify-content:space-between;display:flex;align-items:center;gap:8px;padding:9px 11px;">
            <span style="display:inline-flex;align-items:center;gap:8px;">
              <span style="width:10px;height:10px;border-radius:50%;background:${esc(a.color || "#00f0b5")};"></span>
              <strong>${esc(a.name)}</strong>
              ${a.userId === activeId ? `<span class="chip chip-cyan" style="font-size:10px;">atual</span>` : ""}
            </span>
            <span style="font-size:11px;color:var(--muted);">${esc(a.email || "")}</span>
          </button>
        `).join("")}
      </div>
    ` : ""}

    <div class="section-micro"><span>CRIAR NOVA CONTA LOCAL</span></div>
    <div class="grid-2">
      <div class="field"><label>Seu nome *</label><input type="text" id="acName" value="${esc(store.state.user?.name || "")}" placeholder="Ex: Dy Fuchs"></div>
      <div class="field"><label>E-mail (opcional)</label><input type="email" id="acEmail" value="${esc(store.state.user?.email || "")}" placeholder="voce@email.com"></div>
    </div>
    <div class="grid-2">
      <div class="field"><label>Cor na equipe</label><input type="color" id="acColor" value="${esc(store.state.user?.color || "#00f0b5")}" style="height:38px;padding:2px;"></div>
      <div class="field" style="justify-content:flex-end;"><label>&nbsp;</label>
        <button type="button" class="btn btn-neon" id="acCreate">${svgIcon("plus", 13)} Criar conta e usar</button>
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;">
      ${allowSkip ? `<button type="button" class="btn btn-ghost" id="acSkip">Continuar sem conta (temporário)</button>` : `<span></span>`}
      ${activeId ? `<button type="button" class="btn btn-danger btn-sm" id="acLogout">${svgIcon("logout", 13)} Sair desta conta</button>` : `<span></span>`}
    </div>
    <div id="acErr" style="color:var(--danger);font-size:12.5px;display:none;margin-top:6px;"></div>
  `, (body) => {
    const err = body.querySelector("#acErr");
    body.querySelectorAll("[data-acct]").forEach(btn => {
      btn.onclick = () => {
        const ok = store.loginAccount(btn.dataset.acct);
        if (!ok) {
          err.textContent = "Conta não encontrada.";
          err.style.display = "block";
          return;
        }
        ui.toast("Conta carregada — retomando seu trabalho...");
        reloadIntoAccount();
      };
    });
    body.querySelector("#acCreate").onclick = () => {
      const name = body.querySelector("#acName").value.trim();
      if (!name) {
        err.textContent = "Informe seu nome para criar a conta.";
        err.style.display = "block";
        return;
      }
      const account = store.createAccount({
        name,
        email: body.querySelector("#acEmail").value.trim(),
        color: body.querySelector("#acColor").value || "#00f0b5"
      });
      if (!account) {
        err.textContent = "Não foi possível criar a conta.";
        err.style.display = "block";
        return;
      }
      ui.toast(`Conta de ${account.name} criada!`);
      reloadIntoAccount();
    };
    body.querySelector("#acSkip")?.addEventListener("click", () => {
      sessionStorage.setItem("stageos_guest_ok", "1");
      ui.closeModal();
    });
    body.querySelector("#acLogout")?.addEventListener("click", () => {
      store.logoutAccount();
      reloadIntoAccount();
    });
  });
}

export function ensureAccount(ui, { reason = "Crie sua conta para salvar seu trabalho e retomar depois." } = {}) {
  if (hasAccount()) return true;
  if (sessionStorage.getItem("stageos_guest_ok") === "1") return false;
  openAccountModal(ui, { reason, allowSkip: true });
  return false;
}

export function identityLabel() {
  const account = store.getAccount();
  if (!account) return "Convidado (temporário)";
  return `${account.name}${store.session.isHost ? " • Host" : ""}`;
}
