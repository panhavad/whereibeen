# Test report

| | |
| --- | --- |
| **Result** | PASS |
| **App version** | v1.0.0 · build 4 · 9272cfd |
| **Generated** | 2026-11-28T17:24:56.590Z |
| **Node.js** | v26.13.0 |
| **Tests** | 70 passed, 0 failed, 0 skipped (70 total) |
| **Dependency audit** | 0 critical, 0 high, 0 moderate, 0 low (production dependencies) |

Regenerate with `npm run test:report`. Raw Vitest output: [test-results.json](./test-results.json).

## Suites

| Suite | Covers | Passed | Failed | Skipped | Time |
| --- | --- | ---: | ---: | ---: | ---: |
| `tests/flightParser.test.js` | Gmail flight extraction (schema.org + multilingual text) | 10 | 0 | 0 | 0.17s |
| `tests/gmail.test.js` | Gmail search queries and MIME decoding | 2 | 0 | 0 | 0.01s |
| `tests/googleRedirect.test.js` | Google OAuth redirect flow | 6 | 0 | 0 | 0.05s |
| `tests/merge.test.js` | Flight merge / de-duplication and stats | 9 | 0 | 0 | 0.05s |
| `tests/security.test.js` | Security: CSP/headers, cache policy, container, secrets, escaping | 9 | 0 | 0 | 0.56s |
| `tests/server.test.js` | Accounts API: first admin, approval, roles, 2FA, licenses, expiry, Google SSO, CSRF, rate limits | 22 | 0 | 0 | 6.18s |
| `tests/timeline.test.js` | Google Maps Timeline import | 4 | 0 | 0 | 0.33s |
| `tests/tour.test.js` | Onboarding tour (first-login + replay) | 4 | 0 | 0 | 0.02s |
| `tests/ui.test.js` | No-emoji UI, SVG flags, input icons | 4 | 0 | 0 | 0.22s |

## Security testing

- **Static checks** (`tests/security.test.js`): strict Content-Security-Policy and hardening headers from the Node server, no-store caching for HTML / service worker / version metadata, port 80 as an unprivileged user, a single base image, no auto-updater, compose builds locally with no published host ports on the external `tunnel_net` network, no tracked `.env` files / databases / private keys / hard-coded credentials, HTML output escaping.
- **Live API checks** (`tests/server.test.js`): first-user-admin rule, approval gating, admin-only endpoints, last-admin protection, password reset revoking sessions, 2FA with replay protection and single-use recovery codes, single-use license keys stored as hashes (not usable by pending or non-expiring accounts), write-only encrypted Google client secret, OAuth state binding, account pre-hijacking protection, CSRF blocking, login rate limiting that a spoofed X-Forwarded-For cannot bypass, malformed cookies, path traversal.
- **Dependency audit**: `npm audit --omit=dev --audit-level=high` (also runs in CI and inside the Docker build; a high or critical finding blocks the image).
