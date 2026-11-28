import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// SVG country flags (flag-icons, MIT) served as /flags/<cc>.svg instead of emoji flags.
const FLAG_DIR = fileURLToPath(new URL('./node_modules/flag-icons/flags/4x3/', import.meta.url));
const FLAG_CODES = readdirSync(FLAG_DIR)
  .filter((f) => /^[a-z]{2}\.svg$/.test(f))
  .map((f) => f.slice(0, 2));

/**
 * Development: mount the account / admin API (server/app.js) inside the Vite dev server, so
 * `npm run dev` runs the whole app in one process. Data lives in ./data (git-ignored).
 */
function apiPlugin() {
  return {
    name: 'whereibeen-api',
    apply: 'serve',
    async configureServer(server) {
      const { createApp } = await import('./server/app.js');
      const env = { ...process.env, ...loadEnv(server.config.mode, process.cwd(), '') };
      const api = createApp({ dataDir: fileURLToPath(new URL('./data/', import.meta.url)), dbPath: fileURLToPath(new URL('./data/dev.db', import.meta.url)), env });
      server.middlewares.use((req, res, next) => {
        api.handle(req, res).then((handled) => !handled && next(), next);
      });
      server.httpServer?.once('close', () => api.close());
    },
  };
}

function flagsPlugin() {
  return {
    name: 'whereibeen-flags',
    configureServer(server) {
      server.middlewares.use('/flags/', (req, res, next) => {
        const code = /^\/([a-z]{2})\.svg$/.exec(req.url.split('?')[0])?.[1];
        if (!code || !FLAG_CODES.includes(code)) return next();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end(readFileSync(`${FLAG_DIR}${code}.svg`));
      });
    },
    generateBundle() {
      for (const code of FLAG_CODES) {
        this.emitFile({ type: 'asset', fileName: `flags/${code}.svg`, source: readFileSync(`${FLAG_DIR}${code}.svg`) });
      }
    },
  };
}

function git(args) {
  try {
    return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

/**
 * Version shown in the app. CI/Docker pass these as env vars (the .git folder is not
 * part of the Docker build context); local builds read them straight from git.
 */
function buildInfo() {
  return {
    version: process.env.APP_VERSION || pkg.version,
    build: String(process.env.BUILD_NUMBER || git('rev-list --count HEAD') || '0'),
    sha: (process.env.GIT_SHA || git('rev-parse HEAD') || 'dev').slice(0, 7),
    date: process.env.BUILD_DATE || new Date().toISOString(),
  };
}

const info = buildInfo();

export default defineConfig({
  define: {
    __BUILD_INFO__: JSON.stringify(info),
    __FLAG_CODES__: JSON.stringify(FLAG_CODES),
  },
  plugins: [
    apiPlugin(),
    flagsPlugin(),
    {
      name: 'whereibeen-version-json',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(info, null, 2)}\n` });
      },
    },
    VitePWA({
      // A new deployment activates immediately (skipWaiting + clientsClaim) and the page
      // reloads onto it, so users never keep running a stale build. See src/pwa.js.
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.ico', 'favicon.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        id: '/',
        name: 'WhereIBeen — your travel globe',
        short_name: 'WhereIBeen',
        description:
          'Every flight and every city you have been to on a living 3D globe. Auto-detects flights from Gmail and places from Google Maps Timeline.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone'],
        orientation: 'any',
        theme_color: '#05060d',
        background_color: '#05060d',
        categories: ['travel', 'lifestyle', 'navigation'],
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Add a flight', short_name: 'Add flight', url: '/?action=add-flight#/globe' },
          { name: 'Add a place', short_name: 'Add place', url: '/?action=add-place#/globe' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}', 'data/{countries,airports}.json'],
        globIgnores: ['**/config.json', '**/version.json', 'flags/**', '**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-wght-*.woff2'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/config\.json$/, /^\/version\.json$/, /^\/healthz$/, /^\/data\//, /^\/flags\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/flags/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'wib-flags', expiration: { maxEntries: 300 } },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/data/cities.json',
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'wib-geo-data', expiration: { maxEntries: 4 } },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/api/config',
            handler: 'NetworkFirst',
            options: { cacheName: 'wib-runtime-config', networkTimeoutSeconds: 4 },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith('.woff2'),
            handler: 'CacheFirst',
            options: { cacheName: 'wib-fonts', expiration: { maxEntries: 30 } },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2600,
  },
  server: {
    port: 5173,
    host: true,
  },
  preview: {
    port: 4173,
    host: true,
  },
  test: {
    // Most suites are pure logic; files that need a DOM opt in with `@vitest-environment jsdom`.
    environment: 'node',
    include: ['tests/**/*.test.js'],
    // Keep runs stable on small machines / CI runners (worker start-up and fs scans can be slow;
    // thread workers tolerate jsdom's slow first load better than forked processes).
    pool: 'threads',
    maxWorkers: '50%',
    testTimeout: 30000,
  },
});
