// AudioWorkletProcessor served from 'self' (CSP-safe, zero blob: URLs).
// Resamples microphone input from the device's native sampleRate to 16 kHz mono
// signed 16-bit PCM using a 3-tap anti-alias filter + linear interpolation,
// emitting ~240 ms chunks (3840 samples) for low-latency live TinyASR streaming.
class MolChatPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.phase = 0;
    this.prevRaw = 0;
    this.prevFilt = 0;
    this.out = [];
    this.chunkSize = 3840; // 240 ms at 16 kHz
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === "flush") {
        this.flush();
      }
    };
  }

  flush() {
    if (this.out.length === 0) return;
    const pcm = Int16Array.from(this.out);
    this.out = [];
    this.port.postMessage(pcm, [pcm.buffer]);
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    const r = this.ratio;
    const n = channel.length;
    const filt = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? channel[j - 1] : this.prevRaw;
      const b = channel[j];
      const d = j + 1 < n ? channel[j + 1] : channel[j];
      filt[j] = r >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.phase;
    while (t < n - 1) {
      const k = Math.floor(t);
      const frac = t - k;
      const s0 = k < 0 ? this.prevFilt : filt[k];
      const s1 = filt[k + 1];
      const val = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, val));
      this.out.push(Math.round(clamped * 32767));
      t += r;
    }
    this.phase = t - n;
    this.prevRaw = channel[n - 1];
    this.prevFilt = filt[n - 1];
    if (this.out.length >= this.chunkSize) {
      this.flush();
    }
    return true;
  }
}

registerProcessor("molchat-pcm-processor", MolChatPcmProcessor);
