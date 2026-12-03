import WebSocket from 'ws';

const CHROME_CDP_ORIGIN = process.env.CHROME_CDP_URL || 'http://127.0.0.1:9222';
const CDP_FETCH_TIMEOUT_MS = 3000;
const CDP_COMMAND_TIMEOUT_MS = 5000;

const KEY_DEFINITIONS = {
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  f: { key: 'f', code: 'KeyF', keyCode: 70, text: 'f' },
  F: { key: 'F', code: 'KeyF', keyCode: 70, text: 'F' },
  m: { key: 'm', code: 'KeyM', keyCode: 77, text: 'm' },
  k: { key: 'k', code: 'KeyK', keyCode: 75, text: 'k' },
};

export class BridgeError extends Error {
  constructor(message, statusCode = 500, code = 'BRIDGE_ERROR') {
    super(message);
    this.name = 'BridgeError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function fetchChromeTargets() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CDP_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(`${CHROME_CDP_ORIGIN}/json/list`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new BridgeError(
        `Chrome DevTools endpoint returned HTTP ${response.status}`,
        502,
        'CHROME_BAD_RESPONSE'
      );
    }
    const targets = await response.json();
    return Array.isArray(targets) ? targets : [];
  } catch (err) {
    if (err instanceof BridgeError) {
      throw err;
    }
    throw new BridgeError(
      `Cannot reach Chrome DevTools at ${CHROME_CDP_ORIGIN}. Make sure Chrome is launched with --remote-debugging-port=9222.`,
      503,
      'CHROME_UNREACHABLE'
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

export function filterControllableTabs(targets) {
  return targets
    .filter((target) => {
      if (!target || target.type !== 'page') return false;
      const url = String(target.url || '');
      const title = String(target.title || '');
      const lowerUrl = url.toLowerCase();
      const lowerTitle = title.toLowerCase();

      if (
        lowerUrl.startsWith('devtools://') ||
        lowerUrl.startsWith('chrome-devtools://') ||
        lowerUrl.startsWith('chrome://') ||
        lowerUrl.startsWith('chrome-extension://')
      ) {
        return false;
      }

      const isHostApp =
        (lowerTitle.includes('tabsync') || lowerTitle.includes('gwatch')) &&
        !lowerUrl.includes('room=');
      if (isHostApp) {
        return false;
      }

      return Boolean(target.id && target.webSocketDebuggerUrl);
    })
    .map((target) => ({
      id: target.id,
      title: target.title || 'Untitled Tab',
      url: target.url || '',
    }));
}

class TabCdpSession {
  constructor(tabId, wsUrl, onDispose) {
    this.tabId = tabId;
    this.wsUrl = wsUrl;
    this.onDispose = onDispose;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.bindingListeners = new Set();
    this.eventListeners = new Set();
    this.connectPromise = null;
  }

  async ensureConnected() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const connectTimer = setTimeout(() => {
        ws.terminate();
        reject(new BridgeError('Timed out connecting to tab CDP session.', 504, 'CDP_TIMEOUT'));
      }, CDP_FETCH_TIMEOUT_MS);

      ws.once('open', () => {
        clearTimeout(connectTimer);
        resolve();
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej, timer } = this.pending.get(msg.id);
            clearTimeout(timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new BridgeError(msg.error.message || 'CDP command failed', 502, 'CDP_ERROR'));
            } else {
              res(msg.result || {});
            }
          } else if (
            msg.method === 'Runtime.bindingCalled' &&
            msg.params?.name === '__gwatchHotkey'
          ) {
            for (const listener of this.bindingListeners) {
              try {
                listener(msg.params.payload);
              } catch {
                // Ignore listener callback errors
              }
            }
          } else if (msg.method) {
            for (const listener of this.eventListeners) {
              try {
                listener(msg);
              } catch {
                // Ignore event listener errors
              }
            }
          }
        } catch {
          // Ignore malformed CDP event frames
        }
      });

      ws.once('close', () => {
        clearTimeout(connectTimer);
        this.cleanup(new BridgeError('Tab CDP session closed.', 410, 'CDP_DISCONNECTED'));
      });

      ws.once('error', (err) => {
        clearTimeout(connectTimer);
        const message = err?.message || 'CDP WebSocket error.';
        this.cleanup(new BridgeError(message, 502, 'CDP_SOCKET_ERROR'));
        reject(new BridgeError(message, 502, 'CDP_SOCKET_ERROR'));
      });
    }).finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  async send(method, params = {}, sessionId = undefined) {
    await this.ensureConnected();

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new BridgeError('CDP connection is not open.', 410, 'CDP_DISCONNECTED');
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError(`CDP command ${method} timed out.`, 504, 'CDP_TIMEOUT'));
      }, CDP_COMMAND_TIMEOUT_MS);

      this.pending.set(id, { resolve, reject, timer });

      try {
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BridgeError(err?.message || 'Failed to send CDP command.', 502, 'CDP_SEND_ERROR'));
      }
    });
  }

  cleanup(reasonError) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(reasonError || new BridgeError('Session disposed.', 410, 'CDP_DISCONNECTED'));
    }
    this.pending.clear();
    this.bindingListeners.clear();
    this.eventListeners.clear();

    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.close();
        }
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }

    if (this.onDispose) {
      this.onDispose(this.tabId);
    }
  }
}

