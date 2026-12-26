// Ported from yuradan/src/lib/taiko/editor-audio.ts.
import { decodeWav } from './dojo/wav.js';
import { compileChart } from './taiko/compiler.js';
import { ClockBridge } from './taiko/clock.js';
import { loadEditorHitSamples } from './editor-sounds.js';
const workletUrl = './taiko/editor-worklet.js';
const INPUT_BUFFER_BLOCKS = 3;
const LOOKAHEAD_SECONDS = 0.35;
const FALLBACK_START_LEAD_SECONDS = 0.04;
function submissionLeadSamples(sampleRate, blockSize, baseLatency) {
  const hintedBlocks =
    typeof baseLatency === 'number' &&
    Number.isFinite(baseLatency) &&
    baseLatency > 0
      ? Math.min(8, Math.ceil((baseLatency * sampleRate) / blockSize))
      : 0;
  return (hintedBlocks + 2) * blockSize;
}
function headerVolume(model, name) {
  const value = Number(
    model.document.headers[name] ?? model.course.headers[name] ?? '100',
  );
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value / 100)) : 1;
}
function lowerBoundDueSample(notes, sample) {
  let low = 0;
  let high = notes.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (notes[mid].dueSample < sample) low = mid + 1;
    else high = mid;
  }
  return low;
}
function segmentSongPos(segment, contextSample) {
  return segment.running
    ? segment.songStart + (contextSample - segment.contextStart) * segment.rate
    : segment.songStart;
}
function segmentContextSample(segment, songSample) {
  return (
    segment.contextStart +
    Math.round((songSample - segment.songStart) / segment.rate)
  );
}
/**
 * Single-AudioContext, single-stream PCM playback controller for the online editor.
 * Mirrors TaikoRuntime's image-latency calibration reference-sound playback:
 * one AudioWorklet mixes song PCM and Don/Ka PCM on the same sample timeline,
 * with 12-sample batch-phase measurement, ClockBridge visual tracking and
 * lookahead queueing from compileChart().
 */
