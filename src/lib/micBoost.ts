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

/**
 * Captures the local microphone and routes it through:
 *   1. Voice-band filters (110 Hz high-pass + 6.2 kHz low-pass) when noiseFilter is enabled
 *   2. Real-time RMS noise gate with hysteresis and hold to silence white noise between speech
 *   3. Boost GainNode (0.25x - 4.0x) + soft DynamicsCompressor limiter
 */
export async function createBoostedMic(
  options: BoostedMicOptions | number = {}
): Promise<BoostedMicHandle> {
  const opts: BoostedMicOptions =
    typeof options === 'number' ? { initialGain: options } : options;

  const initialGain = opts.initialGain ?? 1;
  let noiseFilterEnabled = opts.noiseFilter ?? false;
  let gateThresholdDb = clampThresholdDb(opts.gateThresholdDb ?? -45);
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

  // Voice-band filtering removes fan hum (<110 Hz) and broadband white noise (>6.2 kHz)
  const highpass = audioCtx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = noiseFilterEnabled ? 110 : 10;
  highpass.Q.value = 0.707;

  const lowpass = audioCtx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = noiseFilterEnabled ? 6200 : 20000;
  lowpass.Q.value = 0.707;

  // Measure filtered signal level pre-boost so changing Gain doesn't shift the gate threshold
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;
  const timeDomainBuffer = new Float32Array(analyser.fftSize);

  const gateGain = audioCtx.createGain();
  gateGain.gain.value = noiseFilterEnabled ? 0 : 1;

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
  lowpass.connect(analyser);
  lowpass.connect(gateGain);
  gateGain.connect(boostGain);
  boostGain.connect(compressor);
  compressor.connect(destination);

  let isMuted = false;
  let gateOpen = !noiseFilterEnabled;
  let lastAboveTime = 0;
  const HOLD_MS = 220;
  const HYSTERESIS_DB = 4;

  // setInterval keeps gating active even when the Host tab is in the background
  const gateTimer = window.setInterval(() => {
    if (isMuted) return;

    if (!noiseFilterEnabled) {
      if (!gateOpen) {
        gateOpen = true;
        gateGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.015);
        onGateStateChange?.(true);
      }
      return;
    }

    analyser.getFloatTimeDomainData(timeDomainBuffer);
    let sumSquares = 0;
    for (let i = 0; i < timeDomainBuffer.length; i++) {
      const sample = timeDomainBuffer[i];
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / timeDomainBuffer.length);
    const db = rms > 1e-7 ? 20 * Math.log10(rms) : -120;
    const nowMs = performance.now();

    if (db >= gateThresholdDb) {
      lastAboveTime = nowMs;
      if (!gateOpen) {
        gateOpen = true;
        gateGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.012);
        onGateStateChange?.(true);
      }
    } else if (gateOpen) {
      const closeThresholdDb = gateThresholdDb - HYSTERESIS_DB;
      if (db < closeThresholdDb && nowMs - lastAboveTime > HOLD_MS) {
        gateOpen = false;
        gateGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.085);
        onGateStateChange?.(false);
      } else if (db >= closeThresholdDb) {
        lastAboveTime = nowMs;
      }
    }
  }, 20);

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
      highpass.frequency.setTargetAtTime(enabled ? 110 : 10, audioCtx.currentTime, 0.02);
      lowpass.frequency.setTargetAtTime(enabled ? 6200 : 20000, audioCtx.currentTime, 0.02);
      if (!enabled) {
        gateOpen = true;
        gateGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.015);
        onGateStateChange?.(true);
      }
    },
    setGateThresholdDb: (db: number) => {
      gateThresholdDb = clampThresholdDb(db);
    },
    cleanup: () => {
      window.clearInterval(gateTimer);
      try {
        source.disconnect();
        highpass.disconnect();
        lowpass.disconnect();
        analyser.disconnect();
        gateGain.disconnect();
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
  if (!Number.isFinite(db)) return -45;
  return Math.min(-20, Math.max(-65, db));
}
