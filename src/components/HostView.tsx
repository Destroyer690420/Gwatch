import type { DataConnection, MediaConnection } from 'peerjs';
import Peer from 'peerjs';
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent } from 'react';
import {
  Check,
  Copy,
  Link2,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  PhoneOff,
  RefreshCw,
  Terminal,
  Unlock,
  Users,
  Volume2,
} from 'lucide-react';
import { createBoostedMic, type BoostedMicHandle } from '../lib/micBoost';
import {
  BRIDGE_URL,
  exitDocumentFullscreen,
  generateRoomId,
  getFullscreenElement,
  getHostPeerId,
  mapClientPointToVideoNorm,
  PEER_CONFIG,
  requestElementFullscreen,
  type ChromeTab,
  type ControlCommand,
  type HostStatusMessage,
  type StreamCallMetadata,
} from '../lib/peerConfig';

interface CommandLogEntry {
  id: number;
  label: string;
  status: 'ok' | 'blocked' | 'error';
  time: string;
}

export function HostView() {
  const [roomId, setRoomId] = useState<string>(() => generateRoomId());
  const [peerReady, setPeerReady] = useState(false);
  const [peerError, setPeerError] = useState<string | null>(null);

  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'loading' | 'connected' | 'error'>('idle');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [tabs, setTabs] = useState<ChromeTab[]>([]);
  const [selectedTabId, setSelectedTabId] = useState<string>('');

  const [screenActive, setScreenActive] = useState(false);
  const [screenHasAudio, setScreenHasAudio] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);

  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [guestVoiceConnected, setGuestVoiceConnected] = useState(false);
  const [micGain, setMicGain] = useState(1);
  const [guestVolume, setGuestVolume] = useState(1);
  const [noiseFilter, setNoiseFilter] = useState(true);
  const [gateThresholdDb, setGateThresholdDb] = useState(-52);
  const [gateOpen, setGateOpen] = useState(false);
  const [hotkeyBridgeReady, setHotkeyBridgeReady] = useState(false);

  const [guestConnected, setGuestConnected] = useState(false);
  const [controlsLocked, setControlsLocked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [commandLog, setCommandLog] = useState<CommandLogEntry[]>([]);
  const [isTheaterFullscreen, setIsTheaterFullscreen] = useState(false);
  const [theaterHudFaded, setTheaterHudFaded] = useState(false);

  const peerRef = useRef<Peer | null>(null);
  const dataConnRef = useRef<DataConnection | null>(null);
  const guestPeerIdRef = useRef<string | null>(null);

  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenCallRef = useRef<MediaConnection | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const theaterContainerRef = useRef<HTMLDivElement | null>(null);
  const theaterHudTimerRef = useRef<number | null>(null);

  const voiceStreamRef = useRef<MediaStream | null>(null);
  const micHandleRef = useRef<BoostedMicHandle | null>(null);
  const outgoingVoiceCallRef = useRef<MediaConnection | null>(null);
  const incomingVoiceCallRef = useRef<MediaConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const selectedTabIdRef = useRef(selectedTabId);
  const controlsLockedRef = useRef(controlsLocked);
  const voiceActiveRef = useRef(voiceActive);
  const voiceMutedRef = useRef(voiceMuted);

  useEffect(() => {
    selectedTabIdRef.current = selectedTabId;
  }, [selectedTabId]);

  useEffect(() => {
    controlsLockedRef.current = controlsLocked;
  }, [controlsLocked]);

  useEffect(() => {
    voiceActiveRef.current = voiceActive;
  }, [voiceActive]);

  useEffect(() => {
    voiceMutedRef.current = voiceMuted;
  }, [voiceMuted]);

  useEffect(() => {
    micHandleRef.current?.setGain(micGain);
  }, [micGain]);

  useEffect(() => {
    micHandleRef.current?.setNoiseFilter(noiseFilter);
  }, [noiseFilter]);

  useEffect(() => {
    micHandleRef.current?.setGateThresholdDb(gateThresholdDb);
  }, [gateThresholdDb]);

  useEffect(() => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.volume = guestVolume;
    }
  }, [guestVolume]);

  const appendLog = useCallback((label: string, status: CommandLogEntry['status']) => {
    const time = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setCommandLog((prev) => [{ id: Date.now() + Math.random(), label, status, time }, ...prev].slice(0, 6));
  }, []);

  const sendStatusToGuest = useCallback(() => {
    const conn = dataConnRef.current;
    if (!conn || !conn.open) return;
    const msg: HostStatusMessage = {
      type: 'host-status',
      controlsLocked: controlsLockedRef.current,
      screenActive: Boolean(screenStreamRef.current),
      tabSelected: Boolean(selectedTabIdRef.current),
    };
    try {
      conn.send(msg);
    } catch {
      // Ignore send errors on closing channel
    }
  }, []);

  useEffect(() => {
    sendStatusToGuest();
  }, [controlsLocked, screenActive, selectedTabId, sendStatusToGuest]);

  const callGuestWithScreen = useCallback((guestId: string, stream: MediaStream) => {
    const peer = peerRef.current;
    if (!peer || peer.destroyed) return;
    if (screenCallRef.current) {
      screenCallRef.current.close();
      screenCallRef.current = null;
    }
    const call = peer.call(guestId, stream, {
      metadata: { type: 'screen' } satisfies StreamCallMetadata,
    });
    screenCallRef.current = call;
    call.on('close', () => {
      if (screenCallRef.current === call) {
        screenCallRef.current = null;
      }
    });
    call.on('error', () => {
      if (screenCallRef.current === call) {
        screenCallRef.current = null;
      }
    });
  }, []);

  const callGuestWithVoice = useCallback((guestId: string, stream: MediaStream) => {
    const peer = peerRef.current;
    if (!peer || peer.destroyed) return;
    if (outgoingVoiceCallRef.current) {
      outgoingVoiceCallRef.current.close();
      outgoingVoiceCallRef.current = null;
    }
    const call = peer.call(guestId, stream, {
      metadata: { type: 'voice' } satisfies StreamCallMetadata,
    });
    outgoingVoiceCallRef.current = call;
    call.on('close', () => {
      if (outgoingVoiceCallRef.current === call) {
        outgoingVoiceCallRef.current = null;
      }
    });
    call.on('error', () => {
      if (outgoingVoiceCallRef.current === call) {
        outgoingVoiceCallRef.current = null;
      }
    });
  }, []);

  const relayControlToBridge = useCallback(
    async (cmd: ControlCommand, bypassGuestLock = false) => {
      if (!bypassGuestLock && controlsLockedRef.current) {
        appendLog(`${cmd.action} (locked)`, 'blocked');
        return;
      }
      const tabId = selectedTabIdRef.current;
      if (!tabId) {
        appendLog(`${cmd.action} (no tab selected)`, 'error');
        return;
      }

      const summary =
        cmd.action === 'click'
          ? `click (${cmd.payload.xNorm.toFixed(2)}, ${cmd.payload.yNorm.toFixed(2)})`
          : cmd.action === 'key'
          ? `key ${cmd.payload.code || cmd.payload.key}`
          : cmd.action === 'type'
          ? `type "${cmd.payload.text.slice(0, 24)}"`
          : `scroll ${Math.round(cmd.payload.deltaY)}`;

      try {
        const res = await fetch(`${BRIDGE_URL}/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tabId,
            action: cmd.action,
            payload: cmd.payload,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          appendLog(`${summary} — ${data.error || res.statusText}`, 'error');
          return;
        }
        appendLog(summary, 'ok');
      } catch {
        appendLog(`${summary} — bridge offline`, 'error');
      }
    },
    [appendLog]
  );

  const resetTheaterHudTimer = useCallback(() => {
    setTheaterHudFaded(false);
    if (theaterHudTimerRef.current !== null) {
      window.clearTimeout(theaterHudTimerRef.current);
    }
    theaterHudTimerRef.current = window.setTimeout(() => {
      setTheaterHudFaded(true);
    }, 3000);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      const active = getFullscreenElement() === theaterContainerRef.current;
      setIsTheaterFullscreen(active);
      if (active) {
        resetTheaterHudTimer();
      } else if (theaterHudTimerRef.current !== null) {
        window.clearTimeout(theaterHudTimerRef.current);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      if (theaterHudTimerRef.current !== null) {
        window.clearTimeout(theaterHudTimerRef.current);
      }
    };
  }, [resetTheaterHudTimer]);

  // Forward keyboard shortcuts while PC Theater Fullscreen is active
  useEffect(() => {
    if (!isTheaterFullscreen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'd' || e.key === 'D') return; // Handled by global Mic hotkey
      if (!selectedTabIdRef.current) return;

      const specialKeys = [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Backspace', 'f', 'F', 'm', 'k'];
      if (specialKeys.includes(e.key)) {
        e.preventDefault();
        void relayControlToBridge(
          { action: 'key', payload: { key: e.key, code: e.code, keyCode: e.keyCode } },
          true
        );
      } else if (e.key.length === 1) {
        e.preventDefault();
        void relayControlToBridge({ action: 'type', payload: { text: e.key } }, true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTheaterFullscreen, relayControlToBridge]);

  // Initialize PeerJS Host with 4-digit Room ID
  useEffect(() => {
    let disposed = false;
    setPeerReady(false);
    setPeerError(null);

    const peer = new Peer(getHostPeerId(roomId), PEER_CONFIG);
    peerRef.current = peer;

    peer.on('open', () => {
      if (disposed) return;
      setPeerReady(true);
      setPeerError(null);
    });

    peer.on('connection', (conn) => {
      if (disposed) {
        conn.close();
        return;
      }

      if (dataConnRef.current && dataConnRef.current !== conn) {
        dataConnRef.current.close();
      }
      dataConnRef.current = conn;
      guestPeerIdRef.current = conn.peer;

      conn.on('open', () => {
        if (disposed) return;
        setGuestConnected(true);
        sendStatusToGuest();

        if (screenStreamRef.current) {
          callGuestWithScreen(conn.peer, screenStreamRef.current);
        }
        if (voiceStreamRef.current) {
          callGuestWithVoice(conn.peer, voiceStreamRef.current);
        }
      });

      conn.on('data', (raw) => {
        if (raw && typeof raw === 'object' && 'action' in raw) {
          void relayControlToBridge(raw as ControlCommand);
        }
      });

      conn.on('close', () => {
        if (dataConnRef.current === conn) {
          dataConnRef.current = null;
          guestPeerIdRef.current = null;
          setGuestConnected(false);
          setGuestVoiceConnected(false);
        }
      });

      conn.on('error', () => {
        if (dataConnRef.current === conn) {
          dataConnRef.current = null;
          guestPeerIdRef.current = null;
          setGuestConnected(false);
        }
      });
    });

    peer.on('call', (call) => {
      const metadata = call.metadata as StreamCallMetadata | undefined;
      if (metadata?.type !== 'voice') {
        call.close();
        return;
      }

      if (incomingVoiceCallRef.current && incomingVoiceCallRef.current !== call) {
        incomingVoiceCallRef.current.close();
      }
      incomingVoiceCallRef.current = call;
      call.answer();

      call.on('stream', (remoteStream) => {
        setGuestVoiceConnected(true);
        if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = remoteStream;
          void remoteAudioRef.current.play().catch(() => {
            // Host already interacted with page
          });
        }
      });

      call.on('close', () => {
        if (incomingVoiceCallRef.current === call) {
          incomingVoiceCallRef.current = null;
          setGuestVoiceConnected(false);
        }
      });

      call.on('error', () => {
        if (incomingVoiceCallRef.current === call) {
          incomingVoiceCallRef.current = null;
          setGuestVoiceConnected(false);
        }
      });
    });

    peer.on('error', (err) => {
      if (disposed) return;
      if (err.type === 'unavailable-id') {
        setRoomId(generateRoomId());
        return;
      }
      setPeerError(err.message || 'PeerJS connection error.');
    });

    return () => {
      disposed = true;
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
      guestPeerIdRef.current = null;
      setGuestConnected(false);
      setGuestVoiceConnected(false);
      peer.destroy();
      if (peerRef.current === peer) {
        peerRef.current = null;
      }
    };
  }, [roomId, callGuestWithScreen, callGuestWithVoice, relayControlToBridge, sendStatusToGuest]);

  // Clean up all captured media tracks on unmount
  useEffect(() => {
    return () => {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      if (micHandleRef.current) {
        micHandleRef.current.cleanup();
        micHandleRef.current = null;
        voiceStreamRef.current = null;
      } else if (voiceStreamRef.current) {
        voiceStreamRef.current.getTracks().forEach((t) => t.stop());
        voiceStreamRef.current = null;
      }
    };
  }, []);

  const fetchBridgeTabs = async () => {
    setBridgeStatus('loading');
    setBridgeError(null);
    try {
      const response = await fetch(`${BRIDGE_URL}/tabs`);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.error || `Bridge returned HTTP ${response.status}`);
      }
      const tabList = Array.isArray(data) ? (data as ChromeTab[]) : [];
      setTabs(tabList);
      setBridgeStatus('connected');

      setSelectedTabId((currentId) => {
        if (currentId && tabList.some((t) => t.id === currentId)) {
          return currentId;
        }
        const cinejoyTab = tabList.find(
          (t) =>
            t.url.toLowerCase().includes('cinejoy') ||
            t.title.toLowerCase().includes('cinejoy')
        );
        return cinejoyTab?.id || tabList[0]?.id || '';
      });
    } catch (err) {
      setBridgeStatus('error');
      setBridgeError(
        err instanceof Error
          ? err.message
          : 'Could not reach http://127.0.0.1:3001. Start the local bridge and Chrome with --remote-debugging-port=9222.'
      );
    }
  };

  const stopScreenShare = useCallback(() => {
    if (screenCallRef.current) {
      screenCallRef.current.close();
      screenCallRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
    setScreenActive(false);
    setScreenHasAudio(false);
  }, []);

  const startScreenShare = async () => {
    setScreenError(null);
    try {
      const displayOptions = {
        video: { frameRate: 30 },
        audio: true,
        windowAudio: 'window',
      } as DisplayMediaStreamOptions;
      const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);

      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      screenStreamRef.current = stream;
      setScreenActive(true);
      setScreenHasAudio(stream.getAudioTracks().length > 0);

      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
      }

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.onended = () => {
          stopScreenShare();
        };
      }

      if (guestPeerIdRef.current) {
        callGuestWithScreen(guestPeerIdRef.current, stream);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') {
        setScreenError('Screen share permission was cancelled.');
      } else {
        setScreenError(err instanceof Error ? err.message : 'Failed to start screen share.');
      }
    }
  };

  const stopVoiceChat = useCallback(() => {
    if (outgoingVoiceCallRef.current) {
      outgoingVoiceCallRef.current.close();
      outgoingVoiceCallRef.current = null;
    }
    if (micHandleRef.current) {
      micHandleRef.current.cleanup();
      micHandleRef.current = null;
    }
    voiceStreamRef.current = null;
    setVoiceActive(false);
    setVoiceMuted(false);
    setGateOpen(false);
  }, []);

  const startVoiceChat = useCallback(async () => {
    setVoiceError(null);
    try {
      if (micHandleRef.current) {
        micHandleRef.current.cleanup();
      }
      const handle = await createBoostedMic({
        initialGain: micGain,
        noiseFilter,
        gateThresholdDb,
        autoGainControl: !noiseFilter,
        onGateStateChange: setGateOpen,
      });
      micHandleRef.current = handle;
      voiceStreamRef.current = handle.stream;
      setVoiceActive(true);
      setVoiceMuted(false);

      if (guestPeerIdRef.current) {
        callGuestWithVoice(guestPeerIdRef.current, handle.stream);
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Microphone access failed.');
    }
  }, [micGain, noiseFilter, gateThresholdDb, callGuestWithVoice]);

  const toggleVoiceMute = useCallback(() => {
    if (!micHandleRef.current) return;
    const nextMuted = !voiceMutedRef.current;
    micHandleRef.current.setMuted(nextMuted);
    setVoiceMuted(nextMuted);
  }, []);

  const toggleOrStartMic = useCallback(async () => {
    if (!voiceActiveRef.current) {
      await startVoiceChat();
      return;
    }
    toggleVoiceMute();
  }, [startVoiceChat, toggleVoiceMute]);

  const toggleOrStartMicRef = useRef(toggleOrStartMic);
  useEffect(() => {
    toggleOrStartMicRef.current = toggleOrStartMic;
  }, [toggleOrStartMic]);

  // Global 'D' key shortcut on Host page & Theater Fullscreen to open/close mic
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== 'd' && e.key !== 'D') return;

      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }

      e.preventDefault();
      void toggleOrStartMicRef.current();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Listen for 'D' hotkey events forwarded from the target cinejoy.pk tab via bridge SSE
  useEffect(() => {
    if (bridgeStatus !== 'connected' || !selectedTabId) {
      setHotkeyBridgeReady(false);
      return;
    }

    let disposed = false;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;

    const connectSse = () => {
      if (disposed) return;
      try {
        es = new EventSource(
          `${BRIDGE_URL}/hotkey-events?tabId=${encodeURIComponent(selectedTabId)}`
        );
        es.onopen = () => {
          if (!disposed) setHotkeyBridgeReady(true);
        };
        es.onmessage = (event) => {
          if (!disposed) setHotkeyBridgeReady(true);
          try {
            const data = JSON.parse(event.data);
            if (data?.type === 'toggle-mic') {
              void toggleOrStartMicRef.current();
            }
          } catch {
            // Ignore malformed SSE payloads
          }
        };
        es.onerror = () => {
          if (disposed) return;
          setHotkeyBridgeReady(false);
          es?.close();
          es = null;
          if (retryTimer !== null) window.clearTimeout(retryTimer);
          retryTimer = window.setTimeout(connectSse, 4000);
        };
      } catch {
        if (!disposed) setHotkeyBridgeReady(false);
      }
    };

    connectSse();

    return () => {
      disposed = true;
      setHotkeyBridgeReady(false);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      es?.close();
    };
  }, [bridgeStatus, selectedTabId]);

  const inviteUrl = `${window.location.origin}/?room=${roomId}`;

  const copyInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const selectedTab = tabs.find((t) => t.id === selectedTabId);

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Header */}
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-[#141417] text-sm font-semibold tracking-tight text-white">
              GW
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">Gwatch Host</h1>
              <p className="text-xs text-zinc-400">
                Stream your Chrome tab & voice to mobile with isolated CDP control
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <StatusBadge
              active={bridgeStatus === 'connected'}
              label={bridgeStatus === 'connected' ? 'Bridge Online' : 'Bridge Offline'}
            />
            <StatusBadge
              active={peerReady}
              label={peerReady ? `Room ${roomId}` : 'Signaling...'}
            />
            <StatusBadge
              active={guestConnected}
              label={guestConnected ? 'Guest Connected' : 'Waiting for Guest'}
            />
          </div>
        </header>

        {peerError && (
          <div className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            WebRTC signaling error: {peerError}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left Column: Bridge + Stream & Voice */}
          <div className="space-y-6 lg:col-span-7">
            {/* Step 1: Local CDP Bridge */}
            <section className="rounded-2xl border border-white/10 bg-[#141417] p-5">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">1. Local Chrome Bridge</h2>
                  <p className="text-xs text-zinc-400">
                    Connect to <code className="text-zinc-300">127.0.0.1:3001</code> to target only{' '}
                    <code className="text-zinc-300">cinejoy.pk</code>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={fetchBridgeTabs}
                    disabled={bridgeStatus === 'loading'}
                    className="inline-flex items-center gap-2 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-zinc-950 transition hover:bg-zinc-200 disabled:opacity-50"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {bridgeStatus === 'connected' ? 'Reconnect Bridge' : 'Connect Local Bridge'}
                  </button>
                  {bridgeStatus === 'connected' && (
                    <button
                      type="button"
                      onClick={fetchBridgeTabs}
                      title="Refresh Tabs"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Refresh Tabs
                    </button>
                  )}
                </div>
              </div>

              {bridgeError && (
                <div className="mb-4 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {bridgeError}
                </div>
              )}

              <div className="space-y-2">
                <label htmlFor="tab-select" className="block text-xs font-medium text-zinc-400">
                  Target Chrome Tab ({tabs.length} available)
                </label>
                <select
                  id="tab-select"
                  value={selectedTabId}
                  onChange={(e) => setSelectedTabId(e.target.value)}
                  disabled={tabs.length === 0}
                  className="w-full rounded-xl border border-white/10 bg-[#09090B] px-3 py-2.5 text-sm text-zinc-100 outline-none transition focus:border-white/30 disabled:opacity-50"
                >
                  {tabs.length === 0 ? (
                    <option value="">Click "Connect Local Bridge" to load open Chrome tabs</option>
                  ) : (
                    tabs.map((tab) => (
                      <option key={tab.id} value={tab.id}>
                        {tab.title} — {tab.url}
                      </option>
                    ))
                  )}
                </select>
                {selectedTab && (
                  <p className="truncate text-xs text-zinc-500">
                    Active target: <span className="text-zinc-300">{selectedTab.url}</span>
                  </p>
                )}
              </div>
            </section>

            {/* Step 2: Screen Share & Voice */}
            <section className="rounded-2xl border border-white/10 bg-[#141417] p-5">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-white">2. Tab Stream & Voice Chat</h2>
                <p className="text-xs text-zinc-400">
                  Share the <code className="text-zinc-300">cinejoy.pk</code> Chrome tab with tab audio enabled
                </p>
              </div>

              <div className="flex flex-wrap gap-3">
                {!screenActive ? (
                  <button
                    type="button"
                    onClick={startScreenShare}
                    className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-zinc-200"
                  >
                    <Monitor className="h-4 w-4" />
                    Start Screen Share
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopScreenShare}
                    className="inline-flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-sm font-medium text-red-200 transition hover:bg-red-500/25"
                  >
                    <MonitorOff className="h-4 w-4" />
                    Stop Sharing
                  </button>
                )}

                {!voiceActive ? (
                  <button
                    type="button"
                    onClick={startVoiceChat}
                    className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-100 transition hover:bg-zinc-800"
                  >
                    <Mic className="h-4 w-4" />
                    Enable Voice Mic (D)
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={toggleVoiceMute}
                      className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium transition ${
                        voiceMuted
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      }`}
                    >
                      {voiceMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                      {voiceMuted ? 'Mic Muted (D)' : 'Mic Live (D)'}
                    </button>
                    <button
                      type="button"
                      onClick={stopVoiceChat}
                      title="Disconnect Mic"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
                    >
                      <PhoneOff className="h-3.5 w-3.5" />
                      Leave Voice
                    </button>
                  </>
                )}
              </div>

              {(screenError || voiceError) && (
                <p className="mt-3 text-xs text-red-300">{screenError || voiceError}</p>
              )}

              {/* Voice Intensity & Guest Volume Sliders */}
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-[#09090B] px-3 py-2">
                  <Mic className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="shrink-0 text-xs text-zinc-400">Mic Intensity</span>
                  <input
                    type="range"
                    min={0.5}
                    max={4}
                    step={0.25}
                    value={micGain}
                    onChange={(e) => setMicGain(Number(e.target.value))}
                    aria-label="PC microphone intensity"
                    className="h-1.5 w-full cursor-pointer accent-white"
                  />
                  <span className="w-10 text-right font-mono text-xs text-zinc-200">
                    {Math.round(micGain * 100)}%
                  </span>
                </div>

                <div className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-[#09090B] px-3 py-2">
                  <Volume2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="shrink-0 text-xs text-zinc-400">Guest Vol</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={guestVolume}
                    onChange={(e) => setGuestVolume(Number(e.target.value))}
                    aria-label="Guest voice volume"
                    className="h-1.5 w-full cursor-pointer accent-white"
                  />
                  <span className="w-10 text-right font-mono text-xs text-zinc-200">
                    {Math.round(guestVolume * 100)}%
                  </span>
                </div>
              </div>

              {/* White-Noise Filter & Voice Gate */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#09090B] px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => setNoiseFilter((v) => !v)}
                  className="flex items-center gap-2 text-xs font-medium text-zinc-200"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      !noiseFilter
                        ? 'bg-zinc-600'
                        : voiceActive && gateOpen && !voiceMuted
                        ? 'bg-emerald-400'
                        : 'bg-sky-400'
                    }`}
                  />
                  <span>
                    White-Noise Filter: {noiseFilter ? 'ON' : 'OFF'}
                    {noiseFilter && voiceActive && !voiceMuted
                      ? gateOpen
                        ? ' (Speaking)'
                        : ' (Silencing noise)'
                      : ''}
                  </span>
                </button>

                {noiseFilter && (
                  <div className="flex flex-1 items-center gap-2 sm:max-w-[260px]">
                    <span className="shrink-0 text-[11px] text-zinc-400">Gate</span>
                    <input
                      type="range"
                      min={-65}
                      max={-25}
                      step={1}
                      value={gateThresholdDb}
                      onChange={(e) => setGateThresholdDb(Number(e.target.value))}
                      aria-label="Noise gate threshold in dB"
                      className="h-1.5 w-full cursor-pointer accent-white"
                    />
                    <span className="w-12 text-right font-mono text-[11px] text-zinc-300">
                      {gateThresholdDb}dB
                    </span>
                  </div>
                )}
              </div>

              {bridgeStatus === 'connected' && selectedTabId && (
                <div className="mt-2 flex items-center gap-2 px-1 text-[11px]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      hotkeyBridgeReady ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <span className={hotkeyBridgeReady ? 'text-zinc-400' : 'text-amber-300'}>
                    {hotkeyBridgeReady
                      ? 'Press D anywhere (including inside cinejoy.pk) to open/close mic'
                      : 'Restart local bridge (npm start) to enable D hotkey inside cinejoy.pk'}
                  </span>
                </div>
              )}

              <p className="mt-3 rounded-xl border border-white/10 bg-[#09090B] px-3 py-2 text-[11px] leading-relaxed text-zinc-400">
                <span className="font-medium text-zinc-200">Want zero top Chrome banner?</span> Chrome
                always pins &ldquo;Sharing &hellip; to this tab&rdquo; on tab captures. To eliminate it
                completely: drag <code className="text-zinc-300">cinejoy.pk</code> into its own Chrome
                window, press <code className="text-zinc-300">F11</code>, pick{' '}
                <span className="text-zinc-200">Window</span> instead of Chrome Tab in the share picker,
                and click <span className="text-zinc-200">Hide</span> on the floating bottom bar.
              </p>

              <div className="mt-4 overflow-hidden rounded-xl border border-white/10 bg-black">
                <div
                  ref={theaterContainerRef}
                  onMouseMove={() => {
                    if (isTheaterFullscreen) resetTheaterHudTimer();
                  }}
                  onClick={(e: ReactMouseEvent<HTMLDivElement>) => {
                    if (!isTheaterFullscreen || !selectedTabIdRef.current) return;
                    const coords = mapClientPointToVideoNorm(
                      previewVideoRef.current,
                      e.clientX,
                      e.clientY
                    );
                    if (coords) {
                      void relayControlToBridge({ action: 'click', payload: coords }, true);
                    }
                  }}
                  onWheel={(e: ReactWheelEvent<HTMLDivElement>) => {
                    if (!isTheaterFullscreen || !selectedTabIdRef.current) return;
                    const coords = mapClientPointToVideoNorm(
                      previewVideoRef.current,
                      e.clientX,
                      e.clientY
                    );
                    void relayControlToBridge(
                      {
                        action: 'scroll',
                        payload: { deltaY: Math.round(e.deltaY), ...(coords || {}) },
                      },
                      true
                    );
                  }}
                  className={
                    isTheaterFullscreen
                      ? 'relative h-screen w-screen bg-black'
                      : 'relative aspect-video w-full bg-black'
                  }
                >
                  <video
                    ref={previewVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="h-full w-full object-contain"
                  />
                  {!screenActive && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-zinc-500">
                      <Monitor className="h-7 w-7 opacity-50" />
                      <span className="text-xs">No tab stream active</span>
                    </div>
                  )}

                  {isTheaterFullscreen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`fixed right-4 top-4 z-50 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/70 p-1.5 backdrop-blur-md transition-opacity duration-300 ${
                        theaterHudFaded ? 'opacity-15 hover:opacity-100' : 'opacity-100'
                      }`}
                    >
                      {voiceActive && (
                        <>
                          <button
                            type="button"
                            onClick={toggleVoiceMute}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium ${
                              voiceMuted
                                ? 'bg-amber-500/20 text-amber-200'
                                : 'bg-emerald-500/20 text-emerald-200'
                            }`}
                          >
                            {voiceMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                            {voiceMuted ? 'Muted (D)' : 'Mic Live (D)'}
                          </button>
                          <div className="flex h-8 items-center gap-1.5 rounded-full bg-white/5 px-2.5 text-[11px] text-zinc-300">
                            <span>Mic</span>
                            <input
                              type="range"
                              min={0.5}
                              max={4}
                              step={0.25}
                              value={micGain}
                              onChange={(e) => setMicGain(Number(e.target.value))}
                              aria-label="PC microphone intensity"
                              className="h-1 w-16 cursor-pointer accent-white"
                            />
                            <span className="w-8 text-right font-mono">{Math.round(micGain * 100)}%</span>
                          </div>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setControlsLocked((v) => !v)}
                        title={controlsLocked ? 'Unlock Guest Controls' : 'Lock Guest Controls'}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-zinc-200 hover:bg-white/10"
                      >
                        {controlsLocked ? <Lock className="h-3.5 w-3.5 text-amber-300" /> : <Unlock className="h-3.5 w-3.5" />}
                        <span>{controlsLocked ? 'Guest Locked' : 'Guest Unlocked'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void exitDocumentFullscreen()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                      >
                        <Minimize2 className="h-3.5 w-3.5" />
                        Exit Fullscreen
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#09090B] px-3 py-2 text-xs text-zinc-400">
                  <div className="flex items-center gap-4">
                    <span>
                      Tab audio:{' '}
                      <span className={screenHasAudio ? 'text-emerald-400' : 'text-zinc-500'}>
                        {screenActive ? (screenHasAudio ? 'Captured' : 'Not shared') : 'Idle'}
                      </span>
                    </span>
                    <span>
                      Guest mic:{' '}
                      <span className={guestVoiceConnected ? 'text-emerald-400' : 'text-zinc-500'}>
                        {guestVoiceConnected ? 'Receiving' : 'Idle'}
                      </span>
                    </span>
                  </div>
                  {screenActive && (
                    <button
                      type="button"
                      onClick={() => void requestElementFullscreen(theaterContainerRef.current)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#141417] px-2.5 py-1 text-xs font-medium text-white transition hover:bg-zinc-800"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      Watch Fullscreen (No Banner)
                    </button>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Right Column: Room Invite & Control Relay */}
          <div className="space-y-6 lg:col-span-5">
            <section className="rounded-2xl border border-white/10 bg-[#141417] p-5">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">3. Mobile Invite & Relay</h2>
                  <p className="text-xs text-zinc-400">Open this link on your phone</p>
                </div>
                <button
                  type="button"
                  onClick={() => setRoomId(generateRoomId())}
                  disabled={guestConnected}
                  title={guestConnected ? 'Disconnect guest before rotating room ID' : 'New Room ID'}
                  className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  New Code
                </button>
              </div>

              <div className="mb-4 flex items-center justify-between rounded-xl border border-white/10 bg-[#09090B] px-4 py-3">
                <div>
                  <span className="block text-[11px] uppercase tracking-wider text-zinc-500">
                    Room ID
                  </span>
                  <span className="font-mono text-2xl font-semibold tracking-[0.2em] text-white">
                    {roomId}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <Users className="h-4 w-4" />
                  <span>{guestConnected ? '1 / 1 joined' : '0 / 1 joined'}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={copyInviteLink}
                className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-zinc-200"
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied Mobile Invite Link' : 'Copy Mobile Invite Link'}
              </button>

              <p className="truncate rounded-lg border border-white/5 bg-[#09090B] px-3 py-2 font-mono text-[11px] text-zinc-400">
                {inviteUrl}
              </p>

              {/* Lock / Unlock Mobile Controls */}
              <div className="mt-5 flex items-center justify-between rounded-xl border border-white/10 bg-[#09090B] px-4 py-3">
                <div className="flex items-center gap-2.5">
                  {controlsLocked ? (
                    <Lock className="h-4 w-4 text-amber-400" />
                  ) : (
                    <Unlock className="h-4 w-4 text-emerald-400" />
                  )}
                  <div>
                    <div className="text-xs font-medium text-white">Mobile Remote Control</div>
                    <div className="text-[11px] text-zinc-500">
                      {controlsLocked
                        ? 'Locked — ignoring mobile taps & keys'
                        : 'Unlocked — forwarding to selected tab'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={!controlsLocked}
                  onClick={() => setControlsLocked((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border border-white/10 transition-colors ${
                    controlsLocked ? 'bg-zinc-800' : 'bg-emerald-500'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      controlsLocked ? 'translate-x-0.5' : 'translate-x-5'
                    } mt-[1px]`}
                  />
                </button>
              </div>
            </section>

            {/* Remote Command Activity */}
            <section className="rounded-2xl border border-white/10 bg-[#141417] p-5">
              <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-zinc-300">
                <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                Remote Control Relay Log
              </div>
              {commandLog.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  Mobile taps, seek keys, and text inputs forwarded to CDP will appear here.
                </p>
              ) : (
                <ul className="space-y-1.5 font-mono text-[11px]">
                  {commandLog.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between rounded-lg border border-white/5 bg-[#09090B] px-2.5 py-1.5"
                    >
                      <span
                        className={
                          entry.status === 'ok'
                            ? 'text-zinc-200'
                            : entry.status === 'blocked'
                            ? 'text-amber-300'
                            : 'text-red-300'
                        }
                      >
                        {entry.label}
                      </span>
                      <span className="text-zinc-500">{entry.time}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ active, label }: { active: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#141417] px-3 py-1 text-zinc-300">
      <span
        className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-zinc-500'}`}
      />
      {label}
    </span>
  );
}
