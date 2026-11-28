import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { escapeHtml, html } from '../src/core/util.js';

const ROOT = join(import.meta.dirname, '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
// docker-compose.yml and .git are not part of the Docker build context (.dockerignore).
const hasCompose = existsSync(join(ROOT, 'docker-compose.yml'));
const hasGit = existsSync(join(ROOT, '.git'));

describe('security: HTTP headers (nginx)', () => {
  const headers = read('deploy/security-headers.conf');
  const nginx = read('deploy/nginx.conf');

  it('sends a strict Content-Security-Policy', () => {
    const csp = /Content-Security-Policy "([^"]+)"/.exec(headers)?.[1] || '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(csp).not.toMatch(/(default|script)-src[^;]*\s\*(\s|;|$)/);
  });

  it('sets the standard hardening headers', () => {
    for (const h of ['X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"', 'Referrer-Policy', 'Permissions-Policy', 'Cross-Origin-Opener-Policy']) {
      expect(headers).toContain(h);
    }
    expect(nginx).toContain('server_tokens off');
  });

  it('includes the security headers in every location block', () => {
    const locations = nginx.split(/\n\s*location\s/).slice(1);
    expect(locations.length).toBeGreaterThan(3);
    for (const block of locations.filter((b) => !b.startsWith('= /healthz'))) {
      expect(block).toContain('include /etc/nginx/snippets/security-headers.conf');
    }
  });

  it('never caches the HTML entry point, service worker or version metadata', () => {
    expect(nginx).toMatch(/location \/ \{[^}]*Cache-Control "no-cache, no-store, must-revalidate"/);
    expect(nginx).toMatch(/sw\\\.js[^}]*no-store/);
    expect(nginx).toMatch(/location = \/version\.json \{[^}]*no-store/);
    expect(nginx).toMatch(/location = \/config\.json \{[^}]*no-store/);
  });

  it('listens on port 80 inside the container', () => {
    expect(nginx).toMatch(/^\s*listen 80;/m);
    expect(read('Dockerfile')).toMatch(/^EXPOSE 80$/m);
  });
});

describe('security: container', () => {
  const dockerfile = read('Dockerfile');

  it('runs nginx as an unprivileged user and gates the image on tests + audit', () => {
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    expect(runtime.trim().split('\n').filter((l) => l.startsWith('USER ')).at(-1)).toBe('USER 101');
    expect(dockerfile).toMatch(/RUN npm test && npm run audit && npm run build/);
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
    expect(compose).toMatch(/networks:\s*\n\s+tunnel_net:\s*\n\s+external: true/);
    // Every service is built from this checkout rather than pulled from a registry.
    const services = compose.slice(compose.indexOf('services:'), compose.indexOf('\nnetworks:'));
    const imageLines = services.match(/^\s+image: .+$/gm) || [];
    expect(imageLines.every((l) => l.trim() === 'image: whereibeen:local')).toBe(true);
  });
});

describe('security: secrets and output encoding', () => {
  it.skipIf(!hasGit)('does not track .env files or private keys', () => {
    const tracked = execSync('git ls-files', { cwd: ROOT }).toString().split('\n');
    expect(tracked.filter((f) => /(^|\/)\.env($|\.(?!example$))/.test(f))).toEqual([]);
    expect(tracked.filter((f) => /\.(pem|key|p12|pfx)$/.test(f))).toEqual([]);
  });

  it('has no hard-coded credentials in source or deploy files', () => {
    const scan = (dir) =>
      readdirSync(join(ROOT, dir)).flatMap((n) => {
        const rel = `${dir}/${n}`;
        return statSync(join(ROOT, rel)).isDirectory() ? scan(rel) : [rel];
      });
    const files = [...scan('src'), ...scan('deploy'), 'Dockerfile', 'vite.config.js', '.env.example', ...(hasCompose ? ['docker-compose.yml'] : [])];
    const secret = /(gh[pousr]_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|GOCSPX-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})/;
    expect(files.filter((f) => secret.test(read(f)))).toEqual([]);
    expect(read('.env.example')).toMatch(/^GOOGLE_CLIENT_ID=$/m);
  });

  it('escapes untrusted values in HTML templates', () => {
    const evil = '<img src=x onerror="alert(1)">';
    expect(escapeHtml(evil)).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(String(html`<p title="${evil}">${evil}</p>`)).not.toContain('<img');
  });
});
