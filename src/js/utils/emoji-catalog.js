/**
 * STAGE//OS Full Categorized Emoji Picker (Offline-First)
 * 10 tabs (Recentes, Rostos, Gestos/Pessoas, Natureza, Comida, Atividades,
 * Viagens, Objetos, Símbolos, Bandeiras) + PT/EN keyword search.
 */
import { esc } from "./helpers.js";
import { svgIcon } from "./icons.js";

const RECENT_KEY = "stageos_recent_emojis";
const DEFAULT_RECENTS = ["👍", "🔥", "✅", "❤️", "😂", "🚀", "🎉", "👏", "🙏", "⚡", "🎯", "✨", "😎", "💡", "🙌", "💯"];

// Each entry: [emoji, "pt/en keywords"]
export const EMOJI_CATEGORIES = [
  {
    id: "recent",
    label: "Recentes",
    icon: "clock",
    items: [] // Populated dynamically from localStorage
  },
  {
    id: "faces",
    label: "Rostos",
    icon: "smile",
    items: [
      ["😀", "sorriso feliz smile grin"], ["😃", "feliz alegre happy"], ["😄", "sorrindo laugh"], ["😁", "dentes grin"],
      ["😆", "rindo haha lol"], ["😅", "suor alivio sweat"], ["🤣", "gargalhada rofl"], ["😂", "chorando rir joy lol"],
      ["🙂", "leve sorriso slight"], ["🙃", "ponta cabeca upside"], ["😉", "piscadinha wink"], ["😊", "envergonhado blush"],
      ["😇", "anjo santo angel"], ["🥰", "apaixonado coracoes love"], ["😍", "olhos coracao heart eyes"], ["🤩", "estrelas deslumbrado star"],
      ["😘", "beijo kiss"], ["😗", "beijinho kiss"], ["😚", "beijo blush"], ["😋", "delicia yummy"],
      ["😛", "lingua tongue"], ["😜", "piscando lingua crazy"], ["🤪", "maluco zany"], ["😝", "lingua fechada"],
      ["🤑", "dinheiro money"], ["🤗", "abraco hug"], ["🤭", "ops mao boca"], ["🤫", "silencio shh quiet"],
      ["🤔", "pensando duvida think"], ["🤐", "boca fechada zip"], ["🤨", "desconfiado eyebrow"], ["😐", "neutro neutral"],
      ["😑", "sem expressao"], ["😶", "sem boca"], ["😏", "malicioso smirk"], ["😒", "entediado unamused"],
      ["🙄", "revirando olhos eye roll"], ["😬", "sem graca grimace"], ["😮‍💨", "suspiro exhale"], ["😌", "aliviado relieved"],
      ["😔", "triste pensive"], ["😪", "sono sleepy"], ["😴", "dormindo sleep zzz"], ["😷", "mascara mask"],
      ["🤒", "febre doente sick"], ["🤕", "machucado bandage"], ["🤢", "enjoado nauseated"], ["🤮", "vomito"],
      ["🥵", "calor quente hot"], ["🥶", "frio congelando cold"], ["🥴", "tonto woozy"], ["😵", "zonzo dizzy"],
      ["🤯", "mente explodindo mind blown"], ["🤠", "cowboy vaqueiro"], ["🥳", "festa comemoracao party"], ["🥸", "disfarce"],
      ["😎", "oculos escuro cool"], ["🤓", "nerd oculos"], ["🧐", "monoculo investigando"], ["😕", "confuso confused"],
      ["😟", "preocupado worried"], ["🙁", "triste sad"], ["😮", "surpreso open mouth"], ["😯", "espantado hushed"],
      ["😲", "chocado astonished"], ["😳", "corado flushed"], ["🥺", "pidindo please"], ["😦", "assustado"],
      ["😨", "medo fearful"], ["😰", "ansioso suor anxious"], ["😥", "triste alivio"], ["😢", "chorando cry"],
      ["😭", "chorando muito sob"], ["😱", "grito susto scream"], ["😖", "frustrado"], ["😣", "esforco"],
      ["😞", "decepcionado disappointed"], ["😓", "suor frio"], ["😩", "cansado weary"], ["😫", "exausto tired"],
      ["🥱", "bocejo yawn"], ["😤", "bravo vapor triumph"], ["😡", "raiva vermelho angry"], ["😠", "bravo mad"],
      ["🤬", "xingando cursing"], ["😈", "diabinho devil"], ["💀", "caveira skull"], ["💩", "coco poop"],
      ["🤡", "palhaco clown"], ["👻", "fantasma ghost"], ["👽", "alien et"], ["🤖", "robo bot ai"]
    ]
  },
  {
    id: "gestures",
    label: "Gestos & Pessoas",
    icon: "user",
    items: [
      ["👋", "oi tchau aceno wave"], ["🤚", "mao levantada"], ["🖐️", "mao aberta"], ["✋", "pare mao stop"],
      ["👌", "ok perfeito"], ["🤌", "italiano perfeito"], ["🤏", "pouquinho pinch"], ["✌️", "paz vitoria peace"],
      ["🤞", "dedos cruzados sorte luck"], ["🤟", "rock amo love"], ["🤘", "rock metal"], ["🤙", "shaka liga call"],
      ["👈", "esquerda left"], ["👉", "direita right"], ["👆", "cima up"], ["👇", "baixo down"],
      ["☝️", "apontando cima"], ["👍", "joinha curtir ok like thumbs up"], ["👎", "descurtir nao dislike"], ["✊", "punho forca fist"],
      ["👊", "soco toca aqui punch"], ["🤛", "punho"], ["🤜", "punho"], ["👏", "palmas parabens clap"],
      ["🙌", "comemorar viva hands"], ["👐", "maos abertas"], ["🤲", "palmas"], ["🤝", "acordo aperto mao handshake"],
      ["🙏", "obrigado por favor rezar pray thanks"], ["✍️", "escrevendo write"], ["💅", "unhas"], ["💪", "forca musculo strong"],
      ["🧠", "cerebro ideia brain"], ["👀", "olhos olhando eyes look"], ["👁️", "olho eye"], ["👂", "ouvido ear"],
      ["🗣️", "falando speak"], ["👤", "pessoa usuario user"], ["👥", "equipe grupo team people"], ["🫂", "abraco hug"],
      ["🧑‍💻", "dev programador tech"], ["🧑‍🎤", "cantor artista singer"], ["🧑‍🎨", "artista design artist"], ["🧑‍💼", "produtor executivo business"],
      ["🕺", "dancando dance"], ["💃", "dancando dance"], ["🏃", "correndo run"], ["🧘", "meditando yoga"]
    ]
  },
  {
    id: "nature",
    label: "Natureza",
    icon: "globe",
    items: [
      ["🐶", "cachorro dog"], ["🐱", "gato cat"], ["🐭", "rato mouse"], ["🐰", "coelho rabbit"],
      ["🦊", "raposa fox"], ["🐻", "urso bear"], ["🐼", "panda"], ["🦁", "leao lion"],
      ["🐯", "tigre tiger"], ["🦄", "unicornio unicorn"], ["🐝", "abelha bee"], ["🦋", "borboleta butterfly"],
      ["🐢", "tartaruga turtle"], ["🐍", "cobra snake"], ["🦅", "aguia eagle"], ["🦉", "coruja owl"],
      ["🐳", "baleia whale"], ["🐬", "golfinho dolphin"], ["🐙", "polvo octopus"], ["🦈", "tubarao shark"],
      ["🌸", "flor cerejeira flower"], ["🌹", "rosa rose"], ["🌻", "girassol sunflower"], ["🌴", "palmeira palm"],
      ["🌵", "cacto cactus"], ["🍀", "trevo sorte clover"], ["🍁", "folha outono leaf"], ["🌿", "erva folha herb"],
      ["☀️", "sol sun"], ["🌤️", "sol nuvem"], ["⛅", "nublado cloud"], ["🌧️", "chuva rain"],
      ["⛈️", "tempestade storm"], ["🌈", "arco iris rainbow"], ["⚡", "raio energia lightning zap"], ["🔥", "fogo quente fire lit"],
      ["💧", "agua gota water"], ["❄️", "neve frio snow"], ["🌊", "onda mar wave"], ["🌙", "lua noite moon"],
      ["⭐", "estrela star"], ["🌟", "estrela brilhante glow"], ["✨", "brilho magica sparkles"], ["🌍", "terra mundo earth"]
    ]
  },
  {
    id: "food",
    label: "Comida",
    icon: "palette",
    items: [
      ["🍎", "maca apple"], ["🍌", "banana"], ["🍇", "uva grape"], ["🍓", "morango strawberry"],
      ["🍉", "melancia watermelon"], ["🍋", "limao lemon"], ["🥑", "abacate avocado"], ["🍍", "abacaxi pineapple"],
      ["🍕", "pizza"], ["🍔", "hamburguer burger"], ["🍟", "batata frita fries"], ["🌭", "cachorro quente hotdog"],
      ["🌮", "taco"], ["🌯", "burrito"], ["🥗", "salada salad"], ["🍝", "macarrao pasta"],
      ["🍜", "lamen sopa ramen"], ["🍣", "sushi"], ["🥩", "carne steak"], ["🍗", "frango chicken"],
      ["🥐", "croissant pao"], ["🍞", "pao bread"], ["🧀", "queijo cheese"], ["🍳", "ovo egg"],
      ["🍰", "bolo cake"], ["🎂", "aniversario bolo birthday"], ["🧁", "cupcake"], ["🍩", "rosquinha donut"],
      ["🍪", "biscoito cookie"], ["🍫", "chocolate"], ["🍦", "sorvete ice cream"], ["🍿", "pipoca popcorn"],
      ["☕", "cafe coffee"], ["🍵", "cha tea"], ["🧃", "suco juice"], ["🥤", "refrigerante copo drink"],
      ["🍺", "cerveja beer"], ["🍻", "brinde cerveja cheers"], ["🥂", "champanhe brinde toast"], ["🍷", "vinho wine"],
      ["🍸", "drink coquetel cocktail"], ["🍹", "drink tropical"], ["🥃", "whisky"], ["🍾", "espumante garrafa"]
    ]
  },
  {
    id: "activities",
    label: "Atividades",
    icon: "ticket",
    items: [
      ["🎉", "festa confete party"], ["🎊", "confete celebracao"], ["🎈", "balao balloon"], ["🎁", "presente gift"],
      ["🏆", "trofeu campeao trophy"], ["🥇", "ouro primeiro gold"], ["🥈", "prata silver"], ["🥉", "bronze"],
      ["🎯", "alvo meta target"], ["🎲", "dado jogo dice"], ["🎮", "videogame game"], ["🕹️", "joystick"],
      ["🎸", "guitarra rock music"], ["🎹", "teclado piano"], ["🥁", "bateria drums"], ["🎷", "saxofone jazz"],
      ["🎺", "trompete"], ["🎻", "violino"], ["🎤", "microfone show palco mic"], ["🎧", "fone dj audio headphone"],
      ["🎵", "nota musical music"], ["🎶", "musica notas"], ["🎼", "partitura"], ["🎙️", "microfone estudio podcast"],
      ["🎚️", "mesa som mixer"], ["🎛️", "controle audio knobs"], ["🎬", "claquete cinema video"], ["🎥", "camera filmadora"],
      ["📸", "foto camera photo"], ["🎭", "teatro palco theater"], ["🎪", "circo festival"], ["🎟️", "ingresso ticket"],
      ["🎫", "ticket entrada"], ["🎨", "arte pintura art"], ["⚽", "futebol soccer"], ["🏀", "basquete"],
      ["🎾", "tenis"], ["🏐", "volei"], ["🏋️", "academia treino"], ["🚴", "bicicleta bike"]
    ]
  },
  {
    id: "travel",
    label: "Viagens",
    icon: "map-pin",
    items: [
      ["🚗", "carro car"], ["🚕", "taxi uber"], ["🚙", "suv"], ["🚌", "onibus bus"],
      ["🚐", "van transporte"], ["🚚", "caminhao carga truck"], ["🚲", "bicicleta bike"], ["🛵", "moto scooter"],
      ["✈️", "aviao voo flight"], ["🛫", "decolagem"], ["🛬", "pouso"], ["🚀", "foguete lancamento rocket"],
      ["🛸", "disco voador ufo"], ["🚂", "trem train"], ["🚇", "metro subway"], ["🚢", "navio ship"],
      ["🏠", "casa home"], ["🏢", "predio escritorio office"], ["🏨", "hotel hospedagem"], ["🏟️", "estadio arena venue"],
      ["🏛️", "teatro museu"], ["🏗️", "montagem obra"], ["⛺", "barraca acampamento festival"], ["🌃", "noite cidade night"],
      ["🌆", "cidade por do sol"], ["🗺️", "mapa map"], ["🧭", "bussola compass"], ["📍", "pino localizacao pin"],
      ["🚦", "semaforo"], ["⛽", "combustivel gasolina"], ["🧳", "mala bagagem luggage"], ["🏖️", "praia beach"]
    ]
  },
  {
    id: "objects",
    label: "Objetos",
    icon: "package",
    items: [
      ["💡", "ideia lampada idea"], ["🔦", "lanterna"], ["📱", "celular telefone phone"], ["💻", "notebook computador laptop"],
      ["🖥️", "desktop monitor"], ["⌨️", "teclado keyboard"], ["🖨️", "impressora"], ["📷", "camera"],
      ["📹", "video"], ["📺", "tv tela"], ["📻", "radio"], ["🔋", "bateria battery"],
      ["🔌", "tomada energia plug"], ["💰", "dinheiro saco money"], ["💵", "nota dolar dinheiro"], ["💳", "cartao pagamento card"],
      ["🧾", "recibo nota fiscal receipt"], ["📈", "grafico subindo chart up"], ["📉", "grafico caindo"], ["📊", "grafico barras stats"],
      ["📋", "prancheta checklist clipboard"], ["📝", "nota rascunho memo"], ["📄", "documento arquivo doc"], ["📁", "pasta folder"],
      ["📂", "pasta aberta"], ["📅", "calendario data calendar"], ["📆", "agenda"], ["⏰", "alarme hora clock"],
      ["⏳", "ampulheta tempo wait"], ["⏱️", "cronometro timer"], ["📌", "alfinete fixar pin"], ["📎", "clipe anexo clip"],
      ["🔗", "link corrente"], ["✂️", "tesoura cortar"], ["🔒", "cadeado fechado lock"], ["🔓", "cadeado aberto unlock"],
      ["🔑", "chave key"], ["🛠️", "ferramentas config tools"], ["⚙️", "engrenagem settings gear"], ["📦", "caixa pacote box"],
      ["📧", "email carta mail"], ["📢", "megafone anuncio"], ["🔔", "sino notificacao bell"], ["🏷️", "tag etiqueta label"]
    ]
  },
  {
    id: "symbols",
    label: "Símbolos",
    icon: "sparkles",
    items: [
      ["❤️", "coracao vermelho amor heart love"], ["🧡", "coracao laranja"], ["💛", "coracao amarelo"], ["💚", "coracao verde"],
      ["💙", "coracao azul"], ["💜", "coracao roxo"], ["🖤", "coracao preto"], ["🤍", "coracao branco"],
      ["💔", "coracao partido"], ["💯", "cem perfeito 100"], ["💢", "raiva"], ["💥", "explosao boom"],
      ["💫", "estrela tontura"], ["💬", "balao fala chat"], ["💭", "pensamento"], ["✅", "feito ok check done"],
      ["☑️", "marcado checkbox"], ["✔️", "check"], ["❌", "erro x cancelar cross"], ["❎", "x"],
      ["➕", "mais adicionar plus"], ["➖", "menos"], ["❗", "exclamacao urgente alert"], ["❓", "duvida pergunta question"],
      ["⚠️", "aviso alerta warning"], ["🚫", "proibido nao"], ["⛔", "pare"], ["♻️", "reciclar"],
      ["🔄", "atualizar sync refresh"], ["🔃", "girar"], ["➡️", "seta direita"], ["⬅️", "seta esquerda"],
      ["⬆️", "seta cima"], ["⬇️", "seta baixo"], ["↗️", "abrir link"], ["🔴", "vermelho red"],
      ["🟠", "laranja orange"], ["🟡", "amarelo yellow"], ["🟢", "verde online green"], ["🔵", "azul blue"],
      ["🟣", "roxo purple"], ["⚪", "branco white"], ["⚫", "preto black"], ["🎵", "musica"]
    ]
  },
  {
    id: "flags",
    label: "Bandeiras",
    icon: "star",
    items: [
      ["🇧🇷", "brasil brazil br"], ["🇵🇹", "portugal pt"], ["🇺🇸", "estados unidos eua usa us"], ["🇬🇧", "reino unido uk ingles"],
      ["🇪🇸", "espanha spain es"], ["🇦🇷", "argentina ar"], ["🇲🇽", "mexico mx"], ["🇨🇴", "colombia co"],
      ["🇨🇱", "chile cl"], ["🇺🇾", "uruguai uy"], ["🇫🇷", "franca france fr"], ["🇩🇪", "alemanha germany de"],
      ["🇮🇹", "italia italy it"], ["🇯🇵", "japao japan jp"], ["🇰🇷", "coreia korea kr"], ["🇨🇦", "canada ca"],
      ["🇦🇺", "australia au"], ["🇳🇱", "holanda nl"], ["🇧🇪", "belgica be"], ["🇨🇭", "suica ch"],
      ["🏁", "chegada corrida flag"], ["🚩", "bandeira vermelha"], ["🏳️‍🌈", "arco iris orgulho pride lgbt"], ["🏴", "bandeira preta"]
    ]
  }
];