class CdpSessionManager {
  constructor() {
    this.sessions = new Map();
  }

  async getSession(tabId) {
    const existing = this.sessions.get(tabId);
    if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
      return existing;
    }

    const targets = await fetchChromeTargets();
    const target = targets.find((t) => t.id === tabId && t.type === 'page');

    if (!target || !target.webSocketDebuggerUrl) {
      this.dropSession(tabId);
      throw new BridgeError(
        `Tab ${tabId} was not found or has been closed.`,
        404,
        'TAB_NOT_FOUND'
      );
    }

    if (existing) {
      existing.cleanup();
    }

    const session = new TabCdpSession(tabId, target.webSocketDebuggerUrl, (id) => {
      if (this.sessions.get(id) === session) {
        this.sessions.delete(id);
      }
    });
    this.sessions.set(tabId, session);
    await session.ensureConnected();
    return session;
  }

  dropSession(tabId) {
    const existing = this.sessions.get(tabId);
    if (existing) {
      this.sessions.delete(tabId);
      existing.cleanup();
    }
  }

  disposeAll() {
    for (const session of this.sessions.values()) {
      session.cleanup();
    }
    this.sessions.clear();
  }
}

export const sessionManager = new CdpSessionManager();

async function getViewportSize(session) {
  const evalResult = await session.send('Runtime.evaluate', {
    expression: '({ width: window.innerWidth, height: window.innerHeight })',
    returnByValue: true,
  });

  const value = evalResult?.result?.value;
  if (!value || typeof value.width !== 'number' || typeof value.height !== 'number') {
    throw new BridgeError('Failed to read tab viewport dimensions.', 502, 'VIEWPORT_READ_FAILED');
  }

  return {
    width: Math.max(1, value.width),
    height: Math.max(1, value.height),
  };
}

function clamp01(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0.5;
  return Math.min(1, Math.max(0, num));
}

function resolveKeyDescriptor(payload = {}) {
  const rawKey = typeof payload.key === 'string' ? payload.key : '';
  const rawCode = typeof payload.code === 'string' ? payload.code : '';

  if (KEY_DEFINITIONS[rawKey]) {
    return KEY_DEFINITIONS[rawKey];
  }
  if (KEY_DEFINITIONS[rawCode]) {
    return KEY_DEFINITIONS[rawCode];
  }

  const key = rawKey || ' ';
  const code = rawCode || (key.length === 1 ? `Key${key.toUpperCase()}` : key);
  const keyCode =
    Number.isFinite(Number(payload.keyCode)) && Number(payload.keyCode) > 0
      ? Number(payload.keyCode)
      : key.length === 1
      ? key.toUpperCase().charCodeAt(0)
      : 0;

  return {
    key,
    code,
    keyCode,
    text: key.length === 1 ? key : undefined,
  };
}

