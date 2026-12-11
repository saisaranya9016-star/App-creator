import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { CheckRequest, LanguageId, WsClientMessage, WsServerMessage } from './shared/types.ts';
import {
  checkSyntax,
  getRuntimeVersions,
  startExecution,
  type ActiveExecution,
} from './server/sandbox.ts';

const PORT = 3000;
const VALID_LANGUAGES = new Set<LanguageId>([
  'c',
  'cpp',
  'python',
  'javascript',
  'typescript',
  'bash',
]);

async function createServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', async (_req, res) => {
    const versions = await getRuntimeVersions();
    res.json({ ok: true, versions });
  });

  app.post('/api/check', async (req, res) => {
    const body = req.body as Partial<CheckRequest> | undefined;
    if (
      !body ||
      typeof body.code !== 'string' ||
      typeof body.language !== 'string' ||
      !VALID_LANGUAGES.has(body.language as LanguageId)
    ) {
      res.status(400).json({ error: 'Invalid syntax check request' });
      return;
    }

    try {
      const result = await checkSyntax({
        language: body.language as LanguageId,
        code: body.code,
        standard: body.standard,
        optimization: body.optimization,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Syntax check failed',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 256 * 1024,
  });

  wss.on('connection', (ws: WebSocket) => {
    let activeRun: ActiveExecution | null = null;
    let runGeneration = 0;

    const send = (msg: WsServerMessage) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    };

    ws.on('message', async (raw) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
      } catch {
        send({ type: 'error', message: 'Malformed WebSocket payload' });
        return;
      }

      if (msg.type === 'run') {
        if (
          !msg.payload ||
          typeof msg.payload.code !== 'string' ||
          !VALID_LANGUAGES.has(msg.payload.language)
        ) {
          send({ type: 'error', message: 'Invalid run configuration' });
          return;
        }

        if (activeRun) {
          activeRun.stop();
          activeRun = null;
        }

        const myGen = ++runGeneration;
        activeRun = await startExecution(msg.payload, {
          onStatus: (phase, message) => {
            if (myGen === runGeneration) send({ type: 'status', phase, message });
          },
          onDiagnostics: (diagnostics, compileTimeMs, success) => {
            if (myGen === runGeneration) {
              send({ type: 'diagnostics', diagnostics, compileTimeMs, success });
            }
          },
          onOutput: (data) => {
            if (myGen === runGeneration) send({ type: 'output', data });
          },
          onExit: (stats) => {
            if (myGen === runGeneration) {
              activeRun = null;
              send({ type: 'exit', stats });
              send({ type: 'status', phase: 'idle' });
            }
          },
          onError: (message) => {
            if (myGen === runGeneration) {
              activeRun = null;
              send({ type: 'error', message });
              send({ type: 'status', phase: 'idle' });
            }
          },
        });
      } else if (msg.type === 'stdin') {
        if (activeRun && typeof msg.data === 'string') {
          activeRun.sendStdin(msg.data);
        }
      } else if (msg.type === 'resize') {
        if (
          activeRun &&
          typeof msg.cols === 'number' &&
          typeof msg.rows === 'number'
        ) {
          activeRun.resize(msg.cols, msg.rows);
        }
      } else if (msg.type === 'signal') {
        if (activeRun && (msg.signal === 'SIGINT' || msg.signal === 'SIGTERM' || msg.signal === 'SIGKILL')) {
          activeRun.sendSignal(msg.signal);
        }
      } else if (msg.type === 'stop') {
        if (activeRun) {
          activeRun.stop();
          activeRun = null;
          send({ type: 'status', phase: 'idle' });
        }
      }
    });

    ws.on('close', () => {
      runGeneration++;
      if (activeRun) {
        activeRun.stop();
        activeRun = null;
      }
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CBench server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
