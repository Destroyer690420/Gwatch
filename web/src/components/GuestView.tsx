import type { DataConnection, MediaConnection } from 'peerjs';
import Peer from 'peerjs';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ChevronRight,
  CornerDownLeft,
  Expand,
  Lock,
  Maximize,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Send,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  exitDocumentFullscreen,
  getFullscreenElement,
  getHostPeerId,
  mapClientPointToVideoNorm,
  PEER_CONFIG,
  requestElementFullscreen,
  type ControlCommand,
  type HostStatusMessage,
  type StreamCallMetadata,
} from '../lib/peerConfig';
import { createBoostedMic, type BoostedMicHandle } from '../lib/micBoost';

interface Ripple {
  id: number;
  x: number;
  y: number;
}

interface GuestViewProps {
  roomId: string;
}

export function GuestView({ roomId }: GuestViewProps) {
  const [connStatus, setConnStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting'
  );
  const [hostStatus, setHostStatus] = useState<HostStatusMessage>({
    type: 'host-status',
    controlsLocked: false,
    screenActive: false,
    tabSelected: false,
  });
  const [hasScreenStream, setHasScreenStream] = useState(false);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);

  const [micJoined, setMicJoined] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [voiceVolume, setVoiceVolume] = useState(1);
  const [micGain, setMicGain] = useState(1);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pillCollapsed, setPillCollapsed] = useState(false);
  const [pillFaded, setPillFaded] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const [isPlayingIndicator, setIsPlayingIndicator] = useState(true);
  const [isPhoneFullscreen, setIsPhoneFullscreen] = useState(false);
  const [fullscreenPromptDismissed, setFullscreenPromptDismissed] = useState(false);

  const peerRef = useRef<Peer | null>(null);
  const dataConnRef = useRef<DataConnection | null>(null);
  const screenCallRef = useRef<MediaConnection | null>(null);
  const outgoingVoiceCallRef = useRef<MediaConnection | null>(null);
  const incomingVoiceCallRef = useRef<MediaConnection | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micHandleRef = useRef<BoostedMicHandle | null>(null);

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const inactivityTimerRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  const resetInactivityTimer = useCallback(() => {
    setPillFaded(false);
    if (inactivityTimerRef.current !== null) {
      window.clearTimeout(inactivityTimerRef.current);
    }
    inactivityTimerRef.current = window.setTimeout(() => {
      setPillFaded(true);
    }, 4000);
  }, []);

  useEffect(() => {
    resetInactivityTimer();
    return () => {
      if (inactivityTimerRef.current !== null) {
        window.clearTimeout(inactivityTimerRef.current);
      }
    };
  }, [resetInactivityTimer]);

  useEffect(() => {
    if (drawerOpen) {
      setPillFaded(false);
      if (inactivityTimerRef.current !== null) {
        window.clearTimeout(inactivityTimerRef.current);
      }
    } else {
      resetInactivityTimer();
    }
  }, [drawerOpen, resetInactivityTimer]);

  useEffect(() => {
    if (voiceAudioRef.current) {
      voiceAudioRef.current.volume = voiceVolume;
    }
  }, [voiceVolume]);

  useEffect(() => {
    micHandleRef.current?.setGain(micGain);
  }, [micGain]);

  useEffect(() => {
    const onFsChange = () => {
      setIsPhoneFullscreen(Boolean(getFullscreenElement()));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const enterPhoneFullscreen = useCallback(async () => {
    resetInactivityTimer();
    const entered = await requestElementFullscreen(stageContainerRef.current);
    if (!entered) {
      // Fallback for iOS Safari where container fullscreen is unsupported
      const iosVideo = videoRef.current as
        | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
        | null;
      try {
        iosVideo?.webkitEnterFullscreen?.();
      } catch {
        // Ignore if native fullscreen fallback is unavailable
      }
    }
  }, [resetInactivityTimer]);

  const togglePhoneFullscreen = useCallback(async () => {
    resetInactivityTimer();
    if (getFullscreenElement()) {
      await exitDocumentFullscreen();
    } else {
      await enterPhoneFullscreen();
    }
  }, [enterPhoneFullscreen, resetInactivityTimer]);

  const sendCommand = useCallback(
    (command: ControlCommand) => {
      resetInactivityTimer();
      const conn = dataConnRef.current;
      if (!conn || !conn.open) return;
      try {
        conn.send(command);
      } catch {
        // Ignore transient DataChannel errors
      }
    },
    [resetInactivityTimer]
  );

  const attemptVideoPlayback = useCallback(async (videoEl: HTMLVideoElement) => {
    try {
      videoEl.muted = false;
      await videoEl.play();
      setNeedsAudioUnlock(false);
    } catch {
      try {
        videoEl.muted = true;
        await videoEl.play();
        setNeedsAudioUnlock(true);
      } catch {
        setNeedsAudioUnlock(true);
      }
    }
  }, []);

  const unlockAudio = useCallback(async () => {
    resetInactivityTimer();
    const videoEl = videoRef.current;
    const audioEl = voiceAudioRef.current;

    if (videoEl) {
      videoEl.muted = false;
      try {
        await videoEl.play();
      } catch {
        // Keep overlay if browser still blocks
      }
    }
    if (audioEl && audioEl.srcObject) {
      audioEl.muted = false;
      try {
        await audioEl.play();
      } catch {
        // Ignore audio element play errors
      }
    }
    setNeedsAudioUnlock(false);
    void enterPhoneFullscreen();
  }, [enterPhoneFullscreen, resetInactivityTimer]);

  const connectToHost = useCallback(() => {
    const existingPeer = peerRef.current;
    if (existingPeer && !existingPeer.destroyed) {
      existingPeer.destroy();
    }

    setConnStatus('connecting');
    const peer = new Peer(PEER_CONFIG);
    peerRef.current = peer;
    const hostPeerId = getHostPeerId(roomId);

    peer.on('open', () => {
      const conn = peer.connect(hostPeerId, { reliable: true });
      dataConnRef.current = conn;

      conn.on('open', () => {
        setConnStatus('connected');
        if (micStreamRef.current) {
          const voiceCall = peer.call(hostPeerId, micStreamRef.current, {
            metadata: { type: 'voice' } satisfies StreamCallMetadata,
          });
          outgoingVoiceCallRef.current = voiceCall;
        }
      });

      conn.on('data', (raw) => {
        if (raw && typeof raw === 'object' && (raw as HostStatusMessage).type === 'host-status') {
          setHostStatus(raw as HostStatusMessage);
        }
      });

      conn.on('close', () => {
        setConnStatus('disconnected');
        setHasScreenStream(false);
      });

      conn.on('error', () => {
        setConnStatus('disconnected');
      });
    });

    peer.on('call', (call) => {
      const metadata = call.metadata as StreamCallMetadata | undefined;
      call.answer();

      if (metadata?.type === 'voice') {
        if (incomingVoiceCallRef.current && incomingVoiceCallRef.current !== call) {
          incomingVoiceCallRef.current.close();
        }
        incomingVoiceCallRef.current = call;

        call.on('stream', (remoteStream) => {
          if (voiceAudioRef.current) {
            voiceAudioRef.current.srcObject = remoteStream;
            voiceAudioRef.current.volume = voiceVolume;
            void voiceAudioRef.current.play().catch(() => {
              setNeedsAudioUnlock(true);
            });
          }
        });

        call.on('close', () => {
          if (incomingVoiceCallRef.current === call) {
            incomingVoiceCallRef.current = null;
          }
        });
        return;
      }

      // Default / 'screen' stream
      if (screenCallRef.current && screenCallRef.current !== call) {
        screenCallRef.current.close();
      }
      screenCallRef.current = call;

      call.on('stream', (remoteStream) => {
        setHasScreenStream(true);
        if (videoRef.current) {
          videoRef.current.srcObject = remoteStream;
          void attemptVideoPlayback(videoRef.current);
        }
      });

      call.on('close', () => {
        if (screenCallRef.current === call) {
          screenCallRef.current = null;
          setHasScreenStream(false);
        }
      });

      call.on('error', () => {
        if (screenCallRef.current === call) {
          screenCallRef.current = null;
          setHasScreenStream(false);
        }
      });
    });

    peer.on('error', () => {
      setConnStatus('disconnected');
    });
  }, [roomId, attemptVideoPlayback, voiceVolume]);

  useEffect(() => {
    connectToHost();

    return () => {
      if (dataConnRef.current) {
        dataConnRef.current.close();
        dataConnRef.current = null;
      }
      if (screenCallRef.current) {
        screenCallRef.current.close();
        screenCallRef.current = null;
      }
      if (outgoingVoiceCallRef.current) {
        outgoingVoiceCallRef.current.close();
        outgoingVoiceCallRef.current = null;
      }
      if (incomingVoiceCallRef.current) {
        incomingVoiceCallRef.current.close();
        incomingVoiceCallRef.current = null;
      }
      if (micHandleRef.current) {
        micHandleRef.current.cleanup();
        micHandleRef.current = null;
        micStreamRef.current = null;
      } else if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (peerRef.current) {
        peerRef.current.destroy();
        peerRef.current = null;
      }
    };
  }, [connectToHost]);

  const handleMicToggle = async () => {
    resetInactivityTimer();
    setMicError(null);

    if (!micJoined) {
      try {
        if (micHandleRef.current) {
          micHandleRef.current.cleanup();
        }
        const handle = await createBoostedMic(micGain);
        micHandleRef.current = handle;
        micStreamRef.current = handle.stream;
        setMicJoined(true);
        setMicMuted(false);

        const peer = peerRef.current;
        if (peer && !peer.destroyed) {
          if (outgoingVoiceCallRef.current) {
            outgoingVoiceCallRef.current.close();
          }
          outgoingVoiceCallRef.current = peer.call(getHostPeerId(roomId), handle.stream, {
            metadata: { type: 'voice' } satisfies StreamCallMetadata,
          });
        }
      } catch (err) {
        setMicError(err instanceof Error ? err.message : 'Mic permission denied');
      }
      return;
    }

    if (!micHandleRef.current) return;
    const nextMuted = !micMuted;
    micHandleRef.current.setMuted(nextMuted);
    setMicMuted(nextMuted);
  };

  const spawnRipple = useCallback((x: number, y: number) => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev, { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 460);
  }, []);

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    resetInactivityTimer();
    pointerStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
  };

  const handleStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    resetInactivityTimer();
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dist = Math.hypot(dx, dy);

    // Treat vertical drag as scroll on the remote Chrome tab
    if (dist > 24 && Math.abs(dy) > Math.abs(dx)) {
      const coords = mapClientPointToVideoNorm(videoRef.current, e.clientX, e.clientY);
      sendCommand({
        action: 'scroll',
        payload: {
          deltaY: Math.round(-dy * 2),
          ...(coords ? coords : {}),
        },
      });
      return;
    }

    if (dist > 12) return;

    const coords = mapClientPointToVideoNorm(videoRef.current, e.clientX, e.clientY);
    if (!coords) return;

    spawnRipple(e.clientX, e.clientY);
    sendCommand({ action: 'click', payload: coords });
  };

  const handleSendText = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = textInput;
    if (!trimmed) return;
    sendCommand({ action: 'type', payload: { text: trimmed } });
    setTextInput('');
  };

  const sendKey = (key: string, code: string, keyCode: number) => {
    if (code === 'Space') {
      setIsPlayingIndicator((prev) => !prev);
    }
    sendCommand({ action: 'key', payload: { key, code, keyCode } });
  };

  return (
    <div
      ref={stageContainerRef}
      className="relative h-[100dvh] w-[100vw] overflow-hidden bg-black select-none"
      onPointerMove={resetInactivityTimer}
    >
      <audio ref={voiceAudioRef} autoPlay playsInline className="hidden" />

      {/* Full-Screen Video Stage */}
      <div
        className="relative h-full w-full touch-none"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingRight: 'env(safe-area-inset-right)',
          paddingBottom: 'env(safe-area-inset-bottom)',
          paddingLeft: 'env(safe-area-inset-left)',
        }}
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerUp}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="h-full w-full bg-black object-contain"
        />

        {/* Tap Ripple Feedback */}
        {ripples.map((ripple) => (
          <span
            key={ripple.id}
            style={{ left: ripple.x, top: ripple.y }}
            className="animate-tap-ripple pointer-events-none fixed z-20 h-10 w-10 rounded-full border-2 border-white/80 bg-white/20"
          />
        ))}

        {/* Waiting / Disconnected State */}
        {!hasScreenStream && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-[#141417]/90 text-sm font-semibold text-white">
              GW
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-white">
                {connStatus === 'connecting'
                  ? `Connecting to Room ${roomId}...`
                  : connStatus === 'connected'
                  ? 'Connected — waiting for host to share cinejoy.pk'
                  : `Disconnected from Room ${roomId}`}
              </p>
              <p className="text-xs text-zinc-400">
                Tap anywhere on the movie once stream starts to control it
              </p>
            </div>
            {connStatus === 'disconnected' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  connectToHost();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                className="pointer-events-auto mt-2 rounded-full bg-white px-4 py-2 text-xs font-medium text-zinc-950"
              >
                Reconnect
              </button>
            )}
          </div>
        )}
      </div>

      {/* Tap to Enable Audio & Fullscreen Overlay */}
      {needsAudioUnlock && hasScreenStream && (
        <button
          type="button"
          onClick={unlockAudio}
          className="fixed left-1/2 top-1/2 z-40 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-full border border-white/20 bg-black/80 px-5 py-3 text-sm font-medium text-white shadow-2xl backdrop-blur-md active:scale-95"
        >
          <VolumeX className="h-4 w-4 text-amber-300" />
          Tap for Audio & Fullscreen
        </button>
      )}

      {/* One-Tap Phone Fullscreen Prompt (when Chrome URL bar is still visible) */}
      {hasScreenStream && !isPhoneFullscreen && !needsAudioUnlock && !fullscreenPromptDismissed && !drawerOpen && (
        <div
          style={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-black/75 p-1 pl-3.5 text-xs font-medium text-white shadow-xl backdrop-blur-md"
        >
          <button
            type="button"
            onClick={() => void enterPhoneFullscreen()}
            className="flex items-center gap-2 py-1 pr-2 active:scale-95"
          >
            <Expand className="h-3.5 w-3.5 text-emerald-400" />
            <span>Hide Chrome Bar (Fullscreen)</span>
          </button>
          <button
            type="button"
            aria-label="Dismiss fullscreen prompt"
            onClick={() => setFullscreenPromptDismissed(true)}
            className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Locked Indicator Badge */}
      {hostStatus.controlsLocked && (
        <div
          style={{
            top: 'max(12px, env(safe-area-inset-top))',
            left: 'max(12px, env(safe-area-inset-left))',
          }}
          className="pointer-events-none fixed z-30 flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-black/65 px-3 py-1.5 text-[11px] font-medium text-amber-200 backdrop-blur-md"
        >
          <Lock className="h-3 w-3" />
          Controls Locked by Host
        </div>
      )}

      {/* Auto-Fading Floating Control Pill (Top-Right) */}
      <div
        style={{
          top: 'max(12px, env(safe-area-inset-top))',
          right: 'max(12px, env(safe-area-inset-right))',
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          resetInactivityTimer();
        }}
        className={`fixed z-40 transition-opacity duration-300 ${
          pillFaded && !drawerOpen ? 'opacity-25' : 'opacity-100'
        }`}
      >
        {pillCollapsed ? (
          <button
            type="button"
            aria-label="Expand controls"
            onClick={() => {
              setPillCollapsed(false);
              resetInactivityTimer();
            }}
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/65 backdrop-blur-md transition active:scale-90"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                connStatus === 'connected' ? 'bg-emerald-400' : 'bg-zinc-400'
              }`}
            />
          </button>
        ) : (
          <div className="flex items-center gap-1 rounded-full border border-white/15 bg-black/65 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={handleMicToggle}
              title={
                !micJoined ? 'Join Voice' : micMuted ? 'Unmute Mic' : 'Mute Mic'
              }
              className={`flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition ${
                !micJoined
                  ? 'text-zinc-200 hover:bg-white/10'
                  : micMuted
                  ? 'bg-amber-500/20 text-amber-200'
                  : 'bg-emerald-500/20 text-emerald-200'
              }`}
            >
              {micJoined && micMuted ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
              <span>{!micJoined ? 'Voice' : micMuted ? 'Muted' : 'Live'}</span>
            </button>

            <button
              type="button"
              onClick={() => void togglePhoneFullscreen()}
              aria-label={isPhoneFullscreen ? 'Exit phone fullscreen' : 'Enter phone fullscreen'}
              title={isPhoneFullscreen ? 'Exit Phone Fullscreen' : 'Phone Fullscreen'}
              className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                isPhoneFullscreen
                  ? 'bg-white/15 text-emerald-300'
                  : 'text-zinc-200 hover:bg-white/10'
              }`}
            >
              {isPhoneFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Expand className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setDrawerOpen((o) => !o);
                resetInactivityTimer();
              }}
              aria-label="Toggle quick media bar"
              className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                drawerOpen
                  ? 'bg-white text-zinc-950'
                  : 'text-zinc-200 hover:bg-white/10'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setPillCollapsed(true);
                setDrawerOpen(false);
              }}
              aria-label="Collapse control pill"
              className="flex h-9 w-8 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-white"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {micError && !pillCollapsed && (
          <div className="mt-1.5 rounded-lg border border-red-500/30 bg-black/85 px-2.5 py-1 text-[11px] text-red-300 backdrop-blur-md">
            {micError}
          </div>
        )}
      </div>

      {/* Slim Bottom Quick Media Drawer */}
      {drawerOpen && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            paddingBottom: 'max(12px, env(safe-area-inset-bottom))',
            paddingLeft: 'max(12px, env(safe-area-inset-left))',
            paddingRight: 'max(12px, env(safe-area-inset-right))',
          }}
          className="fixed inset-x-0 bottom-0 z-40 border-t border-white/15 bg-[#141417]/95 pt-3 backdrop-blur-md"
        >
          <div className="mx-auto max-w-xl space-y-3">
            {/* Thumb-friendly 44px Media Controls */}
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => sendKey(' ', 'Space', 32)}
                className="flex h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#09090B] text-xs font-medium text-white active:scale-95"
              >
                {isPlayingIndicator ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                <span>Play/Pause</span>
              </button>

              <button
                type="button"
                onClick={() => sendKey('ArrowLeft', 'ArrowLeft', 37)}
                className="flex h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#09090B] text-xs font-medium text-white active:scale-95"
              >
                <RotateCcw className="h-4 w-4" />
                <span>-10s</span>
              </button>

              <button
                type="button"
                onClick={() => sendKey('ArrowRight', 'ArrowRight', 39)}
                className="flex h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#09090B] text-xs font-medium text-white active:scale-95"
              >
                <RotateCw className="h-4 w-4" />
                <span>+10s</span>
              </button>

              <button
                type="button"
                onClick={() => sendKey('f', 'KeyF', 70)}
                className="flex h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#09090B] text-xs font-medium text-white active:scale-95"
              >
                <Maximize className="h-4 w-4" />
                <span>Fullscreen</span>
              </button>
            </div>

            {/* Text Input + Send + Enter */}
            <form onSubmit={handleSendText} className="flex items-center gap-2">
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Type search query or URL into tab..."
                className="h-[44px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#09090B] px-3.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-white/30"
              />
              <button
                type="submit"
                className="flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white px-4 text-xs font-semibold text-zinc-950 active:scale-95"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
              <button
                type="button"
                title="Send Enter key"
                onClick={() => sendKey('Enter', 'Enter', 13)}
                className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#09090B] text-zinc-200 active:scale-95"
              >
                <CornerDownLeft className="h-4 w-4" />
              </button>
            </form>

            {/* Voice Volume & Mic Intensity Sliders */}
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-2.5">
                <Volume2 className="h-4 w-4 shrink-0 text-zinc-400" />
                <span className="shrink-0 text-xs text-zinc-400">Host Vol</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={voiceVolume}
                  onChange={(e) => setVoiceVolume(Number(e.target.value))}
                  aria-label="Host voice volume"
                  className="h-1.5 w-full cursor-pointer accent-white"
                />
                <span className="w-10 text-right font-mono text-xs text-zinc-300">
                  {Math.round(voiceVolume * 100)}%
                </span>
              </div>

              <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-2.5">
                <Mic className="h-4 w-4 shrink-0 text-zinc-400" />
                <span className="shrink-0 text-xs text-zinc-400">Mic Boost</span>
                <input
                  type="range"
                  min={0.5}
                  max={4}
                  step={0.25}
                  value={micGain}
                  onChange={(e) => setMicGain(Number(e.target.value))}
                  aria-label="Mobile microphone intensity"
                  className="h-1.5 w-full cursor-pointer accent-white"
                />
                <span className="w-10 text-right font-mono text-xs text-zinc-300">
                  {Math.round(micGain * 100)}%
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
