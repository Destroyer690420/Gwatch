export interface BoostedMicOptions {
  initialGain?: number;
  noiseFilter?: boolean;
  gateThresholdDb?: number;
  autoGainControl?: boolean;
  onGateStateChange?: (isOpen: boolean) => void;
}

export interface BoostedMicHandle {
  stream: MediaStream;
  setGain: (gain: number) => void;
  setMuted: (muted: boolean) => void;
  setNoiseFilter: (enabled: boolean) => void;
  setGateThresholdDb: (db: number) => void;
  cleanup: () => void;
}

const NOISE_GATE_WORKLET_CODE = `
class GwatchLookaheadGateProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.enabled = opts.enabled !== false;
    this.thresholdDb = typeof opts.thresholdDb === 'number' ? opts.thresholdDb : -52;

    const lookaheadSec = 0.03; // 30ms lookahead prevents clipping first syllables
    this.lookaheadLen = Math.max(1, Math.round(sampleRate * lookaheadSec));
    this.ringBuffer = new Float32Array(this.lookaheadLen);
    this.writeIdx = 0;

    this.env = 0;
    this.envAttack = 1 - Math.exp(-1 / (sampleRate * 0.0015));
    this.envRelease = 1 - Math.exp(-1 / (sampleRate * 0.045));

    this.currentGain = this.enabled ? 0 : 1;
    this.openCoeff = 1 - Math.exp(-1 / (sampleRate * 0.003));
    this.closeCoeff = 1 - Math.exp(-1 / (sampleRate * 0.14));

    this.holdSamples = Math.round(sampleRate * 0.35);
    this.holdCounter = 0;
    this.lastReportedOpen = !this.enabled;

    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (typeof data.enabled === 'boolean') {
        this.enabled = data.enabled;
        if (!this.enabled) {
          this.currentGain = 1;
          this.reportState(true);
        }
      }
      if (typeof data.thresholdDb === 'number') {
        this.thresholdDb = data.thresholdDb;
      }
    };
  }

  reportState(isOpen) {
    if (this.lastReportedOpen !== isOpen) {
      this.lastReportedOpen = isOpen;
      this.port.postMessage({ gateOpen: isOpen });
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const inCh = input && input[0];
    const outCh = output[0];
    if (!inCh) {
      outCh.fill(0);
      return true;
    }

    const openThreshLinear = Math.pow(10, this.thresholdDb / 20);
    const closeThreshLinear = Math.pow(10, (this.thresholdDb - 5) / 20);

    for (let i = 0; i < inCh.length; i++) {
      const x = inCh[i];
      const delayed = this.ringBuffer[this.writeIdx];
      this.ringBuffer[this.writeIdx] = x;
      this.writeIdx++;
      if (this.writeIdx >= this.lookaheadLen) {
        this.writeIdx = 0;
      }

      if (!this.enabled) {
        outCh[i] = x;
        continue;
      }

      const absX = x < 0 ? -x : x;
      if (absX > this.env) {
        this.env += this.envAttack * (absX - this.env);
      } else {
        this.env += this.envRelease * (absX - this.env);
      }

      let targetGain = 0;
      if (this.env >= openThreshLinear) {
        this.holdCounter = this.holdSamples;
        targetGain = 1;
      } else if (this.holdCounter > 0) {
        if (this.env >= closeThreshLinear) {
          this.holdCounter = this.holdSamples;
        } else {
          this.holdCounter--;
        }
        targetGain = 1;
      }

      if (targetGain > this.currentGain) {
        this.currentGain += this.openCoeff * (targetGain - this.currentGain);
      } else {
        this.currentGain += this.closeCoeff * (targetGain - this.currentGain);
      }

      outCh[i] = delayed * this.currentGain;
    }

    if (this.enabled) {
      this.reportState(this.holdCounter > 0);
    }

    for (let ch = 1; ch < output.length; ch++) {
      output[ch].set(outCh);
    }
    return true;
  }
}

registerProcessor('gwatch-lookahead-gate', GwatchLookaheadGateProcessor);
`;

/**
 * Captures the local microphone and routes it through:
 *   1. Voice-band filters (100 Hz high-pass + 6.5 kHz low-pass) when noiseFilter is enabled
 *   2. Real-time AudioWorklet 30ms-lookahead noise gate (runs unthrottled on audio thread
 *      even when the Host tab is in the background, preventing clipped starting words)
 *   3. Boost GainNode (0.25x - 4.0x) + soft DynamicsCompressor limiter
 */
