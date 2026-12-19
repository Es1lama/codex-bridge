// Local preferences apply only to this browser and Bridge origin.
function bridgeAppearance({panes, setPanes, follow}) {
  const el = id => document.getElementById(id);
  const root = document.documentElement;
  const key = 'bridge.appearance.v1';
  const themes = {
    soft: ['柔和', '杏雾'], green: ['护眼', '青竹'], peach: ['软萌', '蜜桃'], night: ['深色', '夜航'],
    witch: ['魔女之旅', '旅店的地图'], race: ['赛马娘', '晨练之前'],
    doll: ['软萌萝莉', '草莓工坊'], cat: ['猫娘', '雨天读书'],
  };
  const art = new Set(['witch','race','doll','cat']);
  const defaults = {theme:'cat', fontSize:16, lineWidth:1040, leading:1.8,
    nav:300, raw:360, input:44, showNav:null, showRaw:null};
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  let prefs = {...defaults};
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved) {
      if (typeof saved.theme === 'string' && Object.hasOwn(themes, saved.theme)) prefs.theme = saved.theme;
      for (const name of ['fontSize','lineWidth','leading','nav','raw','input']) {
        if (Number.isFinite(saved[name])) prefs[name] = saved[name];
      }
      for (const name of ['showNav','showRaw']) {
        if (typeof saved[name] === 'boolean') prefs[name] = saved[name];
      }
    }
  } catch { /* Private browsing may disable storage. */ }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch {}
  }
  const panel = el('appearance');
  const menu = el('actions');
  const box = el('directInput');
  const overlay = () => innerWidth < 980;
  const mode = () => overlay() ? 'drawer' : innerWidth >= 1600 ? 'wide' : 'desktop';
  let lastMode;
  function setMenu(open) {
    menu.hidden = !open;
    el('btnMore').setAttribute('aria-expanded', String(open));
  }
  function closePanes() {
    setPanes(false, false);
    sync();
  }
  function sync() {
    if (lastMode !== mode()) {
      lastMode = mode();
      setPanes(!overlay() && (prefs.showNav ?? true), !overlay() && (prefs.showRaw ?? lastMode === 'wide'));
    }
    const {nav, raw} = panes();
    const holder = innerWidth < 1000 || el('phones') ? el('mobileConfig') : el('configSlot');
    if (el('cfgPicker').parentElement !== holder) {
      for (const id of ['modelPill','effortPill','tierPill','cfgPicker']) holder.append(el(id));
    }
    const headerH = el('topHeader').offsetHeight;
    root.style.setProperty('--header', headerH + 'px');
    const bounds = limits();
    const left = clamp(prefs.nav, ...bounds.nav);
    const right = clamp(prefs.raw, ...bounds.raw);
    for (const [name, visible, width] of [['nav',nav,left],['raw',raw,right]]) {
      const pane = el(name + 'Pane');
      const button = el(name === 'nav' ? 'btnNav' : 'btnRaw');
      pane.classList.toggle('hidden', !visible);
      button.classList.toggle('active', visible);
      button.setAttribute('aria-expanded', String(visible));
      document.body.classList.toggle(name + '-open', visible);
      root.style.setProperty('--' + name + '-width', width + 'px');
      root.style.setProperty('--' + name + '-space', visible && !overlay() ? width + 'px' : '0px');
    }
    el('shade').hidden = !(overlay() && (nav || raw));
    root.style.setProperty('--bar', el('composerBar').offsetHeight + 'px');
    for (const [name, [min, max]] of Object.entries(bounds)) {
      const grip = el(name + 'Grip');
      grip.setAttribute('aria-valuemin', min);
      grip.setAttribute('aria-valuemax', max);
      grip.setAttribute('aria-valuenow', clamp(prefs[name], min, max));
    }
  }
  function limits() {
    const {nav, raw} = panes();
    const available = innerWidth - 460; // Always leave room for the conversation.
    const left = [236, clamp(available - (raw ? 260 : 0), 236, 510)];
    return {
      nav: left,
      raw: [260, clamp(available - (nav ? clamp(prefs.nav, ...left) : 0), 260, 680)],
      input: [44, Math.max(44, Math.min(420, Math.floor((window.visualViewport?.height || innerHeight) * 0.38)))],
    };
  }
  function resizeInput() {
    const max = limits().input[1];
    const scroll = box.scrollTop;
    box.style.height = 'auto';
    box.style.height = clamp(Math.max(prefs.input, box.scrollHeight + 2), 44, max) + 'px';
    box.scrollTop = scroll;
    sync();
    follow();
  }
  function apply() {
    root.dataset.theme = prefs.theme;
    for (const button of el('themes').children) {
      button.setAttribute('aria-pressed', String(button.dataset.theme === prefs.theme));
    }
    el('viewScene').hidden = !art.has(prefs.theme);
    for (const id of ['fontSize','lineWidth','leading']) {
      const range = el(id);
      range.value = prefs[id];
      prefs[id] = range.valueAsNumber;
      const value = range.value + (id === 'leading' ? '' : 'px');
      range.nextElementSibling.value = value;
      root.style.setProperty('--' + id, value);
    }
    resizeInput();
  }
  for (const [id, [name, subtitle]] of Object.entries(themes)) {
    const button = document.createElement('button');
    button.dataset.theme = id;
    button.title = subtitle;
    button.innerHTML = '<span class="swatch"></span><span>' + name + '</span>';
    button.onclick = () => { prefs.theme = id; apply(); save(); };
    el('themes').append(button);
  }
  panel.querySelectorAll('input').forEach(range => {
    range.oninput = () => { prefs[range.id] = range.valueAsNumber; apply(); save(); };
  });
  el('resetLayout').onclick = () => { prefs = {...defaults}; lastMode = null; apply(); save(); };
  el('btnAppearance').onclick = () => panel.showModal();
  for (const button of document.querySelectorAll('.scene, #viewScene')) {
    button.onclick = () => {
      if (!art.has(prefs.theme)) return;
      const img = el('artwork').querySelector('img');
      img.src = '/vendor/bridge/' + prefs.theme + '.webp';
      img.alt = themes[prefs.theme].join(' · ');
      el('artwork').showModal();
    };
  }
  for (const dialog of [panel, el('artwork')]) {
    dialog.querySelectorAll('.close').forEach(b => { b.onclick = () => dialog.close(); });
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    });
  }
  el('btnMore').onclick = () => setMenu(menu.hidden);
  document.addEventListener('click', e => {
    if (!e.target.closest('#btnMore,#actions') || e.target.closest('.action-grid')) setMenu(false);
  });
  el('shade').onclick = closePanes;
  el('closeRaw').onclick = () => { setPanes(panes().nav, false); sync(); };
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (!menu.hidden) { setMenu(false); el('btnMore').focus(); }
    else if (overlay()) closePanes();
  });
  // Run after the button handlers so user choices persist, but automatic
  // drawer changes during a window resize do not overwrite desktop choices.
  document.addEventListener('click', e => {
    if (overlay()) return;
    if (e.target.closest('#btnNav, #btnCloseNav')) prefs.showNav = panes().nav;
    else if (e.target.closest('#btnRaw, #closeRaw')) prefs.showRaw = panes().raw;
    else return;
    resizeInput();
    save();
  });

  // Native document scrolling stays intact. Resize only the panel under the grip.
  for (const name of ['nav','raw','input']) {
    const grip = el(name + 'Grip');
    const position = e => name === 'input' ? -e.clientY : name === 'raw' ? -e.clientX : e.clientX;
    const current = () => Number(grip.getAttribute('aria-valuenow'));
    let start = 0;
    function resize(value) {
      prefs[name] = clamp(Math.round(value), ...limits()[name]);
      if (name === "input") resizeInput();
      else { sync(); follow(); }
    }
    grip.title = '拖动或用方向键调整，双击恢复';
    grip.onpointerdown = e => {
      if (e.button !== 0) return;
      start = current() - position(e);
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = e => {
      if (grip.hasPointerCapture(e.pointerId)) resize(start + position(e));
    };
    grip.onlostpointercapture = save;
    grip.ondblclick = () => { resize(defaults[name]); save(); };
    grip.onkeydown = e => {
      const step = name === 'input' ? {ArrowUp:1,ArrowDown:-1} : {ArrowLeft:-1,ArrowRight:1};
      if (!step[e.key]) return;
      e.preventDefault();
      resize(current() + step[e.key] * (name === 'raw' ? -16 : 16));
      save();
    };
  }
  function keyboard() {
    const v = window.visualViewport;
    const typing = document.activeElement === box;
    document.body.classList.toggle('typing', typing);
    const inset = typing && v && v.scale === 1 ? Math.max(0, innerHeight - v.height - v.offsetTop) : 0;
    root.style.setProperty('--keyboard', inset + 'px');
    resizeInput();
  }
  box.addEventListener('input', resizeInput);
  box.addEventListener('focus', keyboard);
  box.addEventListener('blur', keyboard);
  window.visualViewport?.addEventListener('resize', keyboard);
  window.visualViewport?.addEventListener('scroll', keyboard);
  window.addEventListener('resize', resizeInput);
  let lastWidth = 0;
  const observer = new ResizeObserver(() => {
    if (lastWidth !== box.clientWidth) {
      lastWidth = box.clientWidth;
      resizeInput();
    } else sync();
  });
  observer.observe(el('topHeader'));
  observer.observe(el('composerBar'));
  observer.observe(box);
  apply();
  return {sync, resizeInput, overlay};
}
