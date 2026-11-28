import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flagHtml } from '../src/core/util.js';
import { iconSvg, icons } from '../src/ui/icons.js';

const ROOT = join(import.meta.dirname, '..');
// Pictographic emoji, dingbats, misc symbols, variation selector-16 and regional-indicator flags.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{FE0F}]/u;
// The email parser must still *read* separators such as "✈" in airline emails; it never renders them.
const ALLOWED = new Set(['src/sources/flightParser.js']);

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('no emoji in the UI', () => {
  it('source, styles and HTML contain no emoji characters', () => {
    const offenders = [...files(join(ROOT, 'src')), join(ROOT, 'index.html')]
      .filter((f) => /\.(js|css|html)$/.test(f))
      .map((f) => relative(ROOT, f).replaceAll('\\', '/'))
      .filter((f) => !ALLOWED.has(f))
      .flatMap((f) =>
        readFileSync(join(ROOT, f), 'utf8')
          .split('\n')
          .map((line, i) => (EMOJI.test(line) ? `${f}:${i + 1}` : null))
          .filter(Boolean),
      );
    expect(offenders).toEqual([]);
  });

  it('renders country flags as SVG images instead of emoji', () => {
    expect(String(flagHtml('JP'))).toMatch(/<img class="flag-img" src="\/flags\/jp\.svg"/);
    // Unknown or malformed codes fall back to a neutral flag icon and are never echoed.
    for (const bad of ['', null, 'ZZZ', '"><script>', 'zz']) {
      const out = String(flagHtml(bad));
      expect(out).toContain('flag-unknown');
      expect(out).not.toContain('script');
    }
  });

  it('falls back to a default icon for unknown icon names (no raw text/HTML injection)', () => {
    expect(iconSvg('<img src=x onerror=alert(1)>')).toBe(icons.info);
    expect(iconSvg('trash')).toBe(icons.trash);
  });

  it('gives every form field an icon', () => {
    const files = ['src/ui/forms.js', 'src/ui/account.js', 'src/ui/views/login.js', 'src/ui/views/admin.js', 'src/ui/views/connect.js', 'src/ui/views/dashboard.js'];
    let checked = 0;
    for (const file of files) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      for (const m of src.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
        // Checkboxes (switch / review list) and the file dropzone carry their icon next to them.
        if (/type="(checkbox|file|hidden)"/.test(m[0])) continue;
        checked++;
        const before = src.slice(Math.max(0, m.index - 40), m.index);
        expect(before, `${file}: ${m[0].slice(0, 60)}`).toMatch(/\$\{icons(\.\w+|\[\w+\])\}$/);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});
