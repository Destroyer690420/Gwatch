import type { PeerOptions } from 'peerjs';

export const BRIDGE_URL = 'http://127.0.0.1:3001';

export const PEER_CONFIG: PeerOptions = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  },
};

export function generateRoomId(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function getHostPeerId(roomId: string): string {
  return `gwatch-${roomId}`;
}

export interface ChromeTab {
  id: string;
  title: string;
  url: string;
}

export type StreamCallMetadata = {
  type: 'screen' | 'voice';
};

export type ControlAction = 'click' | 'key' | 'type' | 'scroll';

export interface ClickPayload {
  xNorm: number;
  yNorm: number;
}

export interface KeyPayload {
  key: string;
  code: string;
  keyCode: number;
}

export interface TypePayload {
  text: string;
}

export interface ScrollPayload {
  deltaY: number;
  xNorm?: number;
  yNorm?: number;
}

export type ControlCommand =
  | { action: 'click'; payload: ClickPayload }
  | { action: 'key'; payload: KeyPayload }
  | { action: 'type'; payload: TypePayload }
  | { action: 'scroll'; payload: ScrollPayload };

export interface HostStatusMessage {
  type: 'host-status';
  controlsLocked: boolean;
  screenActive: boolean;
  tabSelected: boolean;
}

/**
 * Maps a client (pointer) coordinate to normalized [0, 1] coordinates
 * inside the actual rendered rect of an `object-contain` video element.
 */
export function mapClientPointToVideoNorm(
  video: HTMLVideoElement | null,
  clientX: number,
  clientY: number
): ClickPayload | null {
  if (!video || !video.videoWidth || !video.videoHeight) return null;

  const rect = video.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const elementAspect = rect.width / rect.height;
  const videoAspect = video.videoWidth / video.videoHeight;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (videoAspect > elementAspect) {
    renderWidth = rect.width;
    renderHeight = rect.width / videoAspect;
    offsetY = (rect.height - renderHeight) / 2;
  } else {
    renderHeight = rect.height;
    renderWidth = rect.height * videoAspect;
    offsetX = (rect.width - renderWidth) / 2;
  }

  const relX = clientX - rect.left - offsetX;
  const relY = clientY - rect.top - offsetY;

  if (relX < 0 || relX > renderWidth || relY < 0 || relY > renderHeight) {
    return null;
  }

  return {
    xNorm: Math.min(1, Math.max(0, relX / renderWidth)),
    yNorm: Math.min(1, Math.max(0, relY / renderHeight)),
  };
}

export async function requestElementFullscreen(el: HTMLElement | null): Promise<boolean> {
  if (!el) return false;
  const anyEl = el as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (el.requestFullscreen) {
      await el.requestFullscreen({ navigationUI: 'hide' });
      return true;
    }
    if (anyEl.webkitRequestFullscreen) {
      await anyEl.webkitRequestFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function exitDocumentFullscreen(): Promise<void> {
  const anyDoc = document as Document & {
    webkitExitFullscreen?: () => Promise<void> | void;
  };
  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      await document.exitFullscreen();
    } else if (anyDoc.webkitExitFullscreen) {
      await anyDoc.webkitExitFullscreen();
    }
  } catch {
    // Ignore exit fullscreen errors
  }
}

export function getFullscreenElement(): Element | null {
  const anyDoc = document as Document & {
    webkitFullscreenElement?: Element | null;
  };
  return document.fullscreenElement || anyDoc.webkitFullscreenElement || null;
}

