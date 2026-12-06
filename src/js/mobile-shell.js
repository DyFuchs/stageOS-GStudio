/**
 * STAGE//OS — Mobile shell (acesso externo pelo navegador/celular)
 * Ativa navegação inferior, drawer lateral e janelas em tela cheia.
 */
import { store } from "./store.js";
import { svgIcon } from "./utils/icons.js";

let navEl = null;
let initialized = false;

const NAV_ITEMS = [
  { id: "overview", label: "Visão", icon: "grid" },
  { id: "tasks", label: "Tarefas", icon: "tasks" },
  { id: "files", label: "Arquivos", icon: "files" },
  { id: "team", label: "Equipe", icon: "users" },
  { id: "ai", label: "Chat", icon: "messages" }
];

function isMobileViewport() {
  const ua = navigator.userAgent || "";
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches;
  return window.innerWidth <= 900 || (/Android|iPhone|iPad|iPod|Mobile/i.test(ua) && coarse !== false);
}

function applyMode() {
  const on = isMobileViewport();
  document.documentElement.classList.toggle("stage-mobile", on);
  document.body.classList.toggle("stage-mobile-body", on);
  navEl?.classList.toggle("visible", on);
  return on;
}

function renderNav() {
  if (!navEl) return;
  const active = store.state.activeModule;
  navEl.innerHTML = NAV_ITEMS.map(item => `
    <button type="button" class="stage-mobile-nav-btn ${active === item.id ? "active" : ""}" data-mnav="${item.id}">
      ${svgIcon(item.icon, 18)}
      <span>${item.label}</span>
    </button>
  `).join("") + `
    <button type="button" class="stage-mobile-nav-btn" data-mnav="__menu">
      ${svgIcon("menu", 18)}
      <span>Menu</span>
    </button>
  `;
  navEl.querySelectorAll("[data-mnav]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.mnav;
      if (id === "__menu") {
        document.getElementById("appShell")?.classList.toggle("mobile-open");
        return;
      }
      if (typeof window.navigateTo === "function") window.navigateTo(id);
      document.getElementById("appShell")?.classList.remove("mobile-open");
      renderNav();
    };
  });
}

export function initMobileShell(ui) {
  if (initialized) return;
  initialized = true;

  navEl = document.createElement("nav");
  navEl.className = "stage-mobile-nav";
  navEl.setAttribute("aria-label", "Navegação principal");
  document.body.appendChild(navEl);

  applyMode();
  renderNav();

  window.addEventListener("resize", () => applyMode());
  window.addEventListener("orientationchange", () => setTimeout(applyMode, 120));

  // Re-renderiza o destaque da aba quando o módulo muda
  store.subscribe(() => {
    if (document.documentElement.classList.contains("stage-mobile")) renderNav();
  });

  // No celular, cada janela flutuante vira tela cheia: fecha ao deslizar? Mantemos botão.
  document.addEventListener("click", (e) => {
    const shell = document.getElementById("appShell");
    if (!shell?.classList.contains("mobile-open")) return;
    if (!e.target.closest("#sidebar") && !e.target.closest("[data-mnav]")) {
      shell.classList.remove("mobile-open");
    }
  });
}

export function isMobileUi() {
  return document.documentElement.classList.contains("stage-mobile");
}
