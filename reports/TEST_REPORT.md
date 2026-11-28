# Test report

| | |
| --- | --- |
| **Result** | PASS |
| **App version** | v1.0.0 · build 3 · 34667ad |
| **Generated** | 2026-11-28T16:11:08.829Z |
| **Node.js** | v26.13.0 |
| **Tests** | 50 passed, 0 failed, 0 skipped (50 total) |
| **Dependency audit** | 0 critical, 0 high, 0 moderate, 0 low (production dependencies) |

Regenerate with `npm run test:report`. Raw Vitest output: [test-results.json](./test-results.json).

## Suites

| Suite | Covers | Passed | Failed | Skipped | Time |
| --- | --- | ---: | ---: | ---: | ---: |
| `tests/flightParser.test.js` | Gmail flight extraction (schema.org + multilingual text) | 10 | 0 | 0 | 0.13s |
| `tests/gmail.test.js` | Gmail search queries and MIME decoding | 2 | 0 | 0 | 0.01s |
| `tests/googleRedirect.test.js` | Google OAuth redirect flow | 6 | 0 | 0 | 0.05s |
| `tests/merge.test.js` | Flight merge / de-duplication and stats | 9 | 0 | 0 | 0.17s |
| `tests/security.test.js` | Security: headers/CSP, container, secrets, escaping | 11 | 0 | 0 | 1.21s |
| `tests/timeline.test.js` | Google Maps Timeline import | 4 | 0 | 0 | 0.77s |
| `tests/tour.test.js` | Onboarding tour (first-login + replay) | 4 | 0 | 0 | 0.02s |
| `tests/ui.test.js` | No-emoji UI, SVG flags, input icons | 4 | 0 | 0 | 1.12s |

## Security testing

- **Static checks** (`tests/security.test.js`): Content-Security-Policy and hardening headers on every nginx location, no-store caching for HTML / service worker / version metadata, nginx on port 80 as an unprivileged user, no auto-updater, compose builds locally with no published host ports on the external `tunnel_net` network, no tracked `.env` files / private keys / hard-coded credentials, HTML output escaping.
- **Dependency audit**: `npm audit --omit=dev --audit-level=high` (also runs in CI and inside the Docker build; a high or critical finding blocks the image).
