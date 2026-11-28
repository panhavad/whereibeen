import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { escapeHtml, html } from '../src/core/util.js';
import { CSP, SECURITY_HEADERS, cacheControl } from '../server/static.js';

const ROOT = join(import.meta.dirname, '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
// docker-compose.yml and .git are not part of the Docker build context (.dockerignore).
const hasCompose = existsSync(join(ROOT, 'docker-compose.yml'));
const hasGit = existsSync(join(ROOT, '.git'));

describe('security: HTTP headers and caching (server/static.js)', () => {
  it('sends a strict Content-Security-Policy', () => {
    expect(CSP).toContain("default-src 'self'");
    expect(CSP).toContain("frame-ancestors 'none'");
    expect(CSP).toContain("object-src 'none'");
    expect(CSP).toContain("base-uri 'self'");
    expect(CSP).toContain("form-action 'self'");
    expect(CSP).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(CSP).not.toMatch(/(default|script)-src[^;]*\s\*(\s|;|$)/);
  });

  it('sets the standard hardening headers', () => {
    expect(SECURITY_HEADERS).toMatchObject({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    expect(SECURITY_HEADERS['Referrer-Policy']).toBeTruthy();
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('camera=()');
  });

  it('never caches the HTML entry point, service worker or version metadata', () => {
    for (const path of ['/', '/index.html', '/sw.js', '/registerSW.js', '/version.json', '/manifest.webmanifest']) {
      expect(cacheControl(path), path).toBe('no-cache, no-store, must-revalidate');
    }
    expect(cacheControl('/assets/index-abc123.js')).toContain('immutable');
    expect(cacheControl('/data/airports.json')).toBe('no-cache');
    expect(cacheControl('/flags/jp.svg')).toBe('no-cache');
  });
});

describe('security: container', () => {
  const dockerfile = read('Dockerfile');

  it('runs as an unprivileged user on port 80 and gates the image on tests + audit', () => {
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    expect(runtime.split('\n').filter((l) => l.startsWith('USER ')).at(-1)).toBe('USER node');
    expect(dockerfile).toMatch(/^EXPOSE 80$/m);
    expect(dockerfile).toMatch(/PORT=80/);
    expect(dockerfile).toMatch(/RUN npm test && npm run audit && npm run build/);
    // One base image for build and runtime: nothing else is pulled.
    expect([...new Set(dockerfile.match(/^FROM (\S+)/gm))]).toEqual(['FROM node:24-alpine']);
  });

  it('contains no auto-updater', () => {
    expect(dockerfile).not.toMatch(/updater|auto-update|watchtower/i);
    expect(existsSync(join(ROOT, 'deploy/updater'))).toBe(false);
  });

  it.skipIf(!hasCompose)('compose builds locally, publishes no host ports and joins the external tunnel_net', () => {
    const compose = read('docker-compose.yml');
    expect(compose).not.toMatch(/^\s*ports:/m);
    expect(compose).not.toMatch(/docker\.sock|updater|watchtower|auto-update/i);
    expect(compose).toMatch(/pull_policy: build/);
    expect(compose).toMatch(/cap_drop: \[ALL\]/);
    expect(compose).toMatch(/no-new-privileges:true/);
    expect(compose).toMatch(/PORT: 80/);
    expect(compose).toMatch(/networks:\s*\n\s+tunnel_net:\s*\n\s+external: true/);
    const services = compose.slice(compose.indexOf('services:'), compose.indexOf('\nvolumes:'));
    const imageLines = services.match(/^\s+image: .+$/gm) || [];
    expect(imageLines.every((l) => l.trim() === 'image: whereibeen:local')).toBe(true);
  });
});

describe('security: secrets and output encoding', () => {
  it.skipIf(!hasGit)('does not track .env files, databases or private keys', () => {
    const tracked = execSync('git ls-files', { cwd: ROOT }).toString().split('\n');
    expect(tracked.filter((f) => /(^|\/)\.env($|\.(?!example$))/.test(f))).toEqual([]);
    expect(tracked.filter((f) => /\.(pem|key|p12|pfx|db|sqlite)$/.test(f) || f.startsWith('data/'))).toEqual([]);
  });

  it('has no hard-coded credentials in source or deploy files', () => {
    const scan = (dir) =>
      readdirSync(join(ROOT, dir)).flatMap((n) => {
        const rel = `${dir}/${n}`;
        return statSync(join(ROOT, rel)).isDirectory() ? scan(rel) : [rel];
      });
    const files = [...scan('src'), ...scan('server'), 'Dockerfile', 'vite.config.js', '.env.example', ...(hasCompose ? ['docker-compose.yml'] : [])];
    const secret = /(gh[pousr]_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|GOCSPX-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})/;
    expect(files.filter((f) => secret.test(read(f)))).toEqual([]);
    expect(read('.env.example')).toMatch(/^GOOGLE_CLIENT_SECRET=$/m);
    expect(read('.env.example')).toMatch(/^APP_SECRET=$/m);
  });

  it('escapes untrusted values in HTML templates', () => {
    const evil = '<img src=x onerror="alert(1)">';
    expect(escapeHtml(evil)).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(String(html`<p title="${evil}">${evil}</p>`)).not.toContain('<img');
  });
});
