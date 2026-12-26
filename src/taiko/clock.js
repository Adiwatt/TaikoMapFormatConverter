export class ClockBridge {
  contextAtPerf = 0;
  perfAnchor = 0;
  initialized = false;
  latencyKnown = false;
  usingOutputTimestamp = false;
  constructor(source) {
    this.source = source;
  }
  refresh(perfMs) {
    const source = this.source;
    if (source.state !== 'running') return false;
    const stamp = source.getOutputTimestamp?.();
    const valid =
      !!stamp &&
      Number.isFinite(stamp.contextTime) &&
      Number.isFinite(stamp.performanceTime) &&
      stamp.contextTime > 0 &&
      stamp.performanceTime > 0 &&
      Math.abs(perfMs - stamp.performanceTime) < 500 &&
      stamp.contextTime <= source.currentTime + 0.1 &&
      source.currentTime - stamp.contextTime < 2;
    let contextSample;
    if (valid) {
      contextSample = Math.round(
        (stamp.contextTime + (perfMs - stamp.performanceTime) / 1000) *
          source.sampleRate,
      );
      this.latencyKnown = true;
    } else {
      const latencies = [source.baseLatency, source.outputLatency].filter(
        (value) =>
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= 0 &&
          value < 2,
      );
      this.latencyKnown = latencies.length > 0;
      contextSample = Math.round(
        (source.currentTime -
          latencies.reduce((sum, value) => sum + value, 0)) *
          source.sampleRate,
      );
    }
    const old = this.contextSampleAt(perfMs);
    const discontinuity =
      this.initialized &&
      Math.abs(old - contextSample) > source.sampleRate * 0.1;
    this.contextAtPerf = contextSample;
    this.perfAnchor = perfMs;
    this.initialized = true;
    this.usingOutputTimestamp = valid;
    return !discontinuity;
  }
  contextSampleAt(perfMs) {
    return Math.round(
      this.contextAtPerf +
        ((perfMs - this.perfAnchor) / 1000) * this.source.sampleRate,
    );
  }
  outputPerfAt(contextSample) {
    return (
      this.perfAnchor +
      ((contextSample - this.contextAtPerf) / this.source.sampleRate) * 1000
    );
  }
  reset() {
    this.initialized = false;
  }
}
