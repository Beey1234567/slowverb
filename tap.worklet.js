// Peak limiter (untouched below full scale) plus a tap that feeds the recorder.
const CHUNK = 4096;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.gain = 1;
    this.release = 1 - Math.exp(-1 / (0.12 * sampleRate));
    this.recording = false;
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data === 'start') {
        this.reset();
        this.recording = true;
      } else if (data === 'stop') {
        this.recording = false;
        if (this.fill) this.flush();
        this.port.postMessage('stopped');
      }
    };
  }

  reset() {
    this.left = new Float32Array(CHUNK);
    this.right = new Float32Array(CHUNK);
    this.fill = 0;
    this.peak = 0;
  }

  flush() {
    const left = this.left.slice(0, this.fill);
    const right = this.right.slice(0, this.fill);
    this.port.postMessage({ left, right, peak: this.peak }, [left.buffer, right.buffer]);
    this.fill = 0;
    this.peak = 0;
  }

  process([input], [output]) {
    const [outL, outR] = output;
    const inL = input[0];
    const inR = input[1] || inL;
    for (let i = 0; i < outL.length; i++) {
      const l = inL ? inL[i] : 0;
      const r = inR ? inR[i] : 0;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      this.gain += (1 - this.gain) * this.release;
      if (peak * this.gain > 1) this.gain = 1 / peak;
      outL[i] = l * this.gain;
      outR[i] = r * this.gain;
      if (this.recording) {
        this.left[this.fill] = outL[i];
        this.right[this.fill] = outR[i];
        this.peak = Math.max(this.peak, peak * this.gain);
        if (++this.fill === CHUNK) this.flush();
      }
    }
    return true;
  }
}

registerProcessor('tap', Tap);
