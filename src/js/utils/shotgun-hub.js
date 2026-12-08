/**
 * STAGE//OS — Unified Shotgun Integration Hub Modal
 *
 * Single source of truth for Shotgun API configuration, event selection,
 * automatic pre-sync IndexedDB safety snapshot, and Finance/CRM sync.
 * Eliminates duplicated Shotgun modals across Finance, CRM, and Settings.
 */

import { store } from "../store.js";
import { esc } from "./helpers.js";
import { svgIcon } from "./icons.js";
import { fetchShotgunEvents, syncShotgunToProject } from "./shotgun.js";

export function openShotgunHubModal(proj, ui, {
  title = "Integração Shotgun — Bilheteria & Compradores",
  defaultIncludeTickets = true,
  defaultIncludeCrm = true,
  defaultCreateLedger = false,
  onSynced = null
} = {}) {
  if (!proj || !ui?.openModal) return;
  const s = store.state.settings || {};
  const apiKey = s.shotgunApiKey || "";
  const orgId = s.shotgunOrganizerId || "";

  ui.openModal(title, `
    <div class="info-banner" style="margin-bottom:12px;">
      Importa lotes reais (sem misturar promoters/duplicados) e compradores diretamente da API da Shotgun. Um <strong>snapshot automático de segurança</strong> é criado antes de aplicar os dados.
    </div>
    <div class="grid-2" style="gap:10px;margin-bottom:10px;">
      <div class="field">
        <label>Organizer ID (Shotgun)</label>
        <input type="text" id="sghOrgId" value="${esc(orgId)}" placeholder="Ex: 12345">
      </div>
      <div class="field">
        <label>API Key / Token</label>
        <input type="password" id="sghApiKey" value="${esc(apiKey)}" placeholder="Cole sua chave da Shotgun...">
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap;">
      <button type="button" class="btn btn-sm" id="sghLoadEvents">${svgIcon("refresh", 13)} Buscar Eventos da Shotgun</button>
      <span id="sghStatus" style="font-size:12px;color:var(--muted);"></span>
    </div>
    <div class="field" style="margin-bottom:10px;">
      <label>Evento Shotgun</label>
      <select id="sghEventSelect">
        ${proj.shotgunEventId ? `<option value="${esc(proj.shotgunEventId)}" selected>${esc(proj.shotgunEventName || proj.shotgunEventId)}</option>` : `<option value="">Clique em "Buscar Eventos" ou informe um Event ID...</option>`}
      </select>
    </div>
    <div class="field" style="margin-bottom:10px;">
      <label>Ou informe o Event ID diretamente (opcional)</label>
      <input type="text" id="sghManualEventId" value="${esc(proj.shotgunEventId || "")}" placeholder="Ex: 492817">
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
      <label class="hub-row" style="cursor:pointer;">
        <span>Sincronizar lotes de bilheteria (Financeiro)</span>
        <input type="checkbox" id="sghSyncTickets" ${defaultIncludeTickets ? "checked" : ""}>
      </label>
      <label class="hub-row" style="cursor:pointer;">
        <span>Importar / atualizar compradores no CRM</span>
        <input type="checkbox" id="sghSyncCrm" ${defaultIncludeCrm ? "checked" : ""}>
      </label>
      <label class="hub-row" style="cursor:pointer;">
        <span>Atualizar lançamento consolidado no Ledger</span>
        <input type="checkbox" id="sghSyncLedger" ${defaultCreateLedger ? "checked" : ""}>
      </label>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="btn btn-ghost btn-sm" id="sghCancel">Fechar</button>
      <button type="button" class="btn btn-neon btn-sm" id="sghRunSync">${svgIcon("zap", 13)} Sincronizar Agora</button>
    </div>
  `, (body) => {
    const orgInput = body.querySelector("#sghOrgId");
    const keyInput = body.querySelector("#sghApiKey");
    const sel = body.querySelector("#sghEventSelect");
    const manualInput = body.querySelector("#sghManualEventId");
    const statusEl = body.querySelector("#sghStatus");

    body.querySelector("#sghCancel").onclick = () => ui.closeModal();

    sel.onchange = () => {
      if (sel.value) manualInput.value = sel.value;
    };

    const persistCreds = () => {
      store.state.settings = store.state.settings || {};
      store.state.settings.shotgunOrganizerId = orgInput.value.trim();
      store.state.settings.shotgunApiKey = keyInput.value.trim();
    };

    body.querySelector("#sghLoadEvents").onclick = async () => {
      persistCreds();
      const org = orgInput.value.trim();
      const key = keyInput.value.trim();
      if (!org || !key) {
        statusEl.textContent = "Informe Organizer ID e API Key.";
        return;
      }
      statusEl.textContent = "Consultando eventos na Shotgun...";
      try {
        const res = await fetchShotgunEvents({ organizerId: org, apiKey: key });
        const events = Array.isArray(res?.events) ? res.events : (Array.isArray(res) ? res : []);
        if (!events.length) {
          statusEl.textContent = res?.error || "Nenhum evento encontrado para este Organizer ID.";
          return;
        }
        sel.innerHTML = events.map((ev) => {
          const eid = String(ev.id || ev.event_id || "");
          const name = ev.name || ev.title || `Evento #${eid}`;
          const dateStr = ev.startTime || ev.start_time || ev.date || "";
          const label = dateStr ? `${name} (${String(dateStr).slice(0, 10)})` : name;
          return `<option value="${esc(eid)}" ${eid === String(proj.shotgunEventId || "") ? "selected" : ""}>${esc(label)}</option>`;
        }).join("");
        if (!manualInput.value && sel.value) manualInput.value = sel.value;
        statusEl.textContent = `${events.length} evento(s) encontrado(s).`;
      } catch (err) {
        statusEl.textContent = `Erro: ${err?.message || err}`;
      }
    };

    body.querySelector("#sghRunSync").onclick = async () => {
      persistCreds();
      const org = orgInput.value.trim();
      const key = keyInput.value.trim();
      const eventId = manualInput.value.trim() || sel.value;
      if (!org || !key || !eventId) {
        ui.toast("Informe Organizer ID, API Key e selecione um Evento Shotgun.");
        return;
      }
      const runBtn = body.querySelector("#sghRunSync");
      runBtn.disabled = true;
      runBtn.textContent = "Sincronizando...";
      statusEl.textContent = "Criando snapshot de segurança e importando dados...";
      try {
        await store.createSnapshot("Backup automático pré-Shotgun", "auto", proj);
        store.pushUndoSnapshot("Sincronizar Shotgun");
        const result = await syncShotgunToProject(proj, {
          organizerId: org,
          apiKey: key,
          eventId,
          includeTickets: body.querySelector("#sghSyncTickets").checked,
          includeCrm: body.querySelector("#sghSyncCrm").checked,
          createLedgerEntry: body.querySelector("#sghSyncLedger").checked
        });
        if (result?.ok === false) {
          statusEl.textContent = result.error || "Falha ao sincronizar com a Shotgun.";
          ui.toast(result.error || "Falha ao sincronizar com a Shotgun.");
          return;
        }
        proj.shotgunEventId = eventId;
        store.save(true);
        ui.closeModal();
        const summaryMsg = result?.summary || `Shotgun sincronizada (${result?.lotsCount ?? 0} lote(s), ${result?.contactsAdded ?? 0} contato(s))!`;
        ui.toast(summaryMsg);
        if (typeof onSynced === "function") onSynced(result);
      } catch (err) {
        statusEl.textContent = `Erro: ${err?.message || err}`;
        ui.toast(`Erro Shotgun: ${err?.message || err}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = "Sincronizar Agora";
      }
    };
  });
}
