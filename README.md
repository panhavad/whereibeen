# WhereIBeen

**Every flight. Every city. One living globe.**

WhereIBeen is an animated, installable web app that turns your travel history into a 3D globe. It
finds flight bookings in your **Gmail**, reads the places in your **Google Maps Timeline** export,
and lets you add anything it couldn't detect. Then it shows off how far you've flown, how long you
were in the air, every city and country you've been to, and replays your journeys flight by flight.

- **Living 3D globe** — dotted-hex continents, animated flight arcs, pulsing cities, visited countries lit up
- **Gmail flight detection** — airline & travel-agency confirmations (schema.org data + multilingual text parsing: EN/KO/JA/ZH), de-duplicated across bookings, check-ins, changes and cancellations; you review every result
- **Google Maps Timeline import** — Android `Timeline.json`, iPhone `location-history.json`, or a Takeout ZIP; visits become cities/time spent and "flying" segments become flights
- **Manual entry** — flights (airport autocomplete for ~9,000 airports, live boarding-pass preview) and places (46,000 cities or your current location)
- **Stats** — distance (× around the Earth, % to the Moon), hours in the air, time zones crossed, countries, continents, airlines, longest flight, favourite route, flights per year, year filters
- **Journey replay** — the camera flies through every trip in order while a plane draws each arc
- **Passport stamps**, **boarding-pass flight log**, **shareable poster**
- **Accounts** — email + password or **Google single sign-on**, **two-factor authentication** with any authenticator app, administrator approval for new sign-ups
- **Administration** — add / remove users, reset passwords and 2FA, roles, account **expiration dates**, renewals and **license keys** with custom durations; Google client ID and secret configured in the **Settings** window
- **Onboarding tour** — a guided tour on first sign-in (per screen); replay it any time from the help button or the account menu
- **Responsive + PWA** — mobile tab bar & bottom sheets, installable, works offline, **switches to a new deployment automatically**
- **Professional icon set** — SVG icons throughout (no emoji), an icon on every input field, SVG country flags
- **Private by design** — your travel log and email content never leave your browser; the server only stores accounts
- **Version always visible** — on the login page, in the app header, account menu, footer and *About & updates* (`v1.0.0 · build 12 · a1b2c3d`)

---

## Quick start (development)

