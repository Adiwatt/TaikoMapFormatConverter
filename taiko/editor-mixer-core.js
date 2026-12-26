/**
 * Unified single-stream PCM mixer for the online chart editor.
 * Follows the exact same sample-locked architecture as public/taiko/mixer-core.js:
 * song PCM and Don/Ka hit PCM are mixed sample-by-sample into one AudioWorklet
 * output stream. At 1x speed song samples are read verbatim (0-sample offset);
 * at non-1x speeds a centered zero-lag Hann WSOLA time-stretcher preserves pitch
 * while staying locked to the exact song timeline with zero cumulative drift.
 */
export class EditorPcmMixer {
  constructor(sampleRate, song, sounds, emit) {
    this.sampleRate = sampleRate;
    this.song = song?.length ? song : [new Float32Array(0)];
    this.sounds = sounds ?? {
      don: new Float32Array(0),
      ka: new Float32Array(0),
    };
    this.emit = emit ?? (() => {});
    this.wsolaSize = sampleRate >= 32000 ? 1024 : 512;
    this.wsolaHalf = this.wsolaSize >> 1;
    this.wsolaSearch = this.wsolaSize >> 4;
    this.hann = new Float32Array(this.wsolaSize);
    for (let i = 0; i < this.wsolaSize; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / this.wsolaSize));
    }
    this.queue = [];
    this.voices = [];
    this.events = new Set();
    this.generation = 0;
    this.epoch = 0;
    this.mappingVersion = 0;
    this.sequence = 0;
    this.nextSample = 0;
    this.contextStart = 0;
    this.songStart = 0;
    this.rate = 1;
    this.running = false;
    this.musicGain = 0.75;
    this.hitGain = 0.65;
    this.soundsEnabled = true;
    this.voicesStolen = 0;
    this.wsolaSlot = 0;
    this.originA = 0;
    this.originB = 0;
  }

  setSong(song) {
    this.song = song?.length ? song : [new Float32Array(0)];
    if (this.running && this.rate !== 1) this.resetWsola();
  }

  setSounds(sounds) {
    if (sounds) this.sounds = sounds;
  }

  songPosAt(sample) {
    return this.running
      ? this.songStart + (sample - this.contextStart) * this.rate
      : this.songStart;
  }

  receipt(cmd, status, sample) {
    this.emit({
      type: 'receipt',
      command: cmd.type,
      generation: cmd.generation ?? this.generation,
      epoch: this.epoch,
      mappingVersion: this.mappingVersion,
      eventId: cmd.eventId,
      requestedContextSample: cmd.targetContextSample,
      actualContextSample: sample,
      actualSongSample: this.songPosAt(sample),
      running: this.running,
      status,
      renderedThroughSample: this.nextSample - 1,
      earliestWritableSample: this.nextSample,
    });
  }

  resetWsola() {
    const H = this.wsolaHalf;
    this.wsolaSlot = 0;
    this.originA = Math.round(this.songStart) - H;
    this.originB = this.findGrainOrigin(1, this.originA);
  }

  findGrainOrigin(slot, prevOrigin) {
    const H = this.wsolaHalf;
    const S = this.wsolaSearch;
    const idealOrigin = Math.round(this.songStart + slot * H * this.rate) - H;
    const ch0 = this.song[0];
    if (!ch0 || !ch0.length) return idealOrigin;
    const nat = prevOrigin + H;
    if (
      nat + H <= 0 ||
      nat >= ch0.length ||
      idealOrigin + H + S <= 0 ||
      idealOrigin - S >= ch0.length
    ) {
      return idealOrigin;
    }
    let bestDelta = 0;
    let bestScore = -Infinity;
    for (let delta = -S; delta <= S; delta += 2) {
      let dot = 0;
      let energyB = 0;
      const cand = idealOrigin + delta;
      for (let k = 0; k < H; k += 8) {
        const a = ch0[nat + k] ?? 0;
        const b = ch0[cand + k] ?? 0;
        dot += a * b;
        energyB += b * b;
      }
      const score =
        (energyB > 1e-12 ? dot / Math.sqrt(energyB) : 0) -
        Math.abs(delta) * 1e-6;
      if (score > bestScore) {
        bestScore = score;
        bestDelta = delta;
      }
    }
    return idealOrigin + bestDelta;
  }

  cancelQueued(sample = this.nextSample, predicate = () => true) {
    const kept = [];
    for (const item of this.queue) {
      if (predicate(item)) {
        if (item.eventId) this.events.delete(item.eventId);
        this.receipt(item, 'cancelled', sample);
      } else {
        kept.push(item);
      }
    }
    this.queue = kept;
  }

  enqueue(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.type === 'preview') {
      const pcm = this.sounds[cmd.soundKey];
      if (!pcm || !pcm.length) return;
      const gain =
        Number.isFinite(cmd.gain) && cmd.gain >= 0 && cmd.gain <= 2
          ? cmd.gain
          : 1;
      const hitGain =
        Number.isFinite(cmd.hitGain) && cmd.hitGain >= 0 && cmd.hitGain <= 1
          ? cmd.hitGain
          : this.hitGain || 0.65;
      this.pushVoice(pcm, this.nextSample, gain, hitGain);
      return;
    }
    if (cmd.type === 'pause') {
      if (
        Number.isSafeInteger(cmd.generation) &&
        cmd.generation < this.generation
      )
        return;
      if (Number.isSafeInteger(cmd.generation))
        this.generation = cmd.generation;
      this.cancelQueued(this.nextSample);
      this.songStart = this.songPosAt(this.nextSample);
      this.contextStart = this.nextSample;
      this.running = false;
      this.voices.length = 0;
      this.events.clear();
      this.receipt(cmd, 'rendered-and-committed', this.nextSample);
      return;
    }
    if (cmd.type === 'sounds') {
      if (
        Number.isSafeInteger(cmd.generation) &&
        cmd.generation < this.generation
      )
        return;
      this.soundsEnabled = Boolean(cmd.enabled);
      if (
        Number.isFinite(cmd.hitGain) &&
        cmd.hitGain >= 0 &&
        cmd.hitGain <= 1
      ) {
        this.hitGain = cmd.hitGain;
      }
      if (!this.soundsEnabled) {
        this.cancelQueued(this.nextSample, (item) => item.type === 'hit');
        this.voices.length = 0;
      }
      return;
    }
    if (cmd.type === 'start') {
      if (
        !Number.isSafeInteger(cmd.generation) ||
        !Number.isSafeInteger(cmd.epoch) ||
        !Number.isSafeInteger(cmd.mappingVersion) ||
        !Number.isSafeInteger(cmd.targetContextSample) ||
        !Number.isFinite(cmd.songStart) ||
        !Number.isFinite(cmd.rate) ||
        cmd.rate <= 0
      ) {
        this.receipt(cmd, 'invalid', this.nextSample);
        return;
      }
      if (cmd.generation < this.generation) {
        this.receipt(cmd, 'cancelled', this.nextSample);
        return;
      }
      if (cmd.targetContextSample < this.nextSample) {
        this.receipt(cmd, 'late', this.nextSample);
        return;
      }
      this.cancelQueued(this.nextSample);
      this.generation = cmd.generation;
      this.events.clear();
      this.pushQueued(cmd);
      return;
    }
    if (cmd.type === 'rate') {
      if (
        !Number.isSafeInteger(cmd.generation) ||
        cmd.generation !== this.generation ||
        !Number.isSafeInteger(cmd.targetContextSample) ||
        !Number.isFinite(cmd.songStart) ||
        !Number.isFinite(cmd.rate) ||
        cmd.rate <= 0
      ) {
        this.receipt(cmd, 'invalid', this.nextSample);
        return;
      }
      if (cmd.targetContextSample < this.nextSample) {
        this.receipt(cmd, 'late', this.nextSample);
        return;
      }
      this.cancelQueued(
        this.nextSample,
        (item) =>
          (item.type === 'hit' || item.type === 'rate') &&
          item.targetContextSample >= cmd.targetContextSample,
      );
      this.pushQueued(cmd);
      return;
    }
    if (cmd.type === 'hit') {
      if (
        !Number.isSafeInteger(cmd.generation) ||
        cmd.generation !== this.generation ||
        !Number.isSafeInteger(cmd.targetContextSample) ||
        !this.sounds[cmd.soundKey] ||
        !cmd.eventId
      ) {
        this.receipt(cmd, 'invalid', this.nextSample);
        return;
      }
      if (cmd.targetContextSample < this.nextSample) {
        this.receipt(cmd, 'late', this.nextSample);
        return;
      }
      if (this.events.has(cmd.eventId)) {
        this.receipt(cmd, 'duplicate', this.nextSample);
        return;
      }
      if (this.queue.length >= 512 || this.events.size >= 65536) {
        this.receipt(cmd, 'capacity', this.nextSample);
        return;
      }
      this.events.add(cmd.eventId);
      this.pushQueued(cmd);
    }
  }

  pushQueued(cmd) {
    const seq = ++this.sequence;
    this.queue.push({ ...cmd, _seq: seq });
    this.queue.sort(
      (a, b) =>
        a.targetContextSample - b.targetContextSample || a._seq - b._seq,
    );
  }

  pushVoice(pcm, start, gain, hitGainOverride = null) {
    if (this.voices.length >= 64) {
      this.voices.shift();
      this.voicesStolen++;
    }
    this.voices.push({ pcm, start, gain, hitGainOverride });
  }

  execute(cmd, sample) {
    if (cmd.type === 'start') {
      this.contextStart = sample;
      this.songStart = cmd.songStart;
      this.rate = cmd.rate;
      this.epoch = cmd.epoch;
      this.mappingVersion = cmd.mappingVersion;
      this.musicGain =
        Number.isFinite(cmd.musicGain) &&
        cmd.musicGain >= 0 &&
        cmd.musicGain <= 1
          ? cmd.musicGain
          : 0.75;
      this.hitGain =
        Number.isFinite(cmd.hitGain) && cmd.hitGain >= 0 && cmd.hitGain <= 1
          ? cmd.hitGain
          : 0.65;
      this.soundsEnabled =
        cmd.soundsEnabled === undefined ? true : Boolean(cmd.soundsEnabled);
      this.running = true;
      this.voices.length = 0;
      if (this.rate !== 1) this.resetWsola();
      this.receipt(cmd, 'rendered-and-committed', sample);
      return;
    }
    if (cmd.type === 'rate') {
      if (!this.running || cmd.epoch !== this.epoch) {
        this.receipt(cmd, 'cancelled', sample);
        return;
      }
      this.songStart = cmd.songStart;
      this.contextStart = sample;
      this.rate = cmd.rate;
      this.mappingVersion = cmd.mappingVersion;
      if (this.rate !== 1) this.resetWsola();
      this.receipt(cmd, 'rendered-and-committed', sample);
      return;
    }
    if (cmd.type === 'hit') {
      if (
        !this.running ||
        !this.soundsEnabled ||
        cmd.epoch !== this.epoch ||
        cmd.mappingVersion !== this.mappingVersion
      ) {
        this.receipt(cmd, 'cancelled', sample);
        return;
      }
      const pcm = this.sounds[cmd.soundKey];
      const gain =
        Number.isFinite(cmd.gain) && cmd.gain >= 0 && cmd.gain <= 2
          ? cmd.gain
          : 1;
      this.pushVoice(pcm, sample, gain);
      this.receipt(cmd, 'rendered-and-committed', sample);
    }
  }

  process(outputs, startSample) {
    const length = outputs[0]?.length ?? 0;
    const H = this.wsolaHalf;
    this.nextSample = startSample;
    while (
      this.queue.length &&
      this.queue[0].targetContextSample < startSample
    ) {
      const stale = this.queue.shift();
      if (stale.eventId) this.events.delete(stale.eventId);
      this.receipt(stale, 'late', startSample);
    }
    for (let offset = 0; offset < length; offset++) {
      const sample = startSample + offset;
      this.nextSample = sample;
      while (
        this.queue.length &&
        this.queue[0].targetContextSample === sample
      ) {
        this.execute(this.queue.shift(), sample);
      }
      let phase = 0;
      if (this.running && this.rate !== 1) {
        const elapsed = sample - this.contextStart;
        const slot = Math.floor(elapsed / H);
        phase = elapsed - slot * H;
        while (this.wsolaSlot < slot) {
          this.wsolaSlot++;
          this.originA = this.originB;
          this.originB = this.findGrainOrigin(this.wsolaSlot + 1, this.originA);
        }
      }
      const baseIndex =
        this.running && this.rate === 1
          ? Math.round(this.songStart) + sample - this.contextStart
          : 0;
      for (let channel = 0; channel < outputs.length; channel++) {
        const songCh = this.song[Math.min(channel, this.song.length - 1)];
        let value = 0;
        if (this.running && songCh.length) {
          if (this.rate === 1) {
            value = (songCh[baseIndex] ?? 0) * this.musicGain;
          } else {
            const a = songCh[this.originA + H + phase] ?? 0;
            const b = songCh[this.originB + phase] ?? 0;
            value =
              (a * this.hann[H + phase] + b * this.hann[phase]) *
              this.musicGain;
          }
        }
        for (const voice of this.voices) {
          const cursor = sample - voice.start;
          if (cursor >= 0 && cursor < voice.pcm.length) {
            const gainScale =
              voice.hitGainOverride !== null
                ? voice.hitGainOverride
                : this.hitGain;
            value += voice.pcm[cursor] * voice.gain * gainScale;
          }
        }
        outputs[channel][offset] = Math.max(-1, Math.min(1, value));
      }
      this.nextSample = sample + 1;
      for (let voice = this.voices.length - 1; voice >= 0; voice--) {
        if (
          sample - this.voices[voice].start >=
          this.voices[voice].pcm.length - 1
        ) {
          this.voices.splice(voice, 1);
        }
      }
    }
    this.nextSample = startSample + length;
  }

  dispose() {
    this.cancelQueued(this.nextSample);
    this.song = [new Float32Array(0)];
    this.sounds = { don: new Float32Array(0), ka: new Float32Array(0) };
    this.voices.length = 0;
    this.events.clear();
    this.running = false;
  }
}
