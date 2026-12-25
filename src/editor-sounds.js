// The same two samples as yuradan's taiko player. Offline builds inline both.
const samples = ['./taiko/sounds/dong.wav', './taiko/sounds/ka.wav'];

export function editorSounds(toggle) {
  toggle.checked = true;
  toggle.disabled = false;
  toggle.title = '';
  let context;
  try {
    context = new AudioContext({ latencyHint: 'interactive' });
  } catch {
    toggle.checked = false;
    toggle.disabled = true;
    toggle.title = '浏览器无法启用打音';
    return null;
  }
  const sources = new Set();
  let buffers,
    next = 0,
    generation = 0;
  const ready = Promise.all(
    samples.map(async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw Error('打音加载失败');
      return context.decodeAudioData(await response.arrayBuffer());
    }),
  )
    .then((result) => {
      buffers = result;
    })
    .catch(() => {
      if (context.state === 'closed') return;
      toggle.checked = false;
      toggle.disabled = true;
      toggle.title = '打音加载失败';
    });

  function strike(symbol, delay = 0) {
    if (!buffers || !toggle.checked || !'1234'.includes(symbol)) return;
    const source = context.createBufferSource();
    source.buffer = buffers['13'.includes(symbol) ? 0 : 1];
    source.connect(context.destination);
    source.onended = () => sources.delete(source);
    sources.add(source);
    source.start(context.currentTime + delay);
  }
  function stop() {
    generation++;
    for (const source of sources) source.stop();
    sources.clear();
  }
  return {
    preview(symbol) {
      if (!toggle.checked || symbol === '0') return;
      const token = generation;
      context
        .resume()
        .then(() => ready)
        .then(() => {
          if (generation === token) strike(symbol);
        });
    },
    start(model, seconds) {
      stop();
      if (!toggle.checked) return;
      void context.resume();
      next = model.notes.findIndex(
        (note) => model.timeAt(note.beat) >= seconds - 1e-6,
      );
      if (next < 0) next = model.notes.length;
    },
    // Schedule a short distance ahead against the media clock. On a dropped
    // frame discard stale notes instead of playing them all at once.
    tick(model, seconds, rate) {
      if (!toggle.checked || !buffers || context.state !== 'running') return;
      while (next < model.notes.length) {
        const note = model.notes[next];
        const delay = (model.timeAt(note.beat) - seconds) / rate;
        if (delay > 0.06) break;
        if (delay >= -0.08) strike(note.symbol, Math.max(0, delay));
        next++;
      }
    },
    stop,
    dispose() {
      stop();
      void context.close();
    },
  };
}
