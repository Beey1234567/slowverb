const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let tabId, tabTitle;

async function call(type, data = {}) {
  const res = await chrome.runtime.sendMessage({ target: 'sw', type, tabId, ...data });
  if (res?.error) throw new Error(res.error);
  return res;
}

function showTitle(error) {
  $('title').classList.toggle('error', Boolean(error));
  $('title').textContent = error || tabTitle;
  $('title').title = error ? '' : tabTitle;
}

function fail(e) {
  console.warn('Slowverb:', e.message);
  showTitle(/active stream/i.test(e.message)
    ? 'Another extension is using this tab’s audio'
    : 'Can’t control audio on this page');
}

// ---------- theme ----------
$('theme').onclick = () => {
  localStorage.theme = root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
};

// ---------- sliders ----------
const sliders = [$('speed'), $('reverb')];

function paint() {
  for (const el of sliders) el.parentElement.style.setProperty('--at', el.value / el.max);
  const speed = `${(1 - $('speed').value / 100).toFixed(2)}×`;
  $('speedOut').textContent = speed;
  $('speed').setAttribute('aria-valuetext', speed);
  $('reverbOut').textContent = `${$('reverb').value}%`;
  $('reset').hidden = sliders.every((el) => el.value === '0');
}

// Only the newest value matters: while one update is in flight, later ones merge.
let sending = false, dirty = false;
async function push() {
  dirty = true;
  if (sending) return;
  sending = true;
  while (dirty) {
    dirty = false;
    try {
      await call('set', { speed: 1 - $('speed').value / 100, reverb: $('reverb').value / 100 });
      showTitle();
    } catch (e) { fail(e); }
  }
  sending = false;
}

for (const el of sliders) {
  const box = el.parentElement;
  // A click glides to its spot; an actual drag tracks the pointer exactly.
  let downAt = null;
  el.addEventListener('pointerdown', (e) => { downAt = e.clientX; });
  el.addEventListener('pointermove', (e) => {
    if (downAt !== null && Math.abs(e.clientX - downAt) > 3) box.classList.add('dragging');
  });
  for (const end of ['pointerup', 'pointercancel']) {
    el.addEventListener(end, () => { downAt = null; box.classList.remove('dragging'); });
  }
  el.addEventListener('input', () => { paint(); push(); });
}

$('reset').onclick = () => {
  for (const el of sliders) el.value = 0;
  paint();
  push();
};

// ---------- format ----------
const formats = [...document.querySelectorAll('[name=format]')];
for (const el of formats) {
  el.checked = el.value === (localStorage.format || 'wav');
  el.onchange = () => { localStorage.format = el.value; };
}

// ---------- recording ----------
const BARS = 30, CHUNK_MS = 4096 / 48;
let levels = [], lastLevel = 0, recording = false;

function showRecording(on) {
  recording = on;
  document.body.classList.toggle('recording', on);
  $('record').setAttribute('aria-pressed', on);
  $('record').setAttribute('aria-label', on ? 'Stop recording' : 'Record');
  for (const el of formats) el.disabled = on;
  if (on) {
    levels = Array(BARS + 1).fill(0);
    requestAnimationFrame(draw);
  }
}

function showTime(seconds) {
  const s = Math.floor(seconds), two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  $('time').textContent = h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

const canvas = $('wave'), g = canvas.getContext('2d');
canvas.width = 150 * devicePixelRatio;
canvas.height = 30 * devicePixelRatio;

function draw(now) {
  if (!recording) return;
  const { width: w, height: h } = canvas, step = w / BARS, bar = step * 0.5;
  const shift = calm ? 0 : Math.max(0, Math.min(1, (now - lastLevel) / CHUNK_MS));
  g.clearRect(0, 0, w, h);
  g.fillStyle = getComputedStyle($('record')).color;
  levels.forEach((level, i) => {
    const x = (i - shift) * step, tall = Math.max(bar, Math.sqrt(level) * h);
    g.globalAlpha = Math.max(0, Math.min(1, x / (w * 0.25)));
    g.beginPath();
    g.roundRect(x, (h - tall) / 2, bar, tall, bar / 2);
    g.fill();
  });
  requestAnimationFrame(draw);
}

new BroadcastChannel('slowverb-meter').onmessage = ({ data }) => {
  if (data.tabId !== tabId || !recording) return;
  levels.push(data.level);
  levels.shift();
  lastLevel = performance.now();
  showTime(data.seconds);
};

let busy = false;
$('record').onclick = async () => {
  if (busy) return;
  busy = true;
  const starting = !recording;
  if (starting) showTime(0);
  showRecording(starting);
  try {
    if (starting) await call('record', { format: formats.find((el) => el.checked).value });
    else await call('stop');
    showTitle();
  } catch (e) {
    showRecording(false);
    fail(e);
  }
  busy = false;
};

// ---------- unsaved recording ----------
function showPending(on) {
  $('pending').classList.toggle('open', on);
  $('pending').inert = !on;
}
$('save').onclick = () => call('resave').catch(fail);
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target === 'popup') showPending(msg.type === 'unsaved');
});

// ---------- start ----------
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
  tabTitle = tab.title || 'Slowverb';
  if (!/^(https?|file):/.test(tab.url || '')) {
    $('controls').inert = true;
    showTitle('Open a tab that plays audio');
    return showPending((await call('get')).pending);
  }
  showTitle();
  const state = await call('get');
  $('speed').value = Math.round((1 - state.speed) * 100);
  $('reverb').value = Math.round(state.reverb * 100);
  paint();
  showPending(state.pending);
  if (state.recording) {
    for (const el of formats) el.checked = el.value === state.recording.format;
    showTime(state.recording.seconds);
    showRecording(true);
  }
})().catch(fail);
