export interface BoostedMicHandle {
  stream: MediaStream;
  setGain: (gain: number) => void;
  setMuted: (muted: boolean) => void;
  cleanup: () => void;
}

/**
 * Captures the local microphone and routes it through a Web Audio GainNode
 * + soft DynamicsCompressor limiter so mic intensity can be boosted up to 4x
 * cleanly without harsh digital clipping.
 */
export async function createBoostedMic(initialGain = 1): Promise<BoostedMicHandle> {
  const rawStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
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
  const gainNode = audioCtx.createGain();
  gainNode.gain.value = clampGain(initialGain);

  const compressor = audioCtx.createDynamicsCompressor();
  compressor.threshold.value = -12;
  compressor.knee.value = 12;
  compressor.ratio.value = 8;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.15;

  const destination = audioCtx.createMediaStreamDestination();

  source.connect(gainNode);
  gainNode.connect(compressor);
  compressor.connect(destination);

  return {
    stream: destination.stream,
    setGain: (gain: number) => {
      const clamped = clampGain(gain);
      gainNode.gain.setTargetAtTime(clamped, audioCtx.currentTime, 0.02);
    },
    setMuted: (muted: boolean) => {
      rawStream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
      destination.stream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
    },
    cleanup: () => {
      try {
        source.disconnect();
        gainNode.disconnect();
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