Requirements: Node.js 22.13+ (24 LTS recommended — the server uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env        # optional: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET defaults
npm run dev                 # http://localhost:5173 — app + account API in one process
```

Use the dev server for local fixes, testing and verification — it is much lighter than building
the Docker image. The account API runs inside the Vite dev server and keeps its database in
`./data/` (git-ignored). **The first account you create becomes the administrator.** **Explore the
demo** works without an account.

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload + the account / admin API |
| `npm test` | Unit, API and security test suites (Vitest) |
| `npm run test:security` | Security test suite + production dependency audit |
| `npm run audit` | `npm audit --omit=dev --audit-level=high` |
| `npm run test:report` | Runs all tests + the audit and saves [reports/TEST_REPORT.md](reports/TEST_REPORT.md) |
| `npm run build` | Production build to `dist/` (service worker, `version.json`, SVG flags) |
| `npm start` | Production server: serves `dist/` + the API (`PORT`, default 80) |
| `npm run data` | Re-download and regenerate the airport/city/country datasets in `public/data/` |
| `npm run icons` | Regenerate PWA icons from `public/favicon.svg` |

**Every change that adds or removes a feature must run `npm run test:report` and commit the updated
report** in [reports/](reports/). Changes must stay backward compatible: existing browser data
(IndexedDB log, backups, settings) keeps working, and existing features must not regress.

---

## Accounts, roles and licensing

| Rule | Behaviour |
| --- | --- |
| First sign-up | On a fresh deployment the **very first account** (email or Google) becomes the **administrator** and is active immediately. |
| Later sign-ups | Every other self-registered account is a **normal user** that needs **administrator approval**. Until then the user can sign in, but the whole app is greyed out and disabled; it unlocks automatically once approved. |
| Accounts added by an admin | Approved immediately, with a temporary password the user must change at first sign-in. |
| Roles | Admins can promote other users to administrator or demote them. Nobody can change, expire or remove their **own** account, and the **last administrator** can never be removed or demoted. |
| Expiration | Admins set an expiration date for normal users (administrators never expire). An expired user can still sign in, but every feature is greyed out until the account is reactivated. |
| Reactivation | The user enters a **license key** (single use, custom duration in days, stored only as a hash), or an admin **renews** the account directly (+30 / +90 / +365 days, a specific date, or no expiry). Keys and renewals extend from today or from the current expiry, whichever is later. Keys cannot be used by accounts still waiting for approval or by accounts that never expire. |
| Passwords | scrypt hashes, minimum 8 characters. Admins can **reset passwords** for other users (temporary password shown once; the user is signed out everywhere and must choose a new one). |
| Two-factor authentication | Any user can enable an authenticator app (TOTP, RFC 6238) under **Account & security**: scan the QR code, confirm a code, save 8 single-use recovery codes. Codes are replay-protected. Admins can reset another user's 2FA. |
| Google single sign-on | Server-side authorization-code flow. The admin pastes the OAuth **client ID and client secret** in **Administration → Settings**; the secret is encrypted at rest (AES-256-GCM) and never sent back to the browser. Google accounts with verified emails are linked to existing accounts by email; when that account was self-registered with a password (its email never verified), its password, 2FA and sessions are reset, because only the Google sign-in proved who owns the address. Admin-created accounts keep their credentials. |
| Sessions | Random tokens in an `HttpOnly`, `SameSite=Lax` (and `Secure` over HTTPS) cookie, stored hashed; 30 days sliding expiry. |
| Protection | Same-origin check + custom header on every state-changing request (CSRF); rate limiting per client address (the address added by the trusted proxy, so a forged `X-Forwarded-For` does not help) **and** per account on sign-in and 2FA, plus registration and license redemption limits; OAuth `state` bound to the browser; malformed cookies from other apps are ignored. |

Data stays where it was: the travel log is still stored in the browser (IndexedDB), now **per
account**. The first time an account signs in on a browser that already has a log from before
accounts existed (the old local-only mode or the old in-browser Google sign-in), that log is adopted
by the account automatically.

---

## Google setup (single sign-on + Gmail permission)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: enable the **Gmail API**.
3. **Google Auth Platform → Branding / Audience** (OAuth consent screen): choose *External*.
   While the app is in **Testing**, add yourself (and friends, up to 100) under **Test users**.
4. **Data access** (scopes): add `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
   and `.../auth/gmail.readonly`.
5. **Clients → Create client → Web application**. Copy the two values shown in WhereIBeen's
   **Administration → Settings** into the client:
   - **Authorized JavaScript origins:** the app origin, e.g. `https://travel.example.com`
   - **Authorized redirect URIs:** `https://travel.example.com/api/auth/google/callback`
6. Paste the **client ID** and **client secret** into **Administration → Settings** and save.
   *(Alternatively set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`; values saved in
   Settings take precedence.)*
7. *Optional — Gmail consent by redirect instead of pop-up:* set `GOOGLE_REDIRECT_URI`
   (e.g. `https://travel.example.com/auth/callback`) and add it to the client's redirect URIs.

Sign-in uses the server-side code flow; Gmail scanning asks for the read-only `gmail.readonly`
scope in the browser, the first time you press **Allow Gmail & scan**, and the emails are parsed on
your device.

> `gmail.readonly` is a *restricted* scope. For personal use keep the app in Testing mode with test
> users. Publishing it for everyone requires Google's verification and security assessment.

### Why Google Maps data is a file import

Since 2024 Google stores Maps **Timeline on your phone**, and there is no web API or OAuth
permission that exposes it. Export it once and drop the file into **Sources**:

- **Android:** Settings → Location → Location services → Timeline → **Export Timeline data** (`Timeline.json`)
- **iPhone:** Google Maps → profile picture → Settings → Personal content / Location & privacy → **Export Timeline data** (`location-history.json`)
- **Older history:** [Google Takeout](https://takeout.google.com) → *Location History (Timeline)* → drop the ZIP

The file is parsed in a Web Worker on your device; re-importing replaces the previous Timeline import.

---

## Deploy with Docker

The image is built **locally from this checkout** — compose uses `pull_policy: build`, so it never
tries to pull an application image from Docker Hub or any registry. Build and runtime use the same
`node:24-alpine` base image; the server uses only Node built-ins, so no `node_modules` are shipped.
The build stage runs the unit, API and security tests and the dependency audit; any failure aborts
the build, so a broken or vulnerable commit never produces an image.

- The server listens on **port 80 inside the container** (override with `PORT`) as the
  unprivileged `node` user.
- **No ports are published on the host.** The container joins the external Docker network
  **`tunnel_net`**, where your tunnel / reverse proxy (Cloudflare Tunnel, Caddy, Traefik, nginx…)
  reaches it as `http://whereibeen:80`. `TRUST_PROXY=true` makes it honour `X-Forwarded-*`.
- Accounts live in the **`whereibeen-data` volume** (`/data`: SQLite database + encryption key).
- There is **no auto-updater** in the image or compose file.

```bash
docker network create tunnel_net      # once per host (skip if your tunnel already created it)
cp .env.example .env                  # optional: APP_SECRET, PUBLIC_URL, Google defaults
docker compose up -d --build
```

Then open the site and create the first account — it becomes the administrator.

Updating to a new version:

```bash
git pull
docker compose up -d --build
```

| Variable | Purpose |
| --- | --- |
| `PORT` | Port inside the container (default `80`) |
| `APP_SECRET` | Key that encrypts secrets at rest; when empty a random key is generated in `/data/secret.key` |
| `PUBLIC_URL` | Public HTTPS address (redirect URI, secure cookies); detected from the request when empty — can also be set in Settings |
| `TRUST_PROXY` | `true` behind the tunnel / reverse proxy (set in compose) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Optional defaults until an admin saves them in Settings |
| `GOOGLE_REDIRECT_URI` | Optional Gmail-consent redirect callback |

Google sign-in and installable PWAs need **HTTPS** (except on `localhost`): terminate TLS in the
tunnel / reverse proxy.

> `.github/workflows/docker-publish.yml` runs the tests + audit and publishes an image to GHCR on
> every push. It is optional; `docker-compose.yml` always builds locally and never uses it.

### Instant updates (no stale caches)

After a deployment users get the new version immediately, without clearing caches or cookies:

- `index.html`, `sw.js`, `registerSW.js`, `manifest.webmanifest` and `version.json` are served with
  `Cache-Control: no-store`; the API is `no-store`; geo data and flags use `no-cache` (revalidated);
  content-hashed `/assets/` are immutable, so new builds always load new file names.
- The service worker uses `skipWaiting` + `clientsClaim`, removes outdated caches and never answers
  `/api/*`.
- Every open tab compares its build with `/version.json` on start, when it becomes visible again,
  when it comes back online and every 60 seconds. A newer build activates the new service worker and
  reloads the tab — deferred while a dialog, the tour or the journey replay is open so nothing the
  user is typing is lost. A per-build guard prevents reload loops behind misbehaving proxies.
- The only cookie is the `HttpOnly` session cookie, which is unaffected by deployments.

---

## Versioning

The app shows the version on the **login page** (header pill + footer) and **inside the app** (header
pill, account menu, footer and **About & updates**, which also compares against the server's
`/version.json` and offers *Update now*).

| Part | Source |
| --- | --- |
| `version` | `version` in `package.json` — bump it for releases (`npm version minor`) |
| `build` | number of commits on the branch (`git rev-list --count HEAD`) — increases with every commit |
| `sha` | short commit hash |

Locally these come from git; in Docker/CI they're passed as build args (`APP_VERSION`,
`BUILD_NUMBER`, `GIT_SHA`, `BUILD_DATE`) because `.git` isn't in the build context:

```bash
APP_VERSION=$(node -p "require('./package.json').version") BUILD_NUMBER=$(git rev-list --count HEAD) \
GIT_SHA=$(git rev-parse HEAD) BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) docker compose up -d --build
```

## Onboarding tour

The first time a signed-in user opens the **Sources** screen, the **globe** or (for admins) the
**Administration** console, a short guided tour highlights the main controls. It is skipped while
an account is locked. Completion is remembered per user in `localStorage` (`wib:tour:v1`) — replay
it any time from the **help button (?)** in the header or **Take the tour** in the account menu.
Keyboard: arrow keys, Enter, Esc.

## Progressive Web App

- Install from the browser menu, the account menu (**Install app**) or *Add to Home Screen* on iOS.
- The app shell, fonts, airports and country shapes are precached — the globe and your saved log work
  offline (a cached account profile is used while the server is unreachable). Country flags and the
  city dataset are cached at runtime as they are used.
- New deployments are picked up automatically (see *Instant updates*).
- App shortcuts: *Add a flight*, *Add a place*.

## Privacy

- The server stores **accounts only**: email, name, password hash, role, approval, expiry, encrypted
  2FA secret, hashed recovery codes and sessions, plus license keys (hashed) and settings.
- Gmail is called directly from your browser with a short-lived token kept in memory; email bodies
  are parsed in memory and discarded; only the flights you approve are saved — in your browser.
- Your travel log lives in this browser's IndexedDB, per account. **Export backup** / **Restore
  backup** / **Delete all my data** are in the account menu.
- Revoke Gmail access any time at <https://myaccount.google.com/permissions>.

---

## System structure

```mermaid
flowchart LR
  subgraph Browser["Browser"]
    direction TB
    UI["Views<br/>landing · login · connect · dashboard · admin"]
    Shell["App controller<br/>src/app.js (router, lock guard, actions)"]
    Session["Session<br/>core/session.js · core/api.js"]
    Tour["Onboarding tour<br/>ui/tour.js"]
    Core["Core<br/>store · merge · stats · flights · datasets"]
    Sources["Sources<br/>gmail.js · flightParser.js · timeline.js"]
    Worker["Web Worker<br/>timeline.worker.js"]
    Gis["Gmail consent<br/>auth/google.js (GIS)"]
    PWA["PWA + updates<br/>pwa.js + service worker"]
    IDB[("IndexedDB<br/>travel log per account")]
    LS[("localStorage<br/>cached profile · tour state")]
  end

  subgraph Host["Docker host"]
    direction TB
    Tunnel["Tunnel / reverse proxy<br/>(HTTPS)"]
    subgraph Container["whereibeen container :80 (node user)"]
      Server["server/index.js<br/>security headers · cache rules · gzip"]
      Api["server/app.js<br/>auth · 2FA · admin · licenses · settings"]
      Static["dist/ static app"]
      DB[("SQLite /data<br/>users · sessions · licenses · settings")]
    end
  end

  Google["Google<br/>OAuth (SSO) · GIS · Gmail API"]

  UI <--> Shell
  Shell --> Tour
  Shell --> Core
  Shell --> Sources
  Shell --> Session
  Sources --> Worker
  Shell --> Gis
  Core <--> IDB
  Session <--> LS
  Tour <--> LS
  Session -- "/api (session cookie)" --> Tunnel
  PWA -- "version.json / sw.js" --> Tunnel
  UI -- "page, assets, data, flags" --> Tunnel
  Tunnel -- "tunnel_net" --> Server
  Server --> Api
  Server --> Static
  Api <--> DB
  Api -- "code exchange + userinfo" --> Google
  Gis -- "gmail.readonly token" --> Google
  Sources -- "Gmail API (in browser)" --> Google
```

### Component communication

```mermaid
sequenceDiagram
  participant M as main.js
  participant C as config.js
  participant S as session.js
  participant API as server/app.js
  participant St as store.js
  participant A as app.js (router)
  participant V as View
  participant T as tour.js
  participant P as pwa.js

  M->>C: loadConfig() — GET /api/config (client ID, SSO on/off, first-run)
  M->>S: initSession()
  S->>API: GET /api/me (session cookie)
  API-->>S: user (role, approval, expiry, 2FA) or 401
  S->>St: setProfile(account) → load IndexedDB log for this account
  S->>St: adopt pre-account log (first sign-in on this browser)
  M->>A: startApp()
  A->>V: render view (login / connect / globe / admin)
  A->>A: account locked? → grey out + block actions
  V->>T: autoStartTour(view, user) unless locked
  M->>P: initPwa() — register SW, version polling
  V->>A: actions (add, scan, menu, admin)
  A->>API: /api/account/* and /api/admin/* (JSON + X-Requested-With)
  A->>St: save / merge / delete travel data
  St-->>V: change events → re-render stats, globe, lists
  P-->>A: new build detected → reload when idle
```

## Feature workflows

### Sign-up, sign-in and first run

```mermaid
flowchart TD
  L["Login page<br/>(version visible)"] --> K{Method}
  K -->|Email + password| PW[POST /api/auth/login or /register]
  K -->|Continue with Google| SSO[/api/auth/google/start → Google → /callback<br/>code exchanged with the client secret/]
  K -->|Explore the demo| D[Demo profile + sample data]
  PW --> FIRST{First account<br/>on this server?}
  SSO --> FIRST
  FIRST -->|yes| ADM[Administrator, active]
  FIRST -->|no, new sign-up| PEN[Normal user, pending approval]
  FIRST -->|existing account| TFA{2FA enabled?}
  ADM --> TFA
  PEN --> TFA
  TFA -->|yes| CODE[Enter authenticator or recovery code] --> SES
  TFA -->|no| SES[Session cookie]
  SES --> MCP{Must change password?}
  MCP -->|yes| NEWPW[Choose a new password] --> LOCK
  MCP -->|no| LOCK{Locked?}
  LOCK -->|pending| GREY1[App greyed out<br/>banner: waiting for approval<br/>auto-unlocks when approved]
  LOCK -->|expired| GREY2[App greyed out<br/>banner: enter license key]
  LOCK -->|active| APP[Sources / globe] --> TOUR{Tour seen?}
  TOUR -->|no| T[Onboarding tour]
  TOUR -->|yes| DONE[Ready]
  D --> APP
```

### Administration: users

```mermaid
flowchart LR
  A[Administration → Users] --> F[Search / filter:<br/>pending · expired · active]
  A --> ADD[Add user<br/>name, email, role, expiry,<br/>optional password] --> TMP[Temporary password shown once]
  F --> APPR[Approve pending user] --> U[(users)]
  F --> MAN[Manage user]
  MAN --> EXP[Set expiration date] --> U
  MAN --> REN[Renew +30/+90/+365 days<br/>or no expiry] --> U
  MAN --> RP[Reset password] --> TMP2[Temporary password,<br/>sessions revoked] --> U
  MAN --> R2[Reset 2FA] --> U
  MAN --> ROLE[Make admin / normal user<br/>last admin protected] --> U
  MAN --> DEL[Remove user<br/>not self, not last admin] --> U
```

### Expiration and license keys

```mermaid
sequenceDiagram
  actor Admin
  actor User
  participant API as server/app.js
  participant DB as SQLite

  Admin->>API: POST /api/admin/licenses {days, count, note}
  API->>DB: store SHA-256(key), last 5 chars, days
  API-->>Admin: full keys (shown once, copy)
  Admin-->>User: share a key
  Note over User,API: account expires → user can sign in, app greyed out
  User->>API: POST /api/account/license {key}
  API->>DB: key valid, unused, not revoked?
  API->>DB: expires_at = max(now, expires_at) + days · mark redeemed
  API-->>User: account active → app unlocks
  Admin->>API: or POST /api/admin/users/:id/renew {days | expiresAt}
```

### Two-factor authentication

```mermaid
sequenceDiagram
  actor U as User
  participant UI as Account & security
  participant API as server/app.js

  U->>UI: Set up authenticator app
  UI->>API: POST /api/account/2fa/setup
  API-->>UI: secret + otpauth:// URL (secret stored encrypted)
  UI-->>U: QR code + setup key
  U->>UI: 6-digit code from the app
  UI->>API: POST /api/account/2fa/enable {code}
  API-->>UI: 8 recovery codes (stored hashed, shown once)
  Note over U,API: next sign-in
  U->>API: POST /api/auth/login → {mfaRequired, mfaToken}
  U->>API: POST /api/auth/2fa {mfaToken, code} (TOTP, replay-protected, or recovery code)
  API-->>U: session cookie
```

### Settings: Google client ID and secret

```mermaid
flowchart LR
  S[Administration → Settings] --> IN[Client ID · client secret · public URL]
  IN --> PUT[PUT /api/admin/settings] --> ENC[Secret sealed with AES-256-GCM] --> DB[(settings)]
  S --> COPY[Copy JavaScript origin + redirect URI<br/>into the Google OAuth client]
  DB --> CFG[GET /api/config → client ID, SSO enabled]
  CFG --> LOGIN[Login page shows Continue with Google]
  CFG --> GMAIL[Sources: Allow Gmail & scan enabled]
```

### Gmail flight scan

```mermaid
sequenceDiagram
  actor U as User
  participant UI as Sources / Add menu
  participant Auth as auth/google.js
  participant GM as sources/gmail.js
  participant FP as flightParser.js
  participant MG as core/merge.js
  participant S as store.js

  U->>UI: Allow Gmail & scan (blocked while locked)
  UI->>Auth: requestGmailAccess (gmail.readonly)
  Auth-->>UI: short-lived token (memory only)
  UI->>GM: scanGmail(since, promotions)
  loop search queries + messages (rate-limit aware)
    GM->>GM: Gmail API search / fetch
    GM->>FP: parseEmail (schema.org, microdata, text EN/KO/JA/ZH)
    FP-->>UI: live radar + feed
  end
  GM->>MG: consolidateCandidates (dedupe, cancellations)
  MG-->>UI: review list with confidence
  U->>UI: select flights
  UI->>S: addFlights → IndexedDB
  S-->>UI: globe, stats, passport update
```

### Google Maps Timeline import

```mermaid
flowchart LR
  F[Drop Timeline.json /<br/>location-history.json / Takeout ZIP] --> W[Web Worker:<br/>detect format, unzip, parse]
  W --> AG[aggregateTimeline:<br/>visits → cities, flying → flights]
  AG --> MG[merge with existing log]
  MG --> S[(IndexedDB)]
  S --> R[Places, passport, globe refresh]
```

### Manual flight / place entry

```mermaid
flowchart LR
  A[Add button / tab bar / menu] --> L{Account locked?}
  L -->|yes| X[Explain + stay disabled]
  L -->|no| C{Chooser}
  C -->|Flight| FF[Flight form:<br/>airport + airline autocomplete,<br/>live boarding-pass preview]
  C -->|Place| PF[Place form:<br/>city search or current location]
  FF --> V{Valid?}
  PF --> V
  V -->|no| E[Inline error]
  V -->|yes| S[(saveFlight / savePlace)]
  S --> T[Toast + undo on delete]
  S --> G[Globe focuses new trip]
```

### Dashboard, stats, replay and sharing

```mermaid
flowchart TD
  S[(store)] -->|subscribe| U[update]
  Y[Year chips / source filter / search] --> U
  U --> CS[computeStats]
  CS --> H[Hero panel]
  CS --> B[Stats bento]
  CS --> GL[Globe arcs, points, countries]
  CS --> FL[Flight log]
  CS --> PL[Places + top countries]
  CS --> PP[Passport stamps]
  RB[Replay journey] --> RP[replay.js: camera flies each arc in order] --> GL
  SH[Share] --> PO[Canvas poster] --> DL[Download / Web Share]
```

### Backup, restore, delete and sign-out

```mermaid
flowchart LR
  M[Account menu] --> X[Export backup] --> J[JSON download]
  M --> I[Restore backup] --> P[Parse + validate + merge] --> S[(IndexedDB)]
  M --> W[Delete all my data] --> CF{Confirm} -->|yes| WP[wipeData] --> S
  M --> SO[Sign out] --> LO[POST /api/auth/logout<br/>session deleted, log kept on device]
```

### Onboarding tour

```mermaid
stateDiagram-v2
  [*] --> Check: view rendered
  Check --> Waiting: first visit for user + screen, account not locked
  Check --> Idle: already seen
  Waiting --> Step: shortly after, no dialog open
  Step --> Step: Next / Back / arrow keys
  Step --> Finished: Finish / Skip / Esc
  Finished --> Idle: saved in localStorage
  Idle --> Step: help button or "Take the tour"
```

### Deployment and update propagation

```mermaid
sequenceDiagram
  actor Dev as Maintainer
  participant DC as docker compose (host)
  participant B as Build stage (node:24-alpine)
  participant N as Node server :80 on tunnel_net
  participant Tab as Open browser tab
  participant SW as Service worker

  Dev->>DC: git pull && docker compose up -d --build
  DC->>B: npm ci, npm test, npm run audit, npm run build
  B-->>DC: fails → old container keeps running
  B->>N: new dist/ + server/ (data volume kept)
  loop on start, focus, online, every 60 s
    Tab->>N: GET /version.json (no-store)
  end
  Tab->>SW: registration.update()
  SW->>N: sw.js (no-store) → new precache
  SW-->>Tab: activated (skipWaiting + clientsClaim)
  Tab->>Tab: reload when no dialog / tour / replay is open
```

---

## Test summary

Latest run: **70 tests in 9 suites — all passing**, **0 vulnerabilities** in production
dependencies. Full report: [reports/TEST_REPORT.md](reports/TEST_REPORT.md)
(raw results: [reports/test-results.json](reports/test-results.json)).

| Suite | Covers | Tests |
| --- | --- | ---: |
| `flightParser.test.js` | Gmail flight extraction (schema.org + multilingual text) | 10 |
| `gmail.test.js` | Gmail search queries, MIME / charset decoding | 2 |
| `googleRedirect.test.js` | Gmail-consent redirect flow and state validation | 6 |
| `merge.test.js` | Flight merge / de-duplication, places, stats | 9 |
| `timeline.test.js` | Google Maps Timeline formats and aggregation | 4 |
| `tour.test.js` | Onboarding tour: once per user/screen, replay, storage failures | 4 |
| `ui.test.js` | No emoji anywhere in the UI, SVG flags, icon on every input | 4 |
| `server.test.js` | Live API: first user = admin, approval gating, roles + last-admin protection, add/remove users, password resets, expiry lock, license keys (custom duration, single use, revoke), admin renewal, 2FA (RFC 6238 vector, replay, recovery codes), Google SSO code flow + state binding + pre-hijacking protection, write-only encrypted secret, CSRF, rate limiting (incl. spoofed `X-Forwarded-For`), malformed cookies, headers, path traversal | 22 |
| `security.test.js` | CSP + hardening headers, cache policy, port 80 + non-root + single base image, compose (no ports, `tunnel_net`, local build, no updater), no tracked secrets/databases, HTML escaping | 9 |

Security testing before deployment happens in three places: `npm run test:security` locally, the CI
workflow, and the Docker build stage (`npm test && npm run audit && npm run build`).

## Project structure

```
server/
  index.js                  Production server: static app + API on PORT (default 80)
  app.js                    Accounts, sessions, 2FA, Google SSO, admin, licenses, settings
  db.js                     SQLite (node:sqlite) schema + migrations
  crypto.js                 scrypt, TOTP, license keys, AES-GCM sealing
  static.js                 Security headers, cache policy, gzip, SPA fallback
src/
  app.js                    Router + app actions (lock guard, sign-in, demo, menu, tour)
  main.js                   Boot: config, session, app, PWA
  pwa.js                    Service worker registration, instant updates, install prompt
  auth/google.js            Google Identity Services: incremental read-only Gmail consent
  sources/                  Gmail search & parsing, Timeline parsing
  workers/timeline.worker.js  runs the Timeline import off the main thread
  core/                     api client, session, store (IndexedDB), flights, merge/dedupe, stats, datasets, version
  ui/                       views (landing, login, connect, dashboard, admin), account & security,
                            tour, globe, replay, forms, modals, icons, motion
scripts/build-data.mjs      dataset generator
scripts/test-report.mjs     test + audit runner that writes reports/TEST_REPORT.md
tests/                      Vitest unit, API and security tests
reports/                    saved test reports
```

## Data & credits

- Airports: [OurAirports](https://ourairports.com/data/) (public domain) + time zones from [mwgg/Airports](https://github.com/mwgg/Airports) (MIT)
- Cities: [GeoNames](https://www.geonames.org/) (CC BY 4.0)
- Countries: [Natural Earth](https://www.naturalearthdata.com/) (public domain)
- Country flags: [flag-icons](https://github.com/lipis/flag-icons) (MIT)
- QR codes: [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT)
- Plane and gear icon paths: [Lucide](https://lucide.dev) / [Feather](https://feathericons.com) (ISC / MIT)
- Globe: [globe.gl](https://github.com/vasturiano/globe.gl) / three.js · Animation: [GSAP](https://gsap.com) & [Lenis](https://lenis.darkroom.engineering)
