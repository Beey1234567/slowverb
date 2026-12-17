// Runs inside the page. Finds every <audio>/<video>, including ones never added
// to the DOM, and scales its playback rate with pitch following (tape-style).
// The page keeps seeing the rate it asked for, so site players don't fight us.
(() => {
  const KEY = '__slowverbSetSpeed';
  if (window[KEY]) return;

  const proto = HTMLMediaElement.prototype;
  const rate = Object.getOwnPropertyDescriptor(proto, 'playbackRate');
  const pitch = Object.getOwnPropertyDescriptor(proto, 'preservesPitch');
  const nativePlay = proto.play;
  const states = new WeakMap(); // element -> { site, pitch, applied }
  const refs = new Set();       // WeakRefs, so players can still be collected
  let speed = 1;

  function apply(el) {
    const s = states.get(el);
    const want = s.site <= 0 || speed === 1 ? s.site : Math.min(16, Math.max(0.0625, s.site * speed));
    if (rate.get.call(el) !== want) rate.set.call(el, want);
    s.applied = rate.get.call(el);
    pitch.set.call(el, speed === 1 ? s.pitch : false);
  }

  function track(el) {
    let s = states.get(el);
    if (!s) {
      const now = rate.get.call(el);
      s = { site: now, pitch: pitch.get.call(el), applied: now };
      states.set(el, s);
      refs.add(new WeakRef(el));
      // Loading a new source resets the rate natively; notice and re-apply.
      el.addEventListener('ratechange', () => {
        const native = rate.get.call(el);
        if (native === s.applied) return;
        s.site = native;
        apply(el);
      });
      if (speed !== 1) apply(el);
    }
    return s;
  }

  Object.defineProperty(proto, 'playbackRate', {
    ...rate,
    get() {
      const s = states.get(this);
      const native = rate.get.call(this);
      return s && native === s.applied ? s.site : native;
    },
    set(v) {
      if (speed === 1) {
        rate.set.call(this, v);
        const s = track(this);
        s.site = s.applied = rate.get.call(this);
        return;
      }
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 16) return rate.set.call(this, v); // native error
      track(this).site = n;
      apply(this);
    },
  });

  Object.defineProperty(proto, 'preservesPitch', {
    ...pitch,
    get() {
      const s = states.get(this);
      return s ? s.pitch : pitch.get.call(this);
    },
    set(v) {
      track(this).pitch = Boolean(v);
      apply(this);
    },
  });

  proto.play = function play() {
    if (this instanceof HTMLMediaElement) track(this);
    return nativePlay.apply(this, arguments);
  };

  const onMedia = (e) => { if (e.target instanceof HTMLMediaElement) track(e.target); };
  for (const type of ['loadedmetadata', 'play', 'playing']) document.addEventListener(type, onMedia, true);

  Object.defineProperty(window, KEY, {
    value(next) {
      speed = next;
      document.querySelectorAll('audio, video').forEach(track);
      for (const ref of refs) {
        const el = ref.deref();
        if (el) apply(el); else refs.delete(ref);
      }
    },
  });
})();
