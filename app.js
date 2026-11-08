(() => {
  'use strict';

  // Android fica como era antes dos ajustes feitos para o iPhone
  const ANDROID = /Android/i.test(navigator.userAgent);
  if (ANDROID) {
    document.documentElement.classList.add('android');
    // instalado no Android abre em tela cheia: sem faixa branca atrás da barrinha de gestos
    document.querySelector('link[rel="manifest"]').href = 'manifest-android.webmanifest';
  }
  // lido ao abrir, antes de entrar em tela cheia (depois disso a consulta muda de resposta)
  const ANDROID_INSTALLED = ANDROID && !matchMedia('(display-mode: browser)').matches;

  const MIN_DICE = 1;
  const MAX_DICE = 40;
  const MAX_FACES = 50;
  const STEP_MS = { slow: 170, normal: 115, fast: 75 };

  // ---------- Cores ----------
  const COLORS = {
    multi:  { name: 'Multi-colorido' },
    black:  { name: 'Preto', hex: '#141416' },
    dark:   { name: 'Escuro', hex: '#2c2d31' },
    white:  { name: 'Branco', hex: '#ffffff' },
    light:  { name: 'Claro', hex: '#dcdde1' },
    red:    { name: 'Vermelho', hex: '#e2504c' },
    orange: { name: 'Laranja', hex: '#d9914a' },
    yellow: { name: 'Amarelo', hex: '#cfc65e' },
    green:  { name: 'Verde', hex: '#8cc65a' },
    blue:   { name: 'Azul', hex: '#6db3cf' },
    purple: { name: 'Roxo', hex: '#8b62c6' },
    sage:   { name: 'Sálvia Verde', hex: '#79ae84' },
    pink:   { name: 'Rosa', hex: '#cf55c6' },
    brown:  { name: 'Marrom', hex: '#7e5530' },
  };
  const MULTI = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'].map((k) => COLORS[k].hex);
  const PIPS = {
    black:   { name: 'Preto', css: 'rgba(0,0,0,.85)' },
    white:   { name: 'Branco', css: '#ffffff' },
    lighten: { name: 'Clarear', css: 'rgba(255,255,255,.62)' },
    darken:  { name: 'Escurecer', css: 'rgba(0,0,0,.3)' },
  };
  const RANGES = ['1-4', '1-6', '1-8', '1-10', '1-12', '1-20', '1-100'];

  // ---------- Estado (salvo no aparelho) ----------
  const emptyFace = () => ({ text: '', emoji: '', img: '' });
  const DEFAULTS = {
    count: 1, range: '1-6', min: 1, max: 6,
    custom: false, faces: Array.from({ length: 6 }, emptyFace),
    style: 'pips', sameColor: false, color: 'multi', pip: 'lighten', outline: false,
    // com "Reduzir movimento" ligado no sistema, começa em "Reduzida"; depois vale o que a pessoa escolher no app
    anim: !ANDROID && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full', speed: 'normal', shake: false, tap: true, lock: false,
    sound: true, vibrate: true, total: false,
  };
  const CONFIG_KEYS = ['count', 'range', 'min', 'max', 'custom', 'faces', 'style', 'sameColor', 'color', 'pip', 'outline'];
  const DIE_KEYS = ['range', 'min', 'max', 'custom', 'faces', 'style'];

  const store = {
    get(k, f) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : f; } catch { return f; } },
    set(k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; }
    },
  };
  const state = { ...DEFAULTS, ...store.get('dados.v2', {}) };

  // ---------- Banco SQLite (roda num Worker, arquivo salvo no aparelho) ----------
  const DB = (() => {
    let worker = null;
    let persistent = false;
    let seq = 0;
    const pending = new Map();

    function call(type, args, transfer) {
      if (!worker) return Promise.reject(new Error('Banco indisponível'));
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, type, args }, transfer || []);
      });
    }

    async function init() {
      if (!('Worker' in window) || !navigator.storage?.getDirectory) return false;
      try {
        worker = new Worker('db-worker.js', { type: 'module' });
        worker.onmessage = (e) => {
          const p = pending.get(e.data.id);
          if (!p) return;
          pending.delete(e.data.id);
          if (e.data.ok) p.resolve(e.data.result); else p.reject(new Error(e.data.error));
        };
        worker.onerror = () => pending.forEach((p) => p.reject(new Error('Falha no banco')));
        const status = await Promise.race([
          call('init'),
          new Promise((r) => setTimeout(() => r({ persistent: false, error: 'tempo esgotado' }), 6000)),
        ]);
        persistent = !!status?.persistent;
        if (!persistent) console.warn('SQLite indisponível, usando armazenamento simples:', status?.error);
      } catch (err) {
        console.warn('SQLite indisponível:', err);
        persistent = false;
      }
      if (!persistent && worker) { worker.terminate(); worker = null; }
      return persistent;
    }

    return { init, call, get on() { return persistent; } };
  })();

  let saveTimer;
  const save = () => {
    if (DB.on) {
      // cópia leve (sem fotos) no navegador + gravação no SQLite
      store.set('dados.v2', { ...state, faces: state.faces.map((f) => ({ ...f, img: '' })) });
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => DB.call('saveState', state).catch((e) => console.warn(e)), 150);
    } else if (!store.set('dados.v2', state)) {
      alert('Não deu para salvar: o armazenamento do navegador está cheio (fotos ocupam bastante espaço).');
    }
  };

  let dice = [];      // { value, color, locked }
  let tiles = [];
  let rolling = false;

  // ---------- Sorteio justo ----------
  function randInt(n) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return (buf[0] % n) + 1;
  }
  const pick = (list) => list[randInt(list.length) - 1];

  function randomValue() {
    if (state.custom) return randInt(state.faces.length);
    return state.min + randInt(state.max - state.min + 1) - 1;
  }
  function colorFor(shared) {
    if (state.color !== 'multi') return COLORS[state.color].hex;
    return state.sameColor ? shared : pick(MULTI);
  }

  // texto "visível" (emoji composto conta como 1)
  const seg = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter('pt', { granularity: 'grapheme' }) : null;
  const graphemes = (t) => (seg ? [...seg.segment(t)].length : [...t].length);

  const $ = (id) => document.getElementById(id);
  const board = $('board');
  const sheet = $('settings');

  // ---------- Aparelho (iPhone/iPad têm regras próprias) ----------
  const IOS = /iP(hone|ad|od)/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPad se apresenta como Mac
  const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const root = document.documentElement;
  const SAFARI_26 = IOS && Number(/Version\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 26;
  // iPhone não tem tela cheia para páginas; no app instalado ela já é cheia
  const canFullscreen = ANDROID || !STANDALONE && !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  // iOS não tem navigator.vibrate; no iOS 18+ um "switch" nativo dá um toque háptico
  const canHaptic = !!navigator.vibrate || (IOS && 'switch' in document.createElement('input'));
  const needsMotionPermission = typeof DeviceMotionEvent !== 'undefined'
    && typeof DeviceMotionEvent.requestPermission === 'function';

  // iOS 26: no Safari o app não abre, só mostra como adicionar à Tela de Início.
  // Aberto pelo ícone da Tela de Início (STANDALONE), funciona normalmente.
  if (SAFARI_26 && !STANDALONE) {
    document.body.classList.add('gated');
    $('iosGate').hidden = false;
    return;
  }

  // ================= TELA INICIAL =================

  // divide a tela em retângulos o mais quadrados possível
  function rowsFor(n, w, h) {
    let best = { cols: 1, score: Infinity };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const score = Math.abs(Math.log((w / cols) / (h / rows)));
      if (score < best.score - 1e-9) best = { cols, score };
    }
    const rows = Math.ceil(n / best.cols);
    return Array.from({ length: rows }, (_, r) => Math.floor(n / rows) + (r < n % rows ? 1 : 0));
  }

  const usePips = () => !state.custom && state.style === 'pips' && state.min >= 1 && state.max <= 6;

  // monta o conteúdo de uma face
  function content(value) {
    if (state.custom) {
      const f = state.faces[value - 1] || emptyFace();
      if (!f.img && !f.emoji && !f.text) return el('span', 'num', String(value));
      const box = el('div', 'custom' + (f.img || f.emoji ? ' with-media' : ''));
      if (f.img) { const img = document.createElement('img'); img.src = f.img; img.alt = ''; box.appendChild(img); }
      else if (f.emoji) box.appendChild(el('span', 'emoji', f.emoji));
      if (f.text) {
        const w = el('span', 'word', f.text);
        w.style.setProperty('--len', Math.max(2, ...f.text.split(/\s+/).map(graphemes)));
        box.appendChild(w);
      }
      return box;
    }
    if (usePips()) {
      const face = el('div', 'face');
      face.dataset.v = value;
      face.innerHTML = '<i></i>'.repeat(9);
      return face;
    }
    return el('span', 'num', String(value));
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function makeLayer(value, color) {
    const layer = el('div', 'layer');
    layer.style.setProperty('--c', color);
    layer.appendChild(content(value));
    return layer;
  }

  const LOCK_SVG = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

  function paintTile(i) {
    const t = tiles[i];
    const d = dice[i];
    t.textContent = '';
    t.appendChild(makeLayer(d.value, d.color));
    t.classList.toggle('locked', !!d.locked);
    if (d.locked) { const l = el('span', 'lock'); l.innerHTML = LOCK_SVG; t.appendChild(l); }
  }

  function layout() {
    board.textContent = '';
    tiles = [];
    for (const size of rowsFor(dice.length, board.clientWidth || innerWidth, board.clientHeight || innerHeight)) {
      const row = el('div', 'board-row');
      for (let j = 0; j < size; j++) {
        const t = el('div', 'tile');
        t.dataset.i = tiles.length;
        row.appendChild(t);
        tiles.push(t);
      }
      board.appendChild(row);
    }
    dice.forEach((_, i) => paintTile(i));
    document.body.classList.toggle('outline', state.outline);
    document.documentElement.style.setProperty('--pip', PIPS[state.pip].css);
    updateTotal();
    label();
    tintButtons();
    paintChrome();
  }

  // barras do sistema (relógio em cima, barra do Safari embaixo) com a cor dos dados:
  // o Safari usa a cor de fundo dos elementos fixos e da página; Android e iOS antigos usam theme-color
  let themeMeta;
  function paintChrome(top = dice[0]?.color, bottom) {
    if (ANDROID) {
      // no Android a barra do sistema fica sempre na cor escura do app
      if (!themeMeta) {
        themeMeta = document.createElement('meta');
        themeMeta.name = 'theme-color';
        themeMeta.content = '#1e1f24';
        document.head.appendChild(themeMeta);
      }
      return;
    }
    if (!top) return;
    if (!bottom) {
      const rows = board.children;
      const last = rows[rows.length - 1]?.firstElementChild;
      bottom = last ? dice[Number(last.dataset.i)]?.color || top : top;
    }
    board.style.backgroundColor = top;
    document.body.style.backgroundColor = top;
    root.style.backgroundColor = bottom; // aparece em qualquer sobra no rodapé (app instalado)

    // Android e iOS até o 18 usam theme-color. No Safari 26 a tag fica de fora de propósito,
    // para ele pintar as barras com as faixas abaixo e o fundo da página.
    if (!SAFARI_26) {
      if (!themeMeta) {
        themeMeta = document.createElement('meta');
        themeMeta.name = 'theme-color';
        document.head.appendChild(themeMeta);
      }
      themeMeta.content = top;
    }

    // Safari 26: ele lê a cor de elementos fixos encostados nas bordas e só relê quando
    // esses elementos mudam de verdade; por isso as faixas são recriadas a cada lançamento.
    if (!STANDALONE) {
      for (const [side, color] of [['top', top], ['bottom', bottom]]) {
        document.querySelector(`.edge.${side}`)?.remove();
        const strip = el('div', `edge ${side}`);
        strip.style.backgroundColor = color;
        strip.addEventListener('click', forwardTap);
        document.body.appendChild(strip);
      }
    }
  }
  // um toque na faixa vale como toque no dado embaixo dela
  function forwardTap(e) {
    const tile = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList?.contains('tile'));
    (tile || board).click();
  }

  // cada botão da barra usa um tom mais escuro do dado que está atrás dele
  const barButtons = [...document.querySelectorAll('.bar .round')];
  function tintButtons() {
    for (const b of barButtons) {
      const r = b.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const tile = tiles.find((t) => {
        const q = t.getBoundingClientRect();
        return x >= q.left && x < q.right && y >= q.top && y < q.bottom;
      });
      const layer = tile && tile.lastElementChild?.classList.contains('layer')
        ? tile.lastElementChild : tile?.querySelector('.layer:last-of-type');
      if (layer) b.style.setProperty('--under', layer.style.getPropertyValue('--c'));
    }
  }

  function updateTotal() {
    const e = $('total');
    e.hidden = !state.total || state.custom || dice.length < 2;
    e.textContent = `Total ${dice.reduce((a, d) => a + d.value, 0)}`;
  }

  function shown(v) {
    if (!state.custom) return String(v);
    const f = state.faces[v - 1] || {};
    return f.text || f.emoji || (f.img ? 'foto' : String(v));
  }
  function label() {
    board.setAttribute('aria-label', `Dados: ${dice.map((d) => shown(d.value) + (d.locked ? ' (travado)' : '')).join(', ')}`);
  }

  // ---------- Som (gerado na hora, sem arquivos) ----------
  // No iOS o áudio só toca depois de um toque na tela e "dorme" quando o app vai
  // para segundo plano; por isso ele é destravado e retomado a cada toque.
  let audio;
  let clicks = [];
  let audioReady = false;
  try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* sem suporte */ }

  function audioCtx() {
    if (!audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audio = new AC();
      // alguns ruídos curtos prontos (mais leve que criar a cada batida)
      clicks = Array.from({ length: 4 }, () => {
        const buf = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.03), audio.sampleRate);
        const data = buf.getChannelData(0);
        for (let s = 0; s < data.length; s++) data[s] = (Math.random() * 2 - 1) * (1 - s / data.length) ** 3;
        return buf;
      });
    }
    if (audio.state !== 'running') audio.resume().catch(() => {});
    return audio;
  }

  function unlockAudio() {
    if (!state.sound || (audioReady && audio?.state === 'running')) return;
    const a = audioCtx();
    if (!a) return;
    // um som vazio dentro do toque libera o áudio no Safari
    const src = a.createBufferSource();
    src.buffer = a.createBuffer(1, 1, a.sampleRate);
    src.connect(a.destination);
    src.start(0);
    audioReady = true;
  }
  ['touchend', 'pointerup', 'keydown'].forEach((t) => addEventListener(t, unlockAudio, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) audioReady = false; // ao voltar, destrava de novo
  });

  function rattle(ms) {
    if (!state.sound) return;
    try {
      const a = audioCtx();
      if (!a) return;
      const now = a.currentTime + 0.02;
      const hits = Math.min(10, 3 + dice.length);
      for (let i = 0; i < hits; i++) {
        const t = now + (i / hits) * (ms / 1000) * (0.6 + Math.random() * 0.4);
        const src = a.createBufferSource();
        src.buffer = clicks[i % clicks.length];
        const band = a.createBiquadFilter();
        band.type = 'bandpass';
        band.frequency.value = 1800 + Math.random() * 2600;
        band.Q.value = 3;
        const gain = a.createGain();
        gain.gain.value = 0.5;
        src.connect(band).connect(gain).connect(a.destination);
        src.start(t);
      }
    } catch { /* sem áudio */ }
  }

  // ---------- Vibração ----------
  let hapticSwitch;
  function haptic(ms) {
    if (!state.vibrate || !canHaptic) return;
    if (navigator.vibrate) { navigator.vibrate(ms); return; }
    // iOS 18+: clicar num interruptor nativo escondido gera o toque do Taptic Engine
    if (!hapticSwitch) {
      hapticSwitch = document.createElement('label');
      hapticSwitch.ariaHidden = 'true';
      hapticSwitch.style.display = 'none';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      hapticSwitch.appendChild(input);
      document.body.appendChild(hapticSwitch);
    }
    try { hapticSwitch.click(); } catch { /* sem háptico */ }
  }

  // ---------- Rolagem: o dado "vira" de lado algumas vezes até parar ----------
  function slide(tile, layer, ms, easing) {
    const old = tile.querySelector('.layer:last-of-type');
    tile.insertBefore(layer, tile.querySelector('.lock'));
    // as barras do sistema acompanham cada cor que entra no giro
    const bottomTile = board.lastElementChild?.firstElementChild;
    if (tile === tiles[0] || tile === bottomTile) {
      const colorOf = (t) => t?.querySelector('.layer:last-of-type')?.style.getPropertyValue('--c');
      paintChrome(colorOf(tiles[0]), colorOf(bottomTile));
    }
    layer.style.transformOrigin = '0 50%';
    if (old) old.style.transformOrigin = '100% 50%';
    const opts = { duration: ms, easing, fill: 'forwards' };
    const a = layer.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], opts);
    const b = old?.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], opts);
    return Promise.all([a.finished, b?.finished]).then(() => {
      old?.remove();
      layer.getAnimations().forEach((x) => x.cancel());
    });
  }

  async function roll() {
    if (rolling) return;
    const which = dice.map((d, i) => i).filter((i) => !dice[i].locked);
    if (!which.length) return;
    rolling = true;

    const shared = pick(MULTI);
    const result = dice.map((d, i) => (which.includes(i) ? { ...d, value: randomValue(), color: colorFor(shared) } : d));

    // vale sempre a escolha feita no app (Completa / Reduzida / Nenhuma)
    const off = state.anim === 'none' || (ANDROID && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const steps = off ? 0 : state.anim === 'reduced' ? 1 : 3 + randInt(2);
    const step = STEP_MS[state.speed] || STEP_MS.normal;
    const totalMs = Math.max(150, steps * step + step * 1.4);

    rattle(totalMs);
    haptic(25);

    if (steps === 0) {
      dice = result;
      which.forEach(paintTile);
    } else {
      const ticker = setInterval(tintButtons, 60);
      await Promise.all(which.map(async (i) => {
        for (let k = 1; k < steps; k++) {
          const s = pick(MULTI);
          await slide(tiles[i], makeLayer(randomValue(), colorFor(s)), step, 'linear');
        }
        await slide(tiles[i], makeLayer(result[i].value, result[i].color), step * 1.6, 'cubic-bezier(.2,.7,.3,1)');
      }));
      clearInterval(ticker);
      dice = result;
    }

    if (navigator.vibrate) haptic(12); // no iOS um toque só, no começo
    tintButtons();
    paintChrome();
    updateTotal();
    label();
    rolling = false;

    if (DB.on) {
      DB.call('addRoll', {
        dice: dice.length,
        mode: state.custom ? 'personalizado' : 'numero',
        results: dice.map((d) => shown(d.value)),
        total: state.custom ? null : dice.reduce((a, d) => a + d.value, 0),
      }).catch((e) => console.warn(e));
    }
  }

  function setCount(n) {
    n = Math.max(MIN_DICE, Math.min(MAX_DICE, n));
    if (n !== dice.length) {
      const shared = pick(MULTI);
      while (dice.length < n) dice.push({ value: randomValue(), color: colorFor(shared), locked: false });
      dice.length = n;
      state.count = n;
      save();
      layout();
    }
    sync();
  }

  // valores e cores novos, sem animação (ao trocar opções)
  function refresh() {
    const shared = pick(MULTI);
    dice = dice.map((d) => ({ value: randomValue(), color: colorFor(shared), locked: false }));
    save();
    layout();
    sync();
  }
  // só repinta (sem sortear de novo)
  function repaint() { save(); layout(); sync(); }

  // ================= MENU =================
  function fillSelect(sel, items) {
    sel.innerHTML = items.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  }
  function textOf(sel) { return sel.options[sel.selectedIndex]?.textContent || ''; }

  function sync() {
    $('minusBtn').disabled = state.count <= MIN_DICE;
    $('plusBtn').disabled = state.count >= MAX_DICE;

    $('countSel').value = String(state.count);
    $('countVal').textContent = textOf($('countSel'));

    $('customToggle').checked = state.custom;
    $('rangeRow').hidden = state.custom;
    $('rangeSel').value = state.range;
    $('rangeVal').textContent = state.range === 'custom' ? `${state.min} - ${state.max}` : textOf($('rangeSel'));
    $('rangeCustom').hidden = state.custom || state.range !== 'custom';
    if (document.activeElement !== $('minInput')) $('minInput').value = state.min;
    if (document.activeElement !== $('maxInput')) $('maxInput').value = state.max;
    $('facesRow').hidden = !state.custom;
    const defined = state.faces.filter((f) => f.text || f.emoji || f.img).length;
    $('facesVal').textContent = defined ? `${defined} de ${state.faces.length} definidos` : 'Nenhum definido';

    $('styleSel').value = state.style;
    $('styleVal').textContent = textOf($('styleSel'));
    $('sameColorToggle').checked = state.sameColor;
    $('colorSel').value = state.color;
    $('colorVal').textContent = COLORS[state.color].name;
    $('pipSel').value = state.pip;
    $('pipVal').textContent = PIPS[state.pip].name;
    $('outlineToggle').checked = state.outline;
    $('fullscreenToggle').checked = !!fsElement();
    // o app instalado no Android já abre em tela cheia, então a opção não faria nada lá
    $('fullscreenToggle').closest('.item').hidden = !canFullscreen || ANDROID_INSTALLED;

    $('animSel').value = state.anim;
    $('animVal').textContent = textOf($('animSel'));
    $('speedSel').value = state.speed;
    $('speedVal').textContent = textOf($('speedSel'));
    $('shakeToggle').checked = state.shake;
    $('tapToggle').checked = state.tap;
    $('tapToggle').disabled = state.lock;
    $('lockToggle').checked = state.lock;

    $('soundToggle').checked = state.sound;
    $('vibrateToggle').checked = state.vibrate;
    $('vibrateToggle').closest('.item').hidden = !canHaptic;
    $('totalToggle').checked = state.total;
  }

  fillSelect($('countSel'), Array.from({ length: MAX_DICE }, (_, i) => [i + 1, `${i + 1} ${i ? 'Dados' : 'Dado'}`]));
  fillSelect($('rangeSel'), [['custom', 'Personalizado (defina abaixo)'], ...RANGES.map((r) => [r, r.replace('-', ' - ')])]);
  fillSelect($('colorSel'), Object.entries(COLORS).map(([k, c]) => [k, (k === 'multi' ? '🌈 ' : '● ') + c.name]));

  // seções que abrem e fecham
  sheet.querySelectorAll('.head').forEach((h) => h.addEventListener('click', () => {
    const open = h.getAttribute('aria-expanded') !== 'true';
    h.setAttribute('aria-expanded', String(open));
    $(`sec-${h.dataset.sec}`).hidden = !open;
  }));

  $('settingsBtn').addEventListener('click', () => { sync(); sheet.showModal(); });
  // tocar fora da folha fecha
  sheet.addEventListener('click', (e) => {
    if (e.target !== sheet) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
  });

  $('countSel').addEventListener('change', (e) => setCount(Number(e.target.value)));

  $('customToggle').addEventListener('change', (e) => { state.custom = e.target.checked; refresh(); });
  $('rangeSel').addEventListener('change', (e) => {
    state.range = e.target.value;
    if (state.range !== 'custom') [state.min, state.max] = state.range.split('-').map(Number);
    refresh();
  });
  const applyRange = () => {
    let min = Math.round(Number($('minInput').value));
    let max = Math.round(Number($('maxInput').value));
    if (!Number.isFinite(min)) min = state.min;
    if (!Number.isFinite(max)) max = state.max;
    min = Math.max(0, Math.min(9999, min));
    max = Math.max(1, Math.min(10000, max));
    if (max <= min) max = min + 1;
    state.min = min;
    state.max = max;
    refresh();
  };
  $('minInput').addEventListener('change', applyRange);
  $('maxInput').addEventListener('change', applyRange);

  $('styleSel').addEventListener('change', (e) => { state.style = e.target.value; repaint(); });
  $('sameColorToggle').addEventListener('change', (e) => { state.sameColor = e.target.checked; refresh(); });
  $('colorSel').addEventListener('change', (e) => { state.color = e.target.value; refresh(); });
  $('pipSel').addEventListener('change', (e) => { state.pip = e.target.value; repaint(); });
  $('outlineToggle').addEventListener('change', (e) => { state.outline = e.target.checked; repaint(); });
  $('fullscreenToggle').addEventListener('change', async (e) => {
    try {
      if (e.target.checked) await (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
      else if (fsElement()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } catch { /* o navegador recusou */ }
    sync();
  });
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);

  $('animSel').addEventListener('change', (e) => { state.anim = e.target.value; save(); sync(); });
  $('speedSel').addEventListener('change', (e) => { state.speed = e.target.value; save(); sync(); });
  $('tapToggle').addEventListener('change', (e) => { state.tap = e.target.checked; save(); sync(); });
  $('lockToggle').addEventListener('change', (e) => {
    state.lock = e.target.checked;
    if (state.lock) state.tap = false;
    else dice.forEach((d) => { d.locked = false; });
    repaint();
  });
  $('shakeToggle').addEventListener('change', async (e) => {
    if (e.target.checked && needsMotionPermission) {
      if (!(await askMotion())) {
        e.target.checked = false;
        if (!isSecureContext) alert('No iPhone/iPad, "Agite para rolar" só funciona com o site aberto em https.');
      }
    }
    state.shake = e.target.checked;
    save();
  });

  // iOS pede permissão do sensor de movimento a cada abertura do app, e só dentro de um toque
  let motionGranted = !needsMotionPermission;
  async function askMotion() {
    try { motionGranted = (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch { motionGranted = false; }
    return motionGranted;
  }
  if (needsMotionPermission) {
    addEventListener('pointerup', function again() {
      if (motionGranted) { removeEventListener('pointerup', again); return; }
      if (state.shake && !document.querySelector('dialog[open]')) askMotion();
    }, { passive: true });
  }
  $('soundToggle').addEventListener('change', (e) => { state.sound = e.target.checked; save(); });
  $('vibrateToggle').addEventListener('change', (e) => { state.vibrate = e.target.checked; save(); });
  $('totalToggle').addEventListener('change', (e) => { state.total = e.target.checked; save(); updateTotal(); });

  // ================= EDITOR DE FACES =================
  const editor = $('faceEditor');
  let draft = [];
  let fi = 0;

  function openEditor() {
    draft = state.faces.map((f) => ({ ...f }));
    fi = 0;
    resetFaceUi();
    renderEditor();
    editor.showModal();
  }

  function renderEditor() {
    const f = draft[fi];
    const n = fi + 1;
    $('faceTitle').textContent = `Valor do dado ${n} de ${draft.length}`;
    $('faceHint').textContent = `Defina uma imagem e/ou texto para exibir em vez de ${n}; se nenhum estiver definido, ${n} será exibido.`;
    $('facePrev').disabled = fi === 0;
    $('faceNext').disabled = fi >= draft.length - 1;
    const prev = $('facePreview');
    prev.textContent = '';
    if (f.img) { const img = document.createElement('img'); img.src = f.img; img.alt = ''; prev.appendChild(img); }
    else if (f.emoji) prev.appendChild(el('span', 'emoji', f.emoji));
    else prev.appendChild(el('span', 'placeholder'));
    const pending = ANDROID ? '' : editor.dataset.pick || '';
    const type = f.img ? 'photo' : f.emoji ? 'emoji' : pending || 'none';
    $('imgTypeSel').value = type;
    $('imgTypeVal').textContent = f.img ? 'Foto' : f.emoji ? 'Emoji'
      : pending === 'camera' ? 'Câmera' : pending === 'photo' ? 'Biblioteca de fotos' : 'Sem imagem';
    // botões visíveis: no iOS o seletor nem sempre consegue abrir a galeria sozinho
    $('pickRow').hidden = ANDROID || !(f.img || pending);
    $('emojiField').hidden = type !== 'emoji' && !$('emojiField').dataset.forced;
    $('emojiInput').value = f.emoji;
    $('textLabel').textContent = `Texto do valor ${n}`;
    $('textInput').value = f.text;
    $('textCount').textContent = `${f.text.length}/25`;
    $('facesCount').textContent = `Valores dos dados: ${draft.length}`;
    $('facesMinus').disabled = draft.length <= 1;
    $('facesPlus').disabled = draft.length >= MAX_FACES;
  }

  // reduz a foto para não lotar o armazenamento
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 320;
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(); };
      img.src = url;
    });
  }

  $('facesRow').addEventListener('click', openEditor);
  const resetFaceUi = () => { delete $('emojiField').dataset.forced; delete editor.dataset.pick; };
  $('facePrev').addEventListener('click', () => { if (fi > 0) { fi--; resetFaceUi(); renderEditor(); } });
  $('faceNext').addEventListener('click', () => { if (fi < draft.length - 1) { fi++; resetFaceUi(); renderEditor(); } });
  $('imgTypeSel').addEventListener('change', (e) => {
    const f = draft[fi];
    const v = e.target.value;
    resetFaceUi();
    if (v === 'none') { f.img = ''; f.emoji = ''; }
    if (v === 'emoji') { f.img = ''; $('emojiField').dataset.forced = '1'; renderEditor(); $('emojiInput').focus(); return; }
    if (v === 'photo' || v === 'camera') {
      editor.dataset.pick = v;
      $(v === 'photo' ? 'photoInput' : 'cameraInput').click();
    }
    renderEditor();
  });
  ['photoInput', 'cameraInput'].forEach((id) => $(id).addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      draft[fi].img = await loadImage(file);
      draft[fi].emoji = '';
      delete editor.dataset.pick;
    } catch { alert('Não deu para abrir essa imagem.'); }
    renderEditor();
  }));
  $('emojiInput').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    draft[fi].emoji = seg ? ([...seg.segment(v)][0]?.segment || '') : [...v][0] || '';
    draft[fi].img = '';
    renderEditor();
    $('emojiInput').focus();
  });
  $('textInput').addEventListener('input', (e) => {
    draft[fi].text = e.target.value.slice(0, 25);
    $('textCount').textContent = `${draft[fi].text.length}/25`;
  });
  $('facesMinus').addEventListener('click', () => {
    if (draft.length <= 1) return;
    draft.pop();
    fi = Math.min(fi, draft.length - 1);
    renderEditor();
  });
  $('facesPlus').addEventListener('click', () => {
    if (draft.length >= MAX_FACES) return;
    draft.push(emptyFace());
    fi = draft.length - 1;
    renderEditor();
  });
  $('faceCancel').addEventListener('click', () => editor.close());
  $('faceSave').addEventListener('click', () => {
    state.faces = draft;
    state.custom = true;
    editor.close();
    refresh();
  });

  // ================= SALVAR / CARREGAR =================
  const presetsDlg = $('presets');
  let presetKind = 'config';
  let presetItems = [];
  const presetKey = (kind = presetKind) => (kind === 'config' ? 'dados.configs' : 'dados.dice');
  const presetKeys = () => (presetKind === 'config' ? CONFIG_KEYS : DIE_KEYS);

  // mesma interface com SQLite ou, se ele faltar, com o armazenamento simples
  const Presets = {
    async list(kind) {
      if (DB.on) return DB.call('listPresets', kind);
      return store.get(presetKey(kind), []).map((p, i) => ({ id: i, name: p.name, data: p.data }));
    },
    async save(kind, name, data) {
      if (DB.on) return DB.call('savePreset', { kind, name, data });
      const items = store.get(presetKey(kind), []);
      const at = items.findIndex((p) => p.name === name);
      if (at >= 0) items[at].data = data; else items.unshift({ name, data });
      if (!store.set(presetKey(kind), items)) throw new Error('Armazenamento cheio');
      return true;
    },
    async remove(kind, id) {
      if (DB.on) return DB.call('deletePreset', id);
      const items = store.get(presetKey(kind), []);
      items.splice(id, 1);
      store.set(presetKey(kind), items);
      return true;
    },
  };

  function describe(cfg) {
    const vals = cfg.custom ? `${cfg.faces.length} valores personalizados` : `${cfg.min} - ${cfg.max}`;
    return presetKind === 'config'
      ? `${cfg.count} ${cfg.count === 1 ? 'dado' : 'dados'} · ${vals} · ${COLORS[cfg.color]?.name || ''}`
      : vals;
  }

  async function renderPresets() {
    const list = $('presetList');
    let items = [];
    try { items = await Presets.list(presetKind); } catch (e) { console.warn(e); }
    presetItems = items;
    list.textContent = '';
    items.forEach((p) => {
      const row = el('div', 'preset');
      const txt = el('span', 'txt', p.name);
      txt.appendChild(el('small', null, describe(p.data)));
      const load = el('button', null, 'Carregar');
      load.dataset.load = p.id;
      const del = el('button', 'del', 'Excluir');
      del.dataset.del = p.id;
      row.append(txt, load, del);
      list.appendChild(row);
    });
    $('presetEmpty').hidden = items.length > 0;
  }

  function openPresets(kind, saving) {
    presetKind = kind;
    $('presetTitle').textContent = saving
      ? (kind === 'config' ? 'Salvar configuração atual' : 'Salvar um dado')
      : (kind === 'config' ? 'Configurações salvas' : 'Dados salvos');
    $('presetForm').hidden = !saving;
    $('presetName').value = '';
    renderPresets();
    presetsDlg.showModal();
    if (saving) $('presetName').focus();
  }

  sheet.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', () => openPresets(b.dataset.save, true)));
  sheet.querySelectorAll('[data-load]').forEach((b) => b.addEventListener('click', () => openPresets(b.dataset.load, false)));
  $('presetClose').addEventListener('click', () => presetsDlg.close());

  $('presetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('presetName').value.trim() || `${presetKind === 'config' ? 'Configuração' : 'Dado'} ${presetItems.length + 1}`;
    const data = structuredClone(Object.fromEntries(presetKeys().map((k) => [k, state[k]])));
    try { await Presets.save(presetKind, name, data); } catch { alert('Não deu para salvar: armazenamento cheio.'); return; }
    $('presetName').value = '';
    $('presetForm').hidden = true;
    $('presetTitle').textContent = presetKind === 'config' ? 'Configurações salvas' : 'Dados salvos';
    renderPresets();
  });

  $('presetList').addEventListener('click', async (e) => {
    const load = e.target.closest('[data-load]');
    const del = e.target.closest('[data-del]');
    if (load) {
      const item = presetItems.find((p) => String(p.id) === load.dataset.load);
      if (!item) return;
      Object.assign(state, structuredClone(item.data));
      const shared = pick(MULTI);
      dice = Array.from({ length: state.count }, () => ({ value: randomValue(), color: colorFor(shared), locked: false }));
      presetsDlg.close();
      sheet.close();
      repaint();
    } else if (del) {
      await Presets.remove(presetKind, Number(del.dataset.del));
      renderPresets();
    }
  });

  // ================= BANCO: INFORMAÇÃO, EXPORTAR, IMPORTAR =================
  async function showDbInfo() {
    const info = $('dbInfo');
    if (!DB.on) {
      info.textContent = 'Indisponível neste navegador — usando o armazenamento simples.';
      $('exportDb').hidden = true;
      $('importDb').hidden = true;
      return;
    }
    try {
      const i = await DB.call('info');
      info.textContent = `SQLite ${i.sqlite} · ${i.rolls} lançamento${i.rolls === 1 ? '' : 's'} · ${i.presets} salvo${i.presets === 1 ? '' : 's'}`;
    } catch { info.textContent = 'Erro ao ler o banco.'; }
    $('exportDb').hidden = false;
    $('importDb').hidden = false;
  }
  sheet.querySelector('[data-sec="save"]').addEventListener('click', showDbInfo);

  // começa a exportar já no toque, para o arquivo estar pronto quando o clique acontecer
  // (o iOS só abre o "Compartilhar" se for logo depois do toque)
  let exporting = null;
  $('exportDb').addEventListener('pointerdown', () => { if (DB.on) exporting = DB.call('exportDb'); });
  $('exportDb').addEventListener('click', async () => {
    const name = `dados-${new Date().toISOString().slice(0, 10)}.sqlite`;
    try {
      const bytes = await (exporting || DB.call('exportDb'));
      exporting = null;
      const file = new File([bytes], name, { type: 'application/x-sqlite3' });
      if (IOS && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'Banco do Dados' }); return; } catch (err) {
          if (err.name === 'AbortError') return; // a pessoa fechou o menu
        }
      }
      const url = URL.createObjectURL(file);
      const a = el('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { exporting = null; alert('Não deu para exportar o banco.'); console.warn(e); }
  });
  // o seletor de arquivos do iOS esconde extensões que ele não conhece; o worker confere o arquivo
  if (IOS) $('importInput').removeAttribute('accept');
  $('importDb').addEventListener('click', () => $('importInput').click());
  $('importInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!confirm('Importar este banco vai substituir todos os dados salvos neste aparelho. Continuar?')) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const loaded = await DB.call('importDb', bytes, [bytes.buffer]);
      applyLoaded(loaded);
      showDbInfo();
    } catch (err) { alert(err.message || 'Não deu para importar esse arquivo.'); }
  });

  // aplica o que veio do banco na tela
  function applyLoaded(loaded) {
    Object.assign(state, loaded.settings);
    if (loaded.faces?.length) state.faces = loaded.faces;
    validate();
    const shared = pick(MULTI);
    dice = Array.from({ length: state.count }, () => ({ value: randomValue(), color: colorFor(shared), locked: false }));
    store.set('dados.v2', { ...state, faces: state.faces.map((f) => ({ ...f, img: '' })) });
    layout();
    sync();
  }

  // ================= TOQUES, TECLADO, AGITAR =================
  board.addEventListener('click', (e) => {
    const tile = e.target.closest('.tile');
    if (state.lock) {
      if (!tile || rolling) return;
      const i = Number(tile.dataset.i);
      dice[i].locked = !dice[i].locked;
      paintTile(i);
      label();
      return;
    }
    if (state.tap) roll();
  });
  $('rollBtn').addEventListener('click', roll);
  $('plusBtn').addEventListener('click', () => setCount(state.count + 1));
  $('minusBtn').addEventListener('click', () => setCount(state.count - 1));

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || e.target instanceof HTMLInputElement) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); roll(); }
    if (e.key === '+' || e.key === '=') setCount(state.count + 1);
    if (e.key === '-') setCount(state.count - 1);
  });

  let lastShake = 0;
  addEventListener('devicemotion', (e) => {
    if (!state.shake || document.querySelector('dialog[open]')) return;
    const a = e.accelerationIncludingGravity;
    if (!a) return;
    const force = Math.abs(Math.hypot(a.x || 0, a.y || 0, a.z || 0) - 9.81);
    const now = Date.now();
    if (force > 13 && now - lastShake > 1200) { lastShake = now; roll(); }
  });

  let resizeTimer;
  // nunca refaz a tela no meio de um giro: o resultado iria parar em dados que já saíram da tela
  const relayout = (ms) => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (rolling) relayout(80); else layout(); }, ms);
  };

  // app instalado no Android: tela cheia no toque, para sumir a faixa branca da barrinha de gestos.
  // Vale também para quem instalou antes, sem precisar reinstalar. Ao voltar de outro app, o toque seguinte refaz.
  if (ANDROID_INSTALLED) {
    addEventListener('pointerup', () => {
      if (fsElement() || document.querySelector('dialog[open]') || !root.requestFullscreen) return;
      root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    }, { capture: true, passive: true });
  }
  addEventListener('resize', () => relayout(80));
  // no iOS o tamanho novo da tela chega um pouco depois de girar
  if (!ANDROID) {
    addEventListener('orientationchange', () => relayout(350));

    // faz o :active (botão afundando) funcionar no Safari do iOS
    document.addEventListener('touchstart', () => {}, { passive: true });
    // depois que o teclado do iOS fecha, a página às vezes fica deslocada
    document.addEventListener('focusout', () => setTimeout(() => {
      if (!(document.activeElement instanceof HTMLInputElement)) scrollTo(0, 0);
    }, 60));

    // pede ao navegador para não apagar os dados salvos (o Safari apaga sites pouco usados)
    navigator.storage?.persist?.().catch(() => {});
  }

  if ('serviceWorker' in navigator) {
    addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // ---------- Início ----------
  function validate() {
    state.count = Math.max(MIN_DICE, Math.min(MAX_DICE, state.count | 0 || 1));
    if (!COLORS[state.color]) state.color = DEFAULTS.color;
    if (!PIPS[state.pip]) state.pip = DEFAULTS.pip;
    if (!Array.isArray(state.faces) || !state.faces.length) state.faces = DEFAULTS.faces.map((f) => ({ ...f }));
    if (!(state.max > state.min)) { state.min = 1; state.max = 6; state.range = '1-6'; }
    if (state.lock) state.tap = false;
  }

  // 1) desenha logo com a cópia rápida do navegador
  validate();
  const shared = pick(MULTI);
  dice = Array.from({ length: state.count }, () => ({ value: randomValue(), color: colorFor(shared), locked: false }));
  layout();
  sync();

  // 2) abre o SQLite e carrega os dados de verdade (ou migra o que já existia)
  (async () => {
    if (!(await DB.init())) return;
    try {
      const loaded = await DB.call('loadState');
      if (loaded.empty) {
        await DB.call('saveState', state);
        for (const kind of ['config', 'die']) {
          for (const p of store.get(presetKey(kind), []).reverse()) {
            await DB.call('savePreset', { kind, name: p.name, data: p.data });
          }
        }
      } else {
        applyLoaded(loaded);
      }
    } catch (e) { console.warn('Falha ao carregar o banco:', e); }
  })();
})();
