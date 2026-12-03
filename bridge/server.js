import cors from 'cors';
import express from 'express';
import {
  BridgeError,
  executeTabControl,
  fetchChromeTargets,
  filterControllableTabs,
  sessionManager,
  subscribeTabHotkey,
} from './cdpClient.js';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 3001);

const app = express();

// Set Local Network Access (Private Network Access) and CORS headers before cors() handles OPTIONS preflights
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(
  cors({
    origin: '*',
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(express.json({ limit: '256kb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'gwatch-bridge', port: PORT });
});

app.get('/tabs', async (_req, res) => {
  try {
    const targets = await fetchChromeTargets();
    const tabs = filterControllableTabs(targets);
    res.json(tabs);
  } catch (err) {
    handleRouteError(res, err);
  }
});

app.post('/control', async (req, res) => {
  try {
    const { tabId, action, payload } = req.body || {};
    const result = await executeTabControl({ tabId, action, payload });
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

app.get('/hotkey-events', async (req, res) => {
  const tabId = typeof req.query.tabId === 'string' ? req.query.tabId : '';
  if (!tabId) {
    res.status(400).json({ ok: false, error: 'Missing tabId query param.', code: 'INVALID_TAB_ID' });
    return;
  }

  let unsubscribe = null;
  let keepAlive = null;

  try {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    unsubscribe = await subscribeTabHotkey(tabId, (payload) => {
      res.write(`data: ${JSON.stringify({ type: payload || 'toggle-mic' })}\n\n`);
    });

    res.write(': connected\n\n');
    keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20000);

    req.on('close', () => {
      if (keepAlive) clearInterval(keepAlive);
      if (unsubscribe) unsubscribe();
    });
  } catch (err) {
    if (keepAlive) clearInterval(keepAlive);
    if (unsubscribe) unsubscribe();
    if (!res.headersSent) {
      handleRouteError(res, err);
    } else {
      res.end();
    }
  }
});

app.use((err, _req, res, _next) => {
  handleRouteError(res, err);
});

function handleRouteError(res, err) {
  if (err instanceof BridgeError) {
    res.status(err.statusCode).json({
      ok: false,
      error: err.message,
      code: err.code,
    });
    return;
  }

  const statusCode = typeof err?.status === 'number' ? err.status : 500;
  res.status(statusCode).json({
    ok: false,
    error: err?.message || 'Unexpected bridge error.',
    code: 'INTERNAL_ERROR',
  });
}

process.on('uncaughtException', (err) => {
  console.error('[gwatch-bridge] Uncaught exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[gwatch-bridge] Unhandled rejection:', reason);
});

const server = app.listen(PORT, HOST, () => {
  console.log(`[gwatch-bridge] CDP Bridge listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  sessionManager.disposeAll();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
