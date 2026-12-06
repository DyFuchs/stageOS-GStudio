/**
 * Shared Emoji Reactions UI for AI Chat & Team Chat.
 */
import { store } from "../store.js";
import { esc } from "./helpers.js";

export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥", "💡", "✅", "❌", "🤔"];

let activePickerCleanup = null;

export function closeEmojiPicker() {
  if (activePickerCleanup) {
    activePickerCleanup();
    activePickerCleanup = null;
  }
  document.querySelectorAll(".reaction-picker").forEach(el => el.remove());
}

export function renderReactionsHtml(msgId, reactions, currentUserId, variant = "ai") {
  if (!reactions || typeof reactions !== "object") return "";
  const entries = Object.entries(reactions).filter(([, users]) => Array.isArray(users) && users.length > 0);
  if (!entries.length) return "";

  const wrapCls = variant === "team" ? "chat-bubble-reactions" : "ai-msg-reactions";
  const btnCls = variant === "team" ? "chat-reaction-btn" : "ai-reaction-btn";
  const cntCls = variant === "team" ? "chat-reaction-count" : "ai-reaction-count";

  return `
    <div class="${wrapCls}">
      ${entries.map(([emoji, users]) => {
        const count = users.length;
        const isActive = users.includes(currentUserId);
        return `
          <button type="button" class="${btnCls} ${isActive ? "active" : ""}"
                  data-reaction="${esc(emoji)}" data-msg-id="${esc(msgId)}"
                  title="${count} reação(ões)${isActive ? " (inclui você)" : ""}">
            <span>${esc(emoji)}</span>
            <span class="${cntCls}">${count}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

export function showEmojiPicker(anchorEl, msgId, onAfterToggle = null) {
  closeEmojiPicker();

  const picker = document.createElement("div");
  picker.className = "reaction-picker glass-strong";
  picker.innerHTML = REACTION_EMOJIS.map(emoji =>
    `<button type="button" class="reaction-picker-btn" data-emoji="${esc(emoji)}" title="Reagir com ${esc(emoji)}">${emoji}</button>`
  ).join("");

  document.body.appendChild(picker);

  // Position cleanly inside viewport
  const rect = anchorEl.getBoundingClientRect();
  const pw = picker.offsetWidth || 260;
  const ph = picker.offsetHeight || 46;
  const left = Math.max(10, Math.min(window.innerWidth - pw - 10, rect.left - pw / 2 + rect.width / 2));
  const topAbove = rect.top - ph - 8;
  const top = topAbove >= 10 ? topAbove : Math.min(window.innerHeight - ph - 10, rect.bottom + 8);

  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;

  const onOutside = (e) => {
    if (!picker.contains(e.target) && e.target !== anchorEl && !anchorEl.contains(e.target)) {
      closeEmojiPicker();
    }
  };
  const onEsc = (e) => {
    if (e.key === "Escape") closeEmojiPicker();
  };

  activePickerCleanup = () => {
    document.removeEventListener("mousedown", onOutside);
    document.removeEventListener("keydown", onEsc);
    picker.remove();
  };

  setTimeout(() => {
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onEsc);
  }, 0);

  picker.querySelectorAll(".reaction-picker-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const emoji = btn.dataset.emoji;
      store.toggleReaction(msgId, emoji, store.session.sessionId);
      closeEmojiPicker();
      if (typeof onAfterToggle === "function") onAfterToggle();
    };
  });
}
