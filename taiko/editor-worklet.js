/* global AudioWorkletProcessor, currentFrame, sampleRate, registerProcessor */
import { EditorPcmMixer } from './editor-mixer-core.js';

class YuradanEditorPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mixer = null;
    this.blocks = 0;
    this.disposed = false;
    this.capture = null;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'prepare') {
        this.mixer?.dispose();
        this.mixer = new EditorPcmMixer(
          data.sampleRate || sampleRate,
          data.song,
          data.sounds,
          (receipt) => {
            this.port.postMessage(receipt);
          },
        );
        this.mixer.nextSample = currentFrame;
        this.port.postMessage({
          type: 'ready',
          earliestWritableSample: currentFrame,
        });
      } else if (data.type === 'song') {
        this.mixer?.setSong(data.song);
      } else if (data.type === 'cmd') {
        this.mixer?.enqueue(data.command);
      } else if (data.type === 'dispose') {
        this.mixer?.dispose();
        this.mixer = null;
        this.disposed = true;
      } else if (
        data.type === 'capture' &&
        Number.isSafeInteger(data.from) &&
        Number.isSafeInteger(data.length) &&
        data.length > 0 &&
        data.length <= 16384
      ) {
        this.capture = {
          id: data.id,
          from: data.from,
          pcm: new Float32Array(data.length),
          remaining: data.length,
        };
      }
    };
  }

  process(_inputs, outputs) {
    if (this.disposed) return false;
    const channels = outputs[0];
    if (this.mixer && channels?.length) {
      this.mixer.process(channels, currentFrame);
      const capture = this.capture;
      if (capture) {
        const begin = Math.max(currentFrame, capture.from);
        const end = Math.min(
          currentFrame + channels[0].length,
          capture.from + capture.pcm.length,
        );
        if (end > begin) {
          capture.pcm.set(
            channels[0].subarray(begin - currentFrame, end - currentFrame),
            begin - capture.from,
          );
          capture.remaining -= end - begin;
        }
        if (capture.remaining <= 0) {
          this.port.postMessage(
            {
              type: 'capture',
              id: capture.id,
              from: capture.from,
              pcm: capture.pcm,
            },
            [capture.pcm.buffer],
          );
          this.capture = null;
        }
      }
      if (++this.blocks % 16 === 0) {
        this.port.postMessage({
          type: 'progress',
          renderedThroughSample: this.mixer.nextSample - 1,
          earliestWritableSample: this.mixer.nextSample,
          blockSize: channels[0].length,
          songSample: this.mixer.songPosAt(this.mixer.nextSample),
          running: this.mixer.running,
          voicesStolen: this.mixer.voicesStolen,
        });
      }
    }
    return true;
  }
}

registerProcessor('yuradan-editor-pcm', YuradanEditorPcmProcessor);
