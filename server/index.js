#!/usr/bin/env node
// Production server: serves the built app (dist/) and the account / admin API on one port.
//   PORT (default 80) · DATA_DIR (default ./data) · APP_SECRET · TRUST_PROXY · PUBLIC_URL
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET (defaults until an admin saves them in Settings)
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createApp } from './app.js';
import { applySecurityHeaders, createStaticHandler } from './static.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 80);
const dataDir = resolve(process.env.DATA_DIR || join(here, '..', 'data'));
const distDir = resolve(process.env.DIST_DIR || join(here, '..', 'dist'));

const app = createApp({ dataDir });
const serveStatic = createStaticHandler(distDir);

const server = createServer(async (req, res) => {
  applySecurityHeaders(res);
  try {
    if (await app.handle(req, res)) return;
    serveStatic(req, res);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  }
});
server.headersTimeout = 20000;
server.requestTimeout = 30000;

server.listen(port, () => console.log(`whereibeen: listening on port ${port} (data in ${dataDir})`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => {
      app.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
