// Coordinates the popup, the page hook and the offscreen audio engine.
const DEFAULTS = { speed: 1, reverb: 0 };
const key = (tabId) => `tab:${tabId}`;

const load = async (k) => (await chrome.storage.session.get(k))[k];
const settings = async (tabId) => ({ ...DEFAULTS, ...(await load(key(tabId))) });

// ---------- offscreen engine ----------
async function engineExists() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function engine(type, data = {}) {
  const res = await chrome.runtime.sendMessage({ target: 'engine', type, ...data });
  if (res?.error) throw new Error(res.error);
  return res;
}

async function ensureCapture(tabId) {
  if (!(await engineExists())) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Process and record tab audio locally',
    });
  }
  if ((await engine('status', { tabId })).active) return;
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const { reverb } = await settings(tabId);
  await engine('open', { tabId, streamId, reverb });
}

// ---------- page speed ----------
async function pushSpeed(tabId, speed, frames = { allFrames: true }) {
  const target = { tabId, ...frames };
  // hook.js is idempotent; injecting covers tabs opened before installation.
  await chrome.scripting.executeScript({ target, files: ['hook.js'], world: 'MAIN', injectImmediately: true });
  await chrome.scripting.executeScript({
    target, world: 'MAIN', injectImmediately: true,
    func: (s) => window.__slowverbSetSpeed(s), args: [speed],
  });
}

// ---------- saving ----------
function cleanName(title) {
  const name = (title || '')
    .replace(/^\(\d+\)\s*/, '').replace(/\s+-\s+YouTube( Music)?$/, '')
    .replace(/[\\/:*?"<>|~]/g, ' ').replace(/\p{C}/gu, '')
    .replace(/\s+/g, ' ').slice(0, 100).replace(/^[.\s]+|[.\s]+$/g, '');
  return name || 'Recording';
}

const tellPopup = (type) => chrome.runtime.sendMessage({ target: 'popup', type }).catch(() => {});
const notifyUnsaved = () => tellPopup('unsaved');

async function save(file) {
  // Kept as "pending" until Chrome confirms the file is on disk, so cancelling
  // the save dialog never loses a recording.
  const old = await load('pending');
  if (old && old.url !== file.url) engine('release', { url: old.url }).catch(() => {});
  await chrome.storage.session.set({ pending: file });
  const start = (filename) => chrome.downloads.download({ url: file.url, filename, saveAs: true });
  try {
    await start(file.name);
  } catch (e) {
    if (/filename/i.test(e.message)) await start(`Recording.${file.name.split('.').pop()}`).catch(notifyUnsaved);
    else notifyUnsaved();
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const state = delta.state?.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  const pending = await load('pending');
  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!pending || item?.url !== pending.url) return;
  if (state === 'interrupted') return notifyUnsaved();
  await chrome.storage.session.remove('pending');
  engine('release', { url: pending.url }).catch(() => {});
  tellPopup('saved');
});

// ---------- badge ----------
function badge(tabId, on) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#000' }).catch(() => {});
  chrome.action.setBadgeTextColor({ tabId, color: '#fff' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: on ? 'REC' : '' }).catch(() => {});
}

// ---------- requests ----------
const handlers = {
  async get({ tabId }) {
    const [s, pending, alive] = await Promise.all([settings(tabId), load('pending'), engineExists()]);
    const status = alive ? await engine('status', { tabId }) : {};
    return { ...s, pending: Boolean(pending && alive), recording: status.recording || null };
  },

  async set({ tabId, speed, reverb }) {
    const before = await settings(tabId);
    await chrome.storage.session.set({ [key(tabId)]: { speed, reverb } });
    if (speed !== before.speed) await pushSpeed(tabId, speed);
    if (reverb > 0) await ensureCapture(tabId);
    if (await engineExists()) await engine('reverb', { tabId, reverb });
  },

  async record({ tabId, format }) {
    await ensureCapture(tabId);
    const { title } = await chrome.tabs.get(tabId);
    const { speed, reverb } = await settings(tabId);
    const fx = [speed < 1 && 'slowed', reverb > 0 && 'reverb'].filter(Boolean).join(' + ');
    const name = `${cleanName(title)}${fx ? ` (${fx})` : ''}.${format}`;
    await engine('record', { tabId, format, name });
    badge(tabId, true);
  },

  async stop({ tabId }) {
    badge(tabId, false);
    const { file } = await engine('stop', { tabId });
    if (file) save(file); // not awaited: resolves only once the dialog closes
  },

  async resave() {
    const pending = await load('pending');
    if (pending) save(pending);
  },

  // The captured tab was closed (or Chrome ended the capture).
  async ended({ tabId, file }) {
    badge(tabId, false);
    if (file) save(file);
  },
};

// One at a time, so a fast slider can't open two captures of the same tab.
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== 'sw' || !Object.hasOwn(handlers, msg.type)) return;
  queue = queue
    .then(() => handlers[msg.type](msg))
    .then((res) => reply(res || {}), (e) => reply({ error: e.message }));
  return true;
});

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, documentId }) => {
  const s = await load(key(tabId));
  if (s) pushSpeed(tabId, s.speed, { documentIds: [documentId] }).catch(() => {});
  if (frameId === 0 && (await engineExists())) {
    const { recording } = await engine('status', { tabId }).catch(() => ({}));
    if (recording) badge(tabId, true); // per-tab badges reset on navigation
  }
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(key(tabId)));
