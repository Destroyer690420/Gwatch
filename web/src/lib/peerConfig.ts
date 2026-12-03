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