export class EditorAudioController {
  callbacks;
  context;
  clock;
  abort = new AbortController();
  compiledCache = new WeakMap();
  readyPromise;
  workletReady = null;
  node = null;
  mode = 'uninitialized';
  sounds = null;
  soundBuffers = null;
  songChannels = [new Float32Array(0)];
  songBuffer = null;
  currentAsset = undefined;
  loadPromise = Promise.resolve();
  loadToken = 0;
  disposed = false;
  playing = false;
  transportCommitted = false;
  generation = 0;
  soundGeneration = 0;
  earliestWritable = 0;
  renderedThrough = -1;
  blockSize = 128;
  activeRate = 1;
  activeSounds = true;
  activeMusicGain = 0.75;
  activeHitGain = 0.65;
  fallbackStartSeconds = 0;
  activeNotes = [];
  referenceCursor = 0;
  lookaheadTimer = null;
  transport = {
    contextStart: 0,
    songStart: 0,
    rate: 1,
    epoch: 0,
    mappingVersion: 0,
    running: false,
  };
  previousSegment = null;
  lastReportedSeconds = 0;
  // Single-AudioContext fallback state when AudioWorklet is unavailable.
  fallbackSongNode = null;
  fallbackMusicGain = null;
  fallbackHitGain = null;
  fallbackHits = new Set();
  fallbackAnchor = null;
  fallbackWallBase = 0;
  fallbackWallSince = 0;
  diagnosticsState = {
    mode: 'uninitialized',
    sampleRate: 48000,
    committedStarts: 0,
    committedHits: 0,
    lateHits: 0,
    lastReceipt: null,
  };
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    let context = null;
    try {
      if (typeof AudioContext !== 'undefined') {
        context = new AudioContext({ latencyHint: 'interactive' });
      }
    } catch {
      context = null;
    }
    this.context = context;
    this.clock = context ? new ClockBridge(context) : null;
    if (context) {
      this.diagnosticsState.sampleRate = context.sampleRate;
      this.readyPromise = this.prepareEngine(context);
    } else {
      this.callbacks.onSoundsState?.(false, '浏览器无法启用音频播放');
      this.readyPromise = Promise.resolve();
    }
  }
  getDiagnostics() {
    return { ...this.diagnosticsState };
  }
  async prepareEngine(context) {
    try {
      this.sounds = await loadEditorHitSamples(context, this.abort.signal);
      if (this.disposed) return;
      this.soundBuffers = {
        don: this.monoBuffer(context, this.sounds.don),
        ka: this.monoBuffer(context, this.sounds.ka),
      };
      this.callbacks.onSoundsState?.(true);
    } catch {
      if (this.disposed) return;
      this.sounds = { don: new Float32Array(0), ka: new Float32Array(0) };
      this.callbacks.onSoundsState?.(false, '打音加载失败');
    }
    if (
      typeof AudioWorkletNode !== 'undefined' &&
      context.audioWorklet &&
      typeof context.audioWorklet.addModule === 'function'
    ) {
      try {
        await context.audioWorklet.addModule(workletUrl);
        if (this.disposed) return;
        const node = new AudioWorkletNode(context, 'yuradan-editor-pcm', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        let readyResolve;
        const ready = new Promise((resolve) => {
          readyResolve = resolve;
        });
        this.workletReady = ready;
        node.port.onmessage = ({ data }) => {
          if (this.disposed) return;
          if (data?.type === 'ready') {
            this.earliestWritable = Math.max(
              this.earliestWritable,
              data.earliestWritableSample ?? 0,
            );
            readyResolve?.();
            readyResolve = undefined;
            return;
          }
          if (data?.type === 'progress') {
            this.renderedThrough = Math.max(
              this.renderedThrough,
              data.renderedThroughSample ?? -1,
            );
            this.earliestWritable = Math.max(
              this.earliestWritable,
              data.earliestWritableSample ?? 0,
            );
            if (Number.isSafeInteger(data.blockSize) && data.blockSize > 0)
              this.blockSize = data.blockSize;
            return;
          }
          if (data?.type === 'receipt') {
            const receipt = data;
            this.renderedThrough = Math.max(
              this.renderedThrough,
              receipt.renderedThroughSample ?? -1,
            );
            this.earliestWritable = Math.max(
              this.earliestWritable,
              receipt.earliestWritableSample ?? 0,
            );
            this.diagnosticsState.lastReceipt = receipt;
            if (receipt.status === 'rendered-and-committed') {
              if (receipt.command === 'start')
                this.diagnosticsState.committedStarts++;
              else if (receipt.command === 'hit')
                this.diagnosticsState.committedHits++;
            } else if (receipt.status === 'late' && receipt.command === 'hit') {
              this.diagnosticsState.lateHits++;
            }
          }
        };
        node.connect(context.destination);
        this.node = node;
        const songCopy = this.copyChannels(this.songChannels);
        const donCopy = new Float32Array(this.sounds.don);
        const kaCopy = new Float32Array(this.sounds.ka);
        node.port.postMessage(
          {
            type: 'prepare',
            sampleRate: context.sampleRate,
            song: songCopy,
            sounds: { don: donCopy, ka: kaCopy },
          },
          [
            ...songCopy.map((channel) => channel.buffer),
            donCopy.buffer,
            kaCopy.buffer,
          ],
        );
        if (context.state === 'running') {
          await Promise.race([
            ready,
            new Promise((resolve) => setTimeout(resolve, 2000)),
          ]);
        }
        this.mode = 'worklet';
        this.diagnosticsState.mode = 'worklet';
        return;
      } catch {
        /* Fall back cleanly to single-AudioContext AudioBufferSourceNode playback. */
      }
    }
    this.fallbackMusicGain = context.createGain();
    this.fallbackMusicGain.connect(context.destination);
    this.fallbackHitGain = context.createGain();
    this.fallbackHitGain.connect(context.destination);
    this.mode = 'buffer-fallback';
    this.diagnosticsState.mode = 'buffer-fallback';
  }
  monoBuffer(context, pcm) {
    const buffer = context.createBuffer(
      1,
      Math.max(1, pcm.length),
      context.sampleRate,
    );
    if (pcm.length) buffer.copyToChannel(new Float32Array(pcm), 0);
    return buffer;
  }
  copyChannels(channels) {
    return channels.map((channel) => {
      const copy = new Float32Array(channel.length);
      copy.set(channel);
      return copy;
    });
  }
  pushSongToWorklet() {
    if (!this.node || this.disposed) return;
    const copy = this.copyChannels(this.songChannels);
    this.node.port.postMessage(
      { type: 'song', song: copy },
      copy.map((channel) => channel.buffer),
    );
  }
  sendCommand(command) {
    if (!this.node || this.disposed) return;
    this.node.port.postMessage({ type: 'cmd', command });
  }
  startLeadSamples(context) {
    return Math.max(
      INPUT_BUFFER_BLOCKS * this.blockSize,
      submissionLeadSamples(
        context.sampleRate,
        this.blockSize,
        context.baseLatency,
      ) +
        2 * this.blockSize,
    );
  }
  load(asset) {
    if (asset === this.currentAsset) return this.loadPromise;
    this.currentAsset = asset;
    const token = ++this.loadToken;
    this.callbacks.onWaveform?.(null);
    if (!asset) {
      this.songChannels = [new Float32Array(0)];
      this.songBuffer = null;
      this.callbacks.onAudioLabel?.('无匹配音源');
      this.pushSongToWorklet();
      this.loadPromise = Promise.resolve();
      return this.loadPromise;
    }
    this.callbacks.onAudioLabel?.('♫ ' + asset.path.split('/').at(-1));
    const context = this.context;
    if (!context) {
      this.callbacks.onAudioLabel?.('音源不可用');
      this.loadPromise = Promise.resolve();
      return this.loadPromise;
    }
    const job = (async () => {
      let decoded = null;
      let audioBuffer = null;
      try {
        const buffer = await context.decodeAudioData(
          asset.bytes.slice().buffer,
        );
        decoded = buffer;
        audioBuffer = buffer;
      } catch {
        decoded = decodeWav(asset.bytes, context.sampleRate, 1200);
        if (decoded) {
          audioBuffer = context.createBuffer(
            decoded.numberOfChannels,
            Math.max(1, decoded.length),
            context.sampleRate,
          );
          for (let c = 0; c < decoded.numberOfChannels; c++) {
            audioBuffer.copyToChannel(
              new Float32Array(decoded.getChannelData(c)),
              c,
            );
          }
        }
      }
      if (this.disposed || token !== this.loadToken) return;
      if (!decoded || !decoded.length) {
        this.songChannels = [new Float32Array(0)];
        this.songBuffer = null;
        this.callbacks.onAudioLabel?.('音源不可用');
        this.pushSongToWorklet();
        return;
      }
      const channels = Math.min(2, decoded.numberOfChannels);
      this.songChannels = Array.from({ length: channels }, (_, index) => {
        const channel = decoded.getChannelData(index);
        const copy = new Float32Array(channel.length);
        copy.set(channel);
        return copy;
      });
      this.songBuffer = audioBuffer;
      await this.readyPromise;
      if (this.disposed || token !== this.loadToken) return;
      this.pushSongToWorklet();
      this.callbacks.onWaveform?.(decoded);
    })();
    this.loadPromise = job;
    return job;
  }
  compiledHits(model, sampleRate) {
    const cached = this.compiledCache.get(model);
    if (cached) return cached;
    const compiled = compileChart(
      model.course,
      model.document.headers,
      sampleRate,
    );
    const hits = compiled.notes.filter(
      (note) => note.kind === 'don' || note.kind === 'kat',
    );
    this.compiledCache.set(model, hits);
    return hits;
  }
  play(model, startSeconds, rate, soundsEnabled) {
    if (this.disposed) return;
    const context = this.context;
    this.generation++;
    const epoch = this.generation;
    this.clearLookaheadTimer();
    this.stopFallbackNodes();
    this.playing = true;
    this.transportCommitted = false;
    this.previousSegment = null;
    this.activeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    this.activeSounds = Boolean(soundsEnabled);
    this.fallbackStartSeconds = startSeconds;
    this.lastReportedSeconds = startSeconds;
    this.activeMusicGain = 0.75 * headerVolume(model, 'SONGVOL');
    this.activeHitGain = 0.65 * headerVolume(model, 'SEVOL');
    if (!context) {
      this.fallbackWallBase = startSeconds;
      this.fallbackWallSince = performance.now() / 1000;
      this.transportCommitted = true;
      return;
    }
    this.activeNotes = this.compiledHits(model, context.sampleRate);
    // Resume synchronously inside the user gesture before crossing any await.
    const resumed = context.resume().catch(() => {});
    void this.startAfterResume(epoch, resumed, startSeconds);
  }
  async startAfterResume(epoch, resumed, startSeconds) {
    const context = this.context;
    if (!context) return;
    await resumed;
    await this.readyPromise;
    await this.loadPromise;
    if (this.disposed || epoch !== this.generation || !this.playing) return;
    if (this.mode === 'worklet' && this.node) {
      if (this.workletReady) {
        await Promise.race([
          this.workletReady,
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
      if (this.disposed || epoch !== this.generation || !this.playing) return;
      // Sample context.currentTime batch phase just like AudioDriver.startAfterResume,
      // bounded to 24 ms wall time so Spacebar play/pause stays responsive on Windows timers.
      let renderOffset = Number.NEGATIVE_INFINITY;
      const deadline = performance.now() + 24;
      for (let index = 0; index < 12; index++) {
        const perf = performance.now();
        renderOffset = Math.max(
          renderOffset,
          context.currentTime * context.sampleRate -
            (perf * context.sampleRate) / 1000,
        );
        if (index < 11 && perf < deadline)
          await new Promise((resolve) => setTimeout(resolve, 1));
        else if (index >= 2) break;
      }
      if (this.disposed || epoch !== this.generation || !this.playing) return;
      this.clock?.reset();
      this.clock?.refresh(performance.now());
      const perfNow = performance.now();
      const current = Math.ceil(context.currentTime * context.sampleRate);
      const renderSample = Math.max(
        current,
        Math.ceil(renderOffset + (perfNow * context.sampleRate) / 1000),
        this.earliestWritable,
        this.renderedThrough + 1,
      );
      const lead = this.startLeadSamples(context);
      const targetContextSample = renderSample + lead;
      const startSample = Math.round(startSeconds * context.sampleRate);
      const nextEpoch = this.transport.epoch + 1;
      const nextMapping = this.transport.mappingVersion + 1;
      this.transport = {
        contextStart: targetContextSample,
        songStart: startSample,
        rate: this.activeRate,
        epoch: nextEpoch,
        mappingVersion: nextMapping,
        running: true,
      };
      this.previousSegment = null;
      this.transportCommitted = true;
      this.referenceCursor = lowerBoundDueSample(this.activeNotes, startSample);
      this.sendCommand({
        type: 'start',
        generation: epoch,
        epoch: nextEpoch,
        mappingVersion: nextMapping,
        targetContextSample,
        songStart: startSample,
        rate: this.activeRate,
        musicGain: this.activeMusicGain,
        hitGain: this.activeSounds ? this.activeHitGain : 0,
        soundsEnabled: this.activeSounds,
      });
      this.queueReferenceSounds(targetContextSample);
      this.lookaheadTimer = setInterval(() => this.queueReferenceSounds(), 50);
      return;
    }
    // Single-AudioContext fallback (still 100% locked to one AudioContext clock).
    this.startFallbackSegment(startSeconds, this.activeRate);
    this.lookaheadTimer = setInterval(() => this.queueFallbackHits(), 50);
  }
  queueReferenceSounds(minAllowedContextSample) {
    if (
      this.disposed ||
      !this.playing ||
      !this.transportCommitted ||
      !this.activeSounds ||
      this.mode !== 'worklet' ||
      !this.context ||
      !this.node
    )
      return;
    const sampleRate = this.context.sampleRate;
    const current = Math.ceil(this.context.currentTime * sampleRate);
    const floorSample = Math.max(
      current,
      this.earliestWritable,
      this.renderedThrough + 1,
      minAllowedContextSample ?? this.transport.contextStart,
    );
    const maxContextSample =
      floorSample + Math.round(sampleRate * LOOKAHEAD_SECONDS);
    let queued = 0;
    while (this.referenceCursor < this.activeNotes.length && queued < 256) {
      const note = this.activeNotes[this.referenceCursor];
      const targetContextSample = segmentContextSample(
        this.transport,
        note.dueSample,
      );
      if (targetContextSample > maxContextSample) break;
      this.referenceCursor++;
      if (targetContextSample < floorSample) continue;
      this.sendCommand({
        type: 'hit',
        generation: this.generation,
        epoch: this.transport.epoch,
        mappingVersion: this.transport.mappingVersion,
        eventId: `ref:${this.generation}:${this.transport.mappingVersion}:${this.soundGeneration}:${note.id}`,
        targetContextSample,
        soundKey: note.kind === 'don' ? 'don' : 'ka',
        gain: 1,
      });
      queued++;
    }
  }
  startFallbackSegment(startSeconds, rate) {
    const context = this.context;
    if (!context || !this.fallbackMusicGain || !this.fallbackHitGain) return;
    this.stopFallbackNodes();
    this.clock?.reset();
    this.clock?.refresh(performance.now());
    const ctxStart = context.currentTime + FALLBACK_START_LEAD_SECONDS;
    this.fallbackMusicGain.gain.setValueAtTime(this.activeMusicGain, ctxStart);
    this.fallbackHitGain.gain.setValueAtTime(
      this.activeSounds ? this.activeHitGain : 0,
      ctxStart,
    );
    if (this.songBuffer && startSeconds < this.songBuffer.duration) {
      const source = context.createBufferSource();
      source.buffer = this.songBuffer;
      source.playbackRate.value = rate;
      source.connect(this.fallbackMusicGain);
      if (startSeconds < 0) {
        source.start(ctxStart + -startSeconds / rate, 0);
      } else {
        source.start(ctxStart, startSeconds);
      }
      this.fallbackSongNode = source;
    }
    this.fallbackAnchor = { ctxStart, songStart: startSeconds, rate };
    this.transportCommitted = true;
    this.referenceCursor = lowerBoundDueSample(
      this.activeNotes,
      Math.round(startSeconds * context.sampleRate),
    );
    this.queueFallbackHits();
  }
  queueFallbackHits() {
    const context = this.context;
    const anchor = this.fallbackAnchor;
    if (
      this.disposed ||
      !this.playing ||
      !this.transportCommitted ||
      !this.activeSounds ||
      !context ||
      !anchor ||
      !this.soundBuffers ||
      !this.fallbackHitGain
    )
      return;
    const nowCtx = context.currentTime;
    const horizon = Math.max(nowCtx, anchor.ctxStart) + LOOKAHEAD_SECONDS;
    while (this.referenceCursor < this.activeNotes.length) {
      const note = this.activeNotes[this.referenceCursor];
      const noteTime = note.dueSample / context.sampleRate;
      const when =
        anchor.ctxStart + (noteTime - anchor.songStart) / anchor.rate;
      if (when > horizon) break;
      this.referenceCursor++;
      if (when < nowCtx - 0.005) continue;
      const source = context.createBufferSource();
      source.buffer =
        note.kind === 'don' ? this.soundBuffers.don : this.soundBuffers.ka;
      source.connect(this.fallbackHitGain);
      source.onended = () => this.fallbackHits.delete(source);
      this.fallbackHits.add(source);
      source.start(Math.max(nowCtx, when));
    }
  }
  stopFallbackNodes() {
    if (this.fallbackSongNode) {
      try {
        this.fallbackSongNode.stop();
      } catch {
        /* Already stopped. */
      }
      this.fallbackSongNode.disconnect();
      this.fallbackSongNode = null;
    }
    for (const source of this.fallbackHits) {
      try {
        source.stop();
      } catch {
        /* Already stopped. */
      }
      source.disconnect();
    }
    this.fallbackHits.clear();
    this.fallbackAnchor = null;
  }
  tick() {
    if (!this.playing || !this.transportCommitted) return;
    if (this.mode === 'worklet') this.queueReferenceSounds();
    else if (this.mode === 'buffer-fallback') this.queueFallbackHits();
  }
  seconds() {
    if (!this.playing || !this.transportCommitted)
      return this.fallbackStartSeconds;
    const context = this.context;
    if (!context) {
      return (
        this.fallbackWallBase +
        (performance.now() / 1000 - this.fallbackWallSince) * this.activeRate
      );
    }
    const perfNow = performance.now();
    this.clock?.refresh(perfNow);
    if (this.mode === 'worklet') {
      const outputSample = this.clock
        ? this.clock.contextSampleAt(perfNow)
        : Math.round(context.currentTime * context.sampleRate);
      let songSample;
      if (this.previousSegment && outputSample < this.transport.contextStart) {
        const clamped = Math.max(
          this.previousSegment.contextStart,
          outputSample,
        );
        songSample = segmentSongPos(this.previousSegment, clamped);
      } else {
        if (
          this.previousSegment &&
          outputSample >= this.transport.contextStart
        ) {
          this.previousSegment = null;
        }
        const clamped = Math.max(this.transport.contextStart, outputSample);
        songSample = segmentSongPos(this.transport, clamped);
      }
      const nextSeconds = Math.max(
        this.lastReportedSeconds,
        songSample / context.sampleRate,
      );
      this.lastReportedSeconds = nextSeconds;
      return nextSeconds;
    }
    const anchor = this.fallbackAnchor;
    if (!anchor) return this.fallbackStartSeconds;
    const outputTime = this.clock
      ? this.clock.contextSampleAt(perfNow) / context.sampleRate
      : context.currentTime;
    const elapsed = Math.max(0, outputTime - anchor.ctxStart);
    const nextSeconds = Math.max(
      this.lastReportedSeconds,
      anchor.songStart + elapsed * anchor.rate,
    );
    this.lastReportedSeconds = nextSeconds;
    return nextSeconds;
  }
  pause() {
    if (this.disposed) return;
    const currentSeconds = this.seconds();
    this.generation++;
    this.clearLookaheadTimer();
    this.playing = false;
    this.transportCommitted = false;
    this.transport.running = false;
    this.previousSegment = null;
    this.fallbackStartSeconds = currentSeconds;
    this.lastReportedSeconds = currentSeconds;
    if (this.mode === 'worklet' && this.node) {
      this.sendCommand({ type: 'pause', generation: this.generation });
    } else {
      this.stopFallbackNodes();
    }
  }
  setRate(rate) {
    const nextRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    if (nextRate === this.activeRate) return;
    if (!this.context && this.playing) {
      this.fallbackWallBase = this.seconds();
      this.fallbackWallSince = performance.now() / 1000;
    }
    this.activeRate = nextRate;
    if (!this.playing || !this.transportCommitted || !this.context) return;
    if (this.mode === 'worklet' && this.node) {
      const sampleRate = this.context.sampleRate;
      const current = Math.ceil(this.context.currentTime * sampleRate);
      const lead = this.startLeadSamples(this.context);
      const switchContextSample =
        Math.max(
          current,
          this.earliestWritable,
          this.renderedThrough + 1,
          this.transport.contextStart,
        ) + lead;
      const switchSongPos = segmentSongPos(this.transport, switchContextSample);
      const nextMapping = this.transport.mappingVersion + 1;
      this.previousSegment = { ...this.transport };
      this.transport = {
        ...this.transport,
        contextStart: switchContextSample,
        songStart: switchSongPos,
        rate: nextRate,
        mappingVersion: nextMapping,
      };
      this.sendCommand({
        type: 'rate',
        generation: this.generation,
        epoch: this.transport.epoch,
        mappingVersion: nextMapping,
        targetContextSample: switchContextSample,
        songStart: switchSongPos,
        rate: nextRate,
      });
      this.referenceCursor = lowerBoundDueSample(
        this.activeNotes,
        Math.ceil(switchSongPos),
      );
      this.queueReferenceSounds(switchContextSample);
      return;
    }
    this.startFallbackSegment(this.seconds(), nextRate);
  }
  setSoundsEnabled(enabled) {
    this.activeSounds = Boolean(enabled);
    if (!this.playing || !this.transportCommitted || !this.context) return;
    if (this.mode === 'worklet' && this.node) {
      this.soundGeneration++;
      this.sendCommand({
        type: 'sounds',
        generation: this.generation,
        enabled: this.activeSounds,
        hitGain: this.activeSounds ? this.activeHitGain : 0,
      });
      if (this.activeSounds) {
        const sampleRate = this.context.sampleRate;
        const current = Math.ceil(this.context.currentTime * sampleRate);
        const resumeSample =
          Math.max(
            current,
            this.earliestWritable,
            this.renderedThrough + 1,
            this.transport.contextStart,
          ) +
          2 * this.blockSize;
        const resumeSong = segmentSongPos(this.transport, resumeSample);
        this.referenceCursor = lowerBoundDueSample(
          this.activeNotes,
          Math.ceil(resumeSong),
        );
        this.queueReferenceSounds(resumeSample);
      }
      return;
    }
    if (this.fallbackHitGain) {
      this.fallbackHitGain.gain.setValueAtTime(
        this.activeSounds ? this.activeHitGain : 0,
        this.context.currentTime,
      );
      if (!this.activeSounds) {
        for (const source of this.fallbackHits) {
          try {
            source.stop();
          } catch {
            /* Already stopped. */
          }
          source.disconnect();
        }
        this.fallbackHits.clear();
      } else if (this.fallbackAnchor) {
        const nowSong = this.seconds();
        this.referenceCursor = lowerBoundDueSample(
          this.activeNotes,
          Math.ceil(nowSong * this.context.sampleRate),
        );
        this.queueFallbackHits();
      }
    }
  }
  preview(symbol) {
    if (this.disposed || !this.activeSounds || !'1234'.includes(symbol)) return;
    const context = this.context;
    if (!context) return;
    const soundKey = '13'.includes(symbol) ? 'don' : 'ka';
    const resumed = context.resume().catch(() => {});
    void resumed
      .then(() => this.readyPromise)
      .then(() => {
        if (this.disposed || !this.activeSounds) return;
        if (this.mode === 'worklet' && this.node) {
          this.sendCommand({
            type: 'preview',
            soundKey,
            gain: 1,
            hitGain: this.activeHitGain,
          });
          return;
        }
        if (this.soundBuffers && this.fallbackHitGain) {
          const source = context.createBufferSource();
          source.buffer = this.soundBuffers[soundKey];
          this.fallbackHitGain.gain.setValueAtTime(
            this.activeHitGain,
            context.currentTime,
          );
          source.connect(this.fallbackHitGain);
          source.onended = () => this.fallbackHits.delete(source);
          this.fallbackHits.add(source);
          source.start(context.currentTime);
        }
      });
  }
  clearLookaheadTimer() {
    if (this.lookaheadTimer !== null) {
      clearInterval(this.lookaheadTimer);
      this.lookaheadTimer = null;
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.playing = false;
    this.transportCommitted = false;
    this.clearLookaheadTimer();
    this.abort.abort();
    this.stopFallbackNodes();
    if (this.node) {
      this.node.port.postMessage({ type: 'dispose' });
      this.node.port.onmessage = null;
      this.node.disconnect();
      this.node.port.close();
      this.node = null;
    }
    if (this.context && this.context.state !== 'closed') {
      void this.context.close().catch(() => {});
    }
  }
}
