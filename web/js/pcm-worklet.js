/**
 * 「看得见」音频处理线程（AudioWorklet）
 * 由 common.js 通过 audioWorklet.addModule('/js/pcm-worklet.js') 加载。
 * 单独成文件而不是 Blob URL，是为了兼容 iOS Safari。
 */

/* 采集：设备采样率 → 16k 单声道，每 20ms 输出一包 */
class PcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const target = (options.processorOptions && options.processorOptions.targetRate) || 16000;
    this.ratio = sampleRate / target;
    this.sum = 0;
    this.count = 0;
    this.chunk = new Int16Array(320);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i];
      this.count++;
      if (this.count >= this.ratio) {
        let v = this.sum / this.count;
        this.sum = 0;
        this.count = 0;
        v = v < -1 ? -1 : v > 1 ? 1 : v;
        this.chunk[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.n >= this.chunk.length) {
          const out = this.chunk.slice(0);
          this.port.postMessage(out, [out.buffer]);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);

/* 播放：16k PCM → 设备采样率，带 120ms 抖动缓冲与漂移修正 */
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    // 每个输出采样需要前进多少个 16k 源采样（48k 时是 1/3，8k 时是 2）
    this.ratio = 16000 / sampleRate;
    this.cap = 16000 * 4;
    this.ring = new Float32Array(this.cap);
    this.write = 0; // 已写入的源采样数
    this.pos = 0;   // 当前播放位置（浮点，源采样单位）
    this.primed = false;
    this.target = 16000 * 0.12;

    this.port.onmessage = (e) => {
      const data = e.data;
      for (let i = 0; i < data.length; i++) {
        this.ring[(this.write + i) % this.cap] = data[i] / 32768;
      }
      this.write += data.length;
      if (this.write - this.pos > this.cap) this.pos = this.write - this.cap;
    };
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!this.primed) {
      if (this.write >= this.target) {
        this.primed = true;
        this.pos = this.write - this.target;
      } else {
        out.fill(0);
        return true;
      }
    }
    // 延迟过大就丢掉一段，保持通话实时
    if (this.write - this.pos > 16000 * 0.8) this.pos = this.write - 16000 * 0.2;

    for (let i = 0; i < out.length; i++) {
      const idx = Math.floor(this.pos);
      const frac = this.pos - idx;
      const a = this.ring[idx % this.cap];
      const b = this.ring[(idx + 1) % this.cap];
      out[i] = idx + 1 <= this.write ? a * (1 - frac) + b * frac : 0;
      this.pos += this.ratio;
    }
    if (this.pos > this.write) {
      this.pos = this.write;
      this.primed = false;
    }
    return true;
  }
}
registerProcessor('pcm-play', PcmPlayer);