export async function executeTabControl({ tabId, action, payload = {} }) {
  if (!tabId || typeof tabId !== 'string') {
    throw new BridgeError('Missing or invalid tabId.', 400, 'INVALID_TAB_ID');
  }
  if (!action || typeof action !== 'string') {
    throw new BridgeError('Missing or invalid action.', 400, 'INVALID_ACTION');
  }

  let session = await sessionManager.getSession(tabId);

  const runAction = async (activeSession) => {
    switch (action) {
      case 'click': {
        const xNorm = clamp01(payload.xNorm);
        const yNorm = clamp01(payload.yNorm);
        const viewport = await getViewportSize(activeSession);
        const x = Math.round(xNorm * viewport.width);
        const y = Math.round(yNorm * viewport.height);

        await activeSession.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
        });
        await activeSession.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x,
          y,
          button: 'left',
          clickCount: 1,
        });
        await activeSession.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          clickCount: 1,
        });

        return { ok: true, action: 'click', x, y, viewport };
      }

      case 'key': {
        const desc = resolveKeyDescriptor(payload);
        const baseEvent = {
          key: desc.key,
          code: desc.code,
          windowsVirtualKeyCode: desc.keyCode,
          nativeVirtualKeyCode: desc.keyCode,
        };

        await activeSession.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          ...baseEvent,
          ...(desc.text ? { text: desc.text, unmodifiedText: desc.text } : {}),
        });
        await activeSession.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          ...baseEvent,
        });

        return { ok: true, action: 'key', key: desc.key, code: desc.code };
      }

      case 'type': {
        const text = typeof payload.text === 'string' ? payload.text : '';
        if (!text) {
          throw new BridgeError('Payload text must be a non-empty string.', 400, 'INVALID_TEXT');
        }
        await activeSession.send('Input.insertText', { text });
        return { ok: true, action: 'type', length: text.length };
      }

      case 'scroll': {
        const deltaY = Number.isFinite(Number(payload.deltaY)) ? Number(payload.deltaY) : 0;
        const deltaX = Number.isFinite(Number(payload.deltaX)) ? Number(payload.deltaX) : 0;
        const viewport = await getViewportSize(activeSession);
        const x = Math.round(
          (payload.xNorm !== undefined ? clamp01(payload.xNorm) : 0.5) * viewport.width
        );
        const y = Math.round(
          (payload.yNorm !== undefined ? clamp01(payload.yNorm) : 0.5) * viewport.height
        );

        await activeSession.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX,
          deltaY,
        });

        return { ok: true, action: 'scroll', deltaX, deltaY };
      }

      default:
        throw new BridgeError(`Unsupported action: ${action}`, 400, 'UNSUPPORTED_ACTION');
    }
  };

  try {
    return await runAction(session);
  } catch (err) {
    if (err instanceof BridgeError && err.code === 'CDP_DISCONNECTED') {
      sessionManager.dropSession(tabId);
      session = await sessionManager.getSession(tabId);
      return await runAction(session);
    }
    throw err;
  }
}

const HOTKEY_INJECT_SCRIPT = `(() => {
  if (window.__gwatchHotkeyAttached) return;
  window.__gwatchHotkeyAttached = true;
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== 'd' && e.key !== 'D') return;
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
    if (typeof window.__gwatchHotkey === 'function') {
      window.__gwatchHotkey('toggle-mic');
    }
  }, true);
})();`;

export async function subscribeTabHotkey(tabId, onEvent) {
  if (!tabId || typeof tabId !== 'string') {
    throw new BridgeError('Missing or invalid tabId.', 400, 'INVALID_TAB_ID');
  }

  const session = await sessionManager.getSession(tabId);

  const attachToTargetContext = async (targetSessionId) => {
    await session.send('Runtime.enable', {}, targetSessionId).catch(() => {});
    await session.send('Runtime.addBinding', { name: '__gwatchHotkey' }, targetSessionId).catch(() => {});
    await session
      .send('Runtime.evaluate', { expression: HOTKEY_INJECT_SCRIPT }, targetSessionId)
      .catch(() => {});
    await session.send('Page.enable', {}, targetSessionId).catch(() => {});
    await session
      .send(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: HOTKEY_INJECT_SCRIPT },
        targetSessionId
      )
      .catch(() => {});
  };

  const onCdpEvent = (msg) => {
    if (msg.method === 'Runtime.executionContextCreated') {
      const ctx = msg.params?.context;
      if (ctx && ctx.id && ctx.auxData?.isDefault !== false) {
        void session
          .send(
            'Runtime.evaluate',
            { expression: HOTKEY_INJECT_SCRIPT, contextId: ctx.id },
            msg.sessionId
          )
          .catch(() => {});
      }
    } else if (msg.method === 'Target.attachedToTarget' && msg.params?.sessionId) {
      void attachToTargetContext(msg.params.sessionId);
    }
  };

  session.eventListeners.add(onCdpEvent);
  await attachToTargetContext(undefined);
  await session
    .send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })
    .catch(() => {});

  let lastTriggerAt = 0;
  const listener = (payload) => {
    const now = Date.now();
    if (now - lastTriggerAt < 80) return;
    lastTriggerAt = now;
    onEvent(payload);
  };
  session.bindingListeners.add(listener);

  return () => {
    session.bindingListeners.delete(listener);
    session.eventListeners.delete(onCdpEvent);
  };
}