function loadRecentEmojis() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr.slice(0, 32);
    }
  } catch {}
  return [...DEFAULT_RECENTS];
}

function recordRecentEmoji(emoji) {
  if (!emoji) return;
  const list = loadRecentEmojis().filter(e => e !== emoji);
  list.unshift(emoji);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 32)));
  } catch {}
}

let activePickerEl = null;
let activeCleanup = null;

export function closeFullEmojiPicker() {
  if (activeCleanup) {
    try { activeCleanup(); } catch {}
    activeCleanup = null;
  }
  if (activePickerEl) {
    activePickerEl.remove();
    activePickerEl = null;
  }
}

/**
 * Opens the full categorized & searchable Emoji Picker anchored near anchorEl.
 * Calls onSelect(emoji) when the user clicks an emoji.
 */
export function openFullEmojiPicker(anchorEl, onSelect, { keepOpen = false } = {}) {
  // Toggle closed if clicking the exact same anchor
  if (activePickerEl && activePickerEl._anchorEl === anchorEl) {
    closeFullEmojiPicker();
    return;
  }
  closeFullEmojiPicker();

  let activeTab = "faces";
  let searchQuery = "";

  const picker = document.createElement("div");
  picker.className = "emoji-picker-full glass-strong";
  picker._anchorEl = anchorEl;
  picker.style.cssText = "position:fixed;z-index:4500;";
  document.body.appendChild(picker);
  activePickerEl = picker;

  const positionPicker = () => {
    const pw = 326;
    const ph = 360;
    const rect = anchorEl?.getBoundingClientRect?.() || { left: 120, top: 120, bottom: 150, right: 150 };
    const left = Math.max(10, Math.min(window.innerWidth - pw - 10, rect.left));
    const top = rect.bottom + ph + 10 > window.innerHeight
      ? Math.max(10, rect.top - ph - 8)
      : rect.bottom + 6;
    picker.style.left = `${left}px`;
    picker.style.top = `${top}px`;
  };

  const renderGrid = () => {
    const grid = picker.querySelector(".emoji-grid");
    const titleEl = picker.querySelector(".emoji-cat-title");
    if (!grid) return;

    const q = searchQuery.trim().toLowerCase();
    let list = [];

    if (q) {
      if (titleEl) titleEl.textContent = `Resultados para "${searchQuery.trim()}"`;
      const seen = new Set();
      for (const cat of EMOJI_CATEGORIES) {
        if (cat.id === "recent") continue;
        for (const [em, kw] of cat.items) {
          if (seen.has(em)) continue;
          if (kw.includes(q) || em.includes(q) || cat.label.toLowerCase().includes(q)) {
            seen.add(em);
            list.push([em, kw]);
          }
        }
      }
    } else if (activeTab === "recent") {
      if (titleEl) titleEl.textContent = "Usados Recentemente";
      list = loadRecentEmojis().map(em => [em, "recente"]);
    } else {
      const cat = EMOJI_CATEGORIES.find(c => c.id === activeTab) || EMOJI_CATEGORIES[1];
      if (titleEl) titleEl.textContent = cat.label;
      list = cat.items;
    }

    if (!list.length) {
      grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:24px 8px;font-size:12px;color:var(--muted);">Nenhum emoji encontrado.</div>`;
      return;
    }

    grid.innerHTML = list.map(([em, kw]) => `
      <button type="button" class="emoji-cell-btn" data-em="${esc(em)}" title="${esc(kw.split(" ")[0] || em)}">${em}</button>
    `).join("");

    grid.querySelectorAll("[data-em]").forEach(btn => {
      btn.onmousedown = (e) => {
        e.preventDefault();
        const em = btn.dataset.em;
        recordRecentEmoji(em);
        if (typeof onSelect === "function") onSelect(em);
        if (!keepOpen) closeFullEmojiPicker();
      };
    });
  };

  picker.innerHTML = `
    <div class="emoji-search-wrap">
      <span class="emoji-search-icon">${svgIcon("search", 13)}</span>
      <input type="text" class="emoji-search" placeholder="Buscar emoji (ex: fogo, festa, heart, ok)..." autocomplete="off">
    </div>
    <div class="emoji-tabs" role="tablist">
      ${EMOJI_CATEGORIES.map(c => `
        <button type="button" class="emoji-tab-btn ${c.id === activeTab ? "active" : ""}" data-ecat="${c.id}" title="${esc(c.label)}" aria-label="${esc(c.label)}">
          ${svgIcon(c.icon, 14)}
        </button>
      `).join("")}
    </div>
    <div class="emoji-cat-title">Rostos</div>
    <div class="emoji-grid"></div>
  `;

  positionPicker();
  renderGrid();

  const searchInp = picker.querySelector(".emoji-search");
  searchInp.oninput = (e) => {
    searchQuery = e.target.value;
    renderGrid();
  };

  picker.querySelectorAll("[data-ecat]").forEach(btn => {
    btn.onmousedown = (e) => {
      e.preventDefault();
      activeTab = btn.dataset.ecat;
      searchQuery = "";
      searchInp.value = "";
      picker.querySelectorAll("[data-ecat]").forEach(b => b.classList.toggle("active", b.dataset.ecat === activeTab));
      renderGrid();
    };
  });

  const onDocMouseDown = (e) => {
    if (!picker.contains(e.target) && e.target !== anchorEl && !anchorEl?.contains?.(e.target)) {
      closeFullEmojiPicker();
    }
  };
  const onDocKeyDown = (e) => {
    if (e.key === "Escape") closeFullEmojiPicker();
  };

  document.addEventListener("mousedown", onDocMouseDown);
  document.addEventListener("keydown", onDocKeyDown);
  activeCleanup = () => {
    document.removeEventListener("mousedown", onDocMouseDown);
    document.removeEventListener("keydown", onDocKeyDown);
  };

  setTimeout(() => searchInp.focus(), 20);
}
