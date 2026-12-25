import { decodeWav } from './dojo/wav.js';

const now = () => performance.now() / 1000;
const mime = {
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
};

// Use the media element's pitch-preserving time stretch and its own clock.
// The monotonic clock covers silent charts, negative offsets and trailing bars.
export function editorPlayer(label, onWaveform) {
  let entry,
    media,
    url,
    rate = 1,
    running = false,
    tracking = false,
    base = 0,
    since = 0;

  function pause() {
    running = false;
    tracking = false;
    media?.pause();
  }
  function dispose() {
    pause();
    if (media) {
      media.removeAttribute('src');
      media.load();
      media = null;
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
    entry = null;
  }
  function resetClock(time) {
    base = time;
    since = now();
  }
  function silent() {
    if (tracking) resetClock(media.currentTime);
    tracking = false;
    media?.pause();
    media = null;
    label.textContent = '音源不可用';
  }
  function startMedia(time) {
    if (!media || time < 0 || time >= media.duration) return;
    resetClock(time);
    const current = media;
    tracking = true;
    current.currentTime = time;
    current.playbackRate = rate;
    current.play().catch((error) => {
      if (current === media && running && error.name !== 'AbortError') silent();
    });
  }
  function seconds() {
    if (tracking) {
      if (!media.ended) return media.currentTime;
      resetClock(media.currentTime);
      tracking = false;
    }
    const t = base + (now() - since) * rate;
    if (base < 0 && t >= 0 && running && media) startMedia(t);
    return t;
  }
  async function load(asset) {
    if (asset === entry) return;
    dispose();
    entry = asset;
    onWaveform(null);
    if (!asset) {
      label.textContent = '无匹配音源';
      return;
    }
    const type = mime[asset.path.split('.').at(-1).toLowerCase()];
    url = URL.createObjectURL(new Blob([asset.bytes], { type }));
    const current = (media = new Audio());
    current.preload = 'auto';
    current.preservesPitch = true;
    current.defaultPlaybackRate = rate;
    current.playbackRate = rate;
    current.onerror = () => {
      if (media === current) silent();
    };
    current.src = url;
    label.textContent = '♫ ' + asset.path.split('/').at(-1);
    // Decoding the overview is independent of playback and browser codec support.
    let pcm;
    try {
      const decoder = new OfflineAudioContext(1, 1, 24000);
      pcm = await decoder.decodeAudioData(asset.bytes.slice().buffer);
    } catch {
      pcm = decodeWav(asset.bytes, 24000, 1200);
    }
    if (pcm && asset === entry) onWaveform(pcm);
  }
  return {
    load,
    dispose,
    pause,
    seconds,
    play(time) {
      resetClock(time);
      running = true;
      startMedia(time);
    },
    setRate(speed) {
      if (running) resetClock(seconds());
      rate = speed;
      if (media) {
        media.defaultPlaybackRate = rate;
        media.playbackRate = rate;
      }
    },
  };
}
