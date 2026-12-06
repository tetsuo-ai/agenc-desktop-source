/* Vite emits this as a separate worklet asset. No media leaves this process. */
class WhisperCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(1024);
    this.length = 0;
    this.pending = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === "ack") this.pending = Math.max(0, this.pending - 1);
      if (data === "stop") {
        this.stopped = true;
        this.chunk.fill(0);
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    for (let index = 0; index < channels[0].length; index += 1) {
      let sample = 0;
      for (const channel of channels) sample += channel[index] || 0;
      this.chunk[this.length++] = sample / channels.length;
      if (this.length !== this.chunk.length) continue;
      if (this.pending >= 8) {
        this.stopped = true;
        this.chunk.fill(0);
        this.port.postMessage({ type: "overrun" });
        return false;
      }
      this.port.postMessage({ type: "pcm", samples: this.chunk }, [this.chunk.buffer]);
      this.pending += 1;
      this.chunk = new Float32Array(1024);
      this.length = 0;
    }
    // Outputs stay zero-filled: capture never plays microphone audio back.
    return true;
  }
}

registerProcessor("agenc-whisper-capture", WhisperCaptureProcessor);