export async function createBoostedMic(
  options: BoostedMicOptions | number = {}
): Promise<BoostedMicHandle> {
  const opts: BoostedMicOptions =
    typeof options === 'number' ? { initialGain: options } : options;

  const initialGain = opts.initialGain ?? 1;
  let noiseFilterEnabled = opts.noiseFilter ?? false;
  let gateThresholdDb = clampThresholdDb(opts.gateThresholdDb ?? -52);
  const autoGainControl = opts.autoGainControl ?? true;
  const onGateStateChange = opts.onGateStateChange;

  const rawStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    return {
      stream: rawStream,
      setGain: () => {},
      setMuted: (muted: boolean) => {
        rawStream.getAudioTracks().forEach((t) => {
          t.enabled = !muted;
        });
      },
      setNoiseFilter: () => {},
      setGateThresholdDb: () => {},
      cleanup: () => {
        rawStream.getTracks().forEach((t) => t.stop());
      },
    };
  }

  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => {});
  }

  const source = audioCtx.createMediaStreamSource(rawStream);

  // Voice-band filtering removes fan hum (<100 Hz) and broadband white noise (>6.5 kHz)
  const highpass = audioCtx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = noiseFilterEnabled ? 100 : 10;
  highpass.Q.value = 0.707;

  const lowpass = audioCtx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = noiseFilterEnabled ? 6500 : 20000;
  lowpass.Q.value = 0.707;

  const boostGain = audioCtx.createGain();
  boostGain.gain.value = clampGain(initialGain);

  const compressor = audioCtx.createDynamicsCompressor();
  compressor.threshold.value = -12;
  compressor.knee.value = 12;
  compressor.ratio.value = 8;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.15;

  const destination = audioCtx.createMediaStreamDestination();

  source.connect(highpass);
  highpass.connect(lowpass);

  let workletNode: AudioWorkletNode | null = null;
  let fallbackTimer: number | null = null;
  let fallbackGateGain: GainNode | null = null;
  let fallbackDelay: DelayNode | null = null;
  let fallbackAnalyser: AnalyserNode | null = null;
  let isMuted = false;

  if (audioCtx.audioWorklet) {
    try {
      const blobUrl = URL.createObjectURL(
        new Blob([NOISE_GATE_WORKLET_CODE], { type: 'application/javascript' })
      );
      try {
        await audioCtx.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }

      workletNode = new AudioWorkletNode(audioCtx, 'gwatch-lookahead-gate', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: {
          enabled: noiseFilterEnabled,
          thresholdDb: gateThresholdDb,
        },
      });
      workletNode.port.onmessage = (event) => {
        if (typeof event.data?.gateOpen === 'boolean') {
          onGateStateChange?.(event.data.gateOpen);
        }
      };

      lowpass.connect(workletNode);
      workletNode.connect(boostGain);
    } catch {
      workletNode = null;
    }
  }

  if (!workletNode) {
    // Fallback path with 30ms DelayNode lookahead if AudioWorklet is unavailable
    fallbackAnalyser = audioCtx.createAnalyser();
    fallbackAnalyser.fftSize = 512;
    const buf = new Float32Array(fallbackAnalyser.fftSize);

    fallbackDelay = audioCtx.createDelay(0.1);
    fallbackDelay.delayTime.value = noiseFilterEnabled ? 0.03 : 0;

    fallbackGateGain = audioCtx.createGain();
    fallbackGateGain.gain.value = noiseFilterEnabled ? 0 : 1;

    lowpass.connect(fallbackAnalyser);
    lowpass.connect(fallbackDelay);
    fallbackDelay.connect(fallbackGateGain);
    fallbackGateGain.connect(boostGain);

    let gateOpen = !noiseFilterEnabled;
    let lastAboveTime = 0;

    fallbackTimer = window.setInterval(() => {
      if (isMuted || !fallbackAnalyser || !fallbackGateGain) return;
      if (!noiseFilterEnabled) {
        if (!gateOpen) {
          gateOpen = true;
          fallbackGateGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.004);
          onGateStateChange?.(true);
        }
        return;
      }

      fallbackAnalyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) {
        const a = buf[i] < 0 ? -buf[i] : buf[i];
        if (a > peak) peak = a;
      }
      const db = peak > 1e-7 ? 20 * Math.log10(peak) : -120;
      const nowMs = performance.now();

      if (db >= gateThresholdDb) {
        lastAboveTime = nowMs;
        if (!gateOpen) {
          gateOpen = true;
          fallbackGateGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.004);
          onGateStateChange?.(true);
        }
      } else if (gateOpen && db < gateThresholdDb - 5 && nowMs - lastAboveTime > 350) {
        gateOpen = false;
        fallbackGateGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.12);
        onGateStateChange?.(false);
      }
    }, 10);
  }

  boostGain.connect(compressor);
  compressor.connect(destination);

  return {
    stream: destination.stream,
    setGain: (gain: number) => {
      boostGain.gain.setTargetAtTime(clampGain(gain), audioCtx.currentTime, 0.02);
    },
    setMuted: (muted: boolean) => {
      isMuted = muted;
      rawStream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
      destination.stream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
    },
    setNoiseFilter: (enabled: boolean) => {
      noiseFilterEnabled = enabled;
      highpass.frequency.setTargetAtTime(enabled ? 100 : 10, audioCtx.currentTime, 0.02);
      lowpass.frequency.setTargetAtTime(enabled ? 6500 : 20000, audioCtx.currentTime, 0.02);
      workletNode?.port.postMessage({ enabled });
      if (fallbackDelay) {
        fallbackDelay.delayTime.setTargetAtTime(enabled ? 0.03 : 0, audioCtx.currentTime, 0.01);
      }
      if (!enabled) {
        onGateStateChange?.(true);
      }
    },
    setGateThresholdDb: (db: number) => {
      gateThresholdDb = clampThresholdDb(db);
      workletNode?.port.postMessage({ thresholdDb: gateThresholdDb });
    },
    cleanup: () => {
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
      }
      try {
        source.disconnect();
        highpass.disconnect();
        lowpass.disconnect();
        workletNode?.disconnect();
        fallbackAnalyser?.disconnect();
        fallbackDelay?.disconnect();
        fallbackGateGain?.disconnect();
        boostGain.disconnect();
        compressor.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      rawStream.getTracks().forEach((t) => t.stop());
      destination.stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close().catch(() => {});
    },
  };
}

function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.25, value));
}

function clampThresholdDb(db: number): number {
  if (!Number.isFinite(db)) return -52;
  return Math.min(-20, Math.max(-65, db));
}
