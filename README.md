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
- **Onboarding tour** — a guided tour on first sign-in; replay it any time from the help button or the account menu
- **Responsive + PWA** — mobile tab bar & bottom sheets, installable, works offline, **switches to a new deployment automatically**
- **Professional icon set** — SVG icons throughout (no emoji), an icon on every input field, SVG country flags
- **Private by design** — everything runs in the browser; email content is never uploaded or stored
- **Version always visible** — on the login page, in the app header, account menu, footer and *About & updates* (`v1.0.0 · build 12 · a1b2c3d`)

---

## Quick start (development)

Requirements: Node.js 20.19+ (24 LTS recommended).

```bash
npm install
cp .env.example .env        # put your Google client ID in VITE_GOOGLE_CLIENT_ID (+ optional VITE_GOOGLE_REDIRECT_URI)
npm run dev                 # http://localhost:5173
```

Use the dev server for local fixes, testing and verification — it is much lighter than building
the Docker image. Without a client ID you can still use **Explore the demo** or **start without an
account** (Timeline import + manual entries).

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload |
| `npm test` | Unit + security test suites (Vitest) |
| `npm run test:security` | Security test suite + production dependency audit |
| `npm run audit` | `npm audit --omit=dev --audit-level=high` |
| `npm run test:report` | Runs all tests + the audit and saves [reports/TEST_REPORT.md](reports/TEST_REPORT.md) |
| `npm run build` | Production build to `dist/` (service worker, `version.json`, SVG flags) |
| `npm run preview` | Serve the production build locally |
| `npm run data` | Re-download and regenerate the airport/city/country datasets in `public/data/` |
| `npm run icons` | Regenerate PWA icons from `public/favicon.svg` |

**Every change that adds or removes a feature must run `npm run test:report` and commit the updated
report** in [reports/](reports/). Changes must stay backward compatible: existing browser data
(IndexedDB log, backups, settings) keeps working, and existing features must not regress.

---

## Google setup (Sign-in + Gmail permission)

WhereIBeen uses Google Identity Services in the browser — there is no backend. Sign-in asks only
for your basic profile; Gmail access (`gmail.readonly`) is requested separately, the first time you
press **Allow Gmail & scan**.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: enable the **Gmail API**.
3. **Google Auth Platform → Branding / Audience** (OAuth consent screen): choose *External*.
   While the app is in **Testing**, add yourself (and friends, up to 100) under **Test users**.
4. **Data access** (scopes): add `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
   and `.../auth/gmail.readonly`.
5. **Clients → Create client → Web application**. Under **Authorized JavaScript origins** add every
   origin you serve from, e.g. `http://localhost:5173`, `https://travel.example.com`.
6. Copy the client ID (`…apps.googleusercontent.com`) into `GOOGLE_CLIENT_ID` (Docker) or
   `VITE_GOOGLE_CLIENT_ID` (dev) in `.env`.
7. *Optional — redirect instead of pop-up:* set the callback URL in `GOOGLE_REDIRECT_URI` (Docker)
   or `VITE_GOOGLE_REDIRECT_URI` (dev), e.g. `https://travel.example.com/auth/callback`, and add
   the **exact same URL** under the client's **Authorized redirect URIs**. Sign-in and Gmail consent
   then navigate to Google and come back to that URL (any path on the site works; a relative path
   such as `/auth/callback` is resolved against the current origin). Leave it empty to keep the
   pop-up flow, which needs no redirect URI.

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
tries to pull an application image from Docker Hub or any registry. The build stage runs the unit
tests, the security tests and the dependency audit; any failure aborts the build, so a broken or
vulnerable commit never produces an image. The runtime is unprivileged nginx with security headers,
a strict CSP, a `/healthz` endpoint and SPA routing.

- nginx listens on **port 80 inside the container** (override with the `PORT` env var).
- **No ports are published on the host.** The container joins the external Docker network
  **`tunnel_net`**, where your tunnel / reverse proxy (Cloudflare Tunnel, Caddy, Traefik, nginx…)
  reaches it as `http://whereibeen:80`.
- There is **no auto-updater** in the image or compose file. Deploy a new version by pulling the
  code and rebuilding (below).

```bash
docker network create tunnel_net      # once per host (skip if your tunnel already created it)
cp .env.example .env                  # GOOGLE_CLIENT_ID / GOOGLE_REDIRECT_URI
docker compose up -d --build
```

Updating to a new version:

```bash
git pull
docker compose up -d --build
```

The Google client ID and callback URL are injected **at container start** (served as
`/config.json`), so one image works on any domain. Google sign-in and installable PWAs need
**HTTPS** (except on `localhost`): terminate TLS in the tunnel / reverse proxy and add that HTTPS
origin to the OAuth client.

> `.github/workflows/docker-publish.yml` runs the tests + audit and publishes an image to GHCR on
> every push. It is optional; `docker-compose.yml` always builds locally and never uses it.

### Instant updates (no stale caches)

After a deployment users get the new version immediately, without clearing caches or cookies:

- `index.html`, `sw.js`, `registerSW.js`, `version.json` and `config.json` are served with
  `Cache-Control: no-store`; geo data and flags use `no-cache` (revalidated on every request);
  content-hashed `/assets/` are immutable, so new builds always load new file names.
- The service worker uses `skipWaiting` + `clientsClaim` and removes outdated caches.
- Every open tab compares its build with `/version.json` on start, when it becomes visible again,
  when it comes back online and every 60 seconds. A newer build activates the new service worker and
  reloads the tab — deferred while a dialog, the tour or the journey replay is open so nothing the
  user is typing is lost. A per-build guard prevents reload loops behind misbehaving proxies.
- The app uses no cookies; data lives in IndexedDB / localStorage and is kept across updates.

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

The first time a signed-in user (Google, local-only or demo) opens the **Sources** screen or the
**globe**, a short guided tour highlights the main controls (stats, globe controls, add, sources,
sections, help). Completion is remembered per user in `localStorage` (`wib:tour:v1`), so it is not
shown again — but it can be replayed any time from the **help button (?)** in the header or
**Take the tour** in the account menu. Keyboard: arrow keys, Enter, Esc.

## Progressive Web App

- Install from the browser menu, the account menu (**Install app**) or *Add to Home Screen* on iOS.
- The app shell, fonts, airports and country shapes are precached — the globe and your saved log work offline.
  Country flags and the city dataset are cached at runtime as they are used.
- New deployments are picked up automatically (see *Instant updates*).
- App shortcuts: *Add a flight*, *Add a place*.

## Privacy

- No backend: Gmail is called directly from your browser with a short-lived token kept in memory.
- Email bodies are parsed in memory and discarded; only the flights you approve are saved.
- Your log lives in this browser's IndexedDB. **Export backup** / **Restore backup** / **Delete all my data** are in the account menu.
- Revoke Gmail access any time at <https://myaccount.google.com/permissions>.

---

## System structure

```mermaid
flowchart LR
  subgraph Browser["Browser (all user data stays here)"]
    direction TB
    UI["Views<br/>landing · connect · dashboard"]
    Shell["App controller<br/>src/app.js (router, actions)"]
    Tour["Onboarding tour<br/>src/ui/tour.js"]
    Core["Core<br/>store · merge · stats · flights · datasets"]
    Sources["Sources<br/>gmail.js · flightParser.js · timeline.js"]
    Worker["Web Worker<br/>timeline.worker.js"]
    Auth["Google auth<br/>src/auth/google.js"]
    PWA["PWA + updates<br/>src/pwa.js + service worker"]
    IDB[("IndexedDB<br/>travel log")]
    LS[("localStorage<br/>profile · tour state")]
  end

  subgraph Server["Docker host"]
    direction TB
    Tunnel["Tunnel / reverse proxy<br/>(HTTPS)"]
    Nginx["nginx :80 (unprivileged)<br/>static build · CSP · cache rules"]
    Static["dist/: index.html · assets · sw.js<br/>version.json · config.json · data/ · flags/"]
  end

  Google["Google APIs<br/>Identity Services · Gmail API"]

  UI <--> Shell
  Shell --> Tour
  Shell --> Core
  Shell --> Sources
  Sources --> Worker
  Shell --> Auth
  Core <--> IDB
  Shell <--> LS
  Tour <--> LS
  Auth <--> Google
  Sources -- "gmail.readonly" --> Google
  PWA -- "version.json / sw.js" --> Tunnel
  UI -- "page, assets, data, flags" --> Tunnel
  Tunnel -- "tunnel_net" --> Nginx --> Static
```

### Component communication

```mermaid
sequenceDiagram
  participant M as main.js
  participant C as config.js
  participant S as store.js
  participant A as app.js (router)
  participant V as View (landing / connect / dashboard)
  participant T as tour.js
  participant P as pwa.js

  M->>C: loadConfig() — /config.json (no-store)
  M->>S: loadData() — IndexedDB + profile
  M->>A: startApp()
  A->>A: consume OAuth redirect, read #route
  A->>V: render view (page transition)
  V->>T: autoStartTour(view, profile)
  M->>P: initPwa() — register SW, version polling
  V->>A: actions (sign in, add, scan, menu)
  A->>S: save / merge / delete
  S-->>V: subscribe() change events → re-render stats, globe, lists
  P-->>A: new build detected → reload when idle
```

## Feature workflows

### Sign-in and first run

```mermaid
flowchart TD
  L[Login page<br/>version pill visible] --> G{Choice}
  G -->|Continue with Google| GC{Client ID configured?}
  GC -->|no| SM[Setup dialog: demo or local]
  GC -->|yes, pop-up| GP[GIS pop-up] --> UI[Fetch profile]
  GC -->|yes, redirect URI| GR[Redirect to Google] --> CB[Callback: consume token from URL] --> UI
  G -->|Explore the demo| D[Demo profile + sample data]
  G -->|Start without account| LO[Local profile]
  UI --> SP[Save profile in localStorage]
  D --> SP
  LO --> SP
  SP --> HD{Has travel data?}
  HD -->|no| CN[Sources screen]
  HD -->|yes| GL[Globe dashboard]
  CN --> T1{Tour seen for this user + screen?}
  GL --> T1
  T1 -->|no| TR[Onboarding tour] --> MS[Mark seen]
  T1 -->|yes| Done[Ready]
  MS --> Done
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

  U->>UI: Allow Gmail & scan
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
  A[Add button / tab bar / menu] --> C{Chooser}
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

### Backup, restore and delete

```mermaid
flowchart LR
  M[Account menu] --> X[Export backup] --> J[JSON download]
  M --> I[Restore backup] --> P[Parse + merge] --> S[(IndexedDB)]
  M --> W[Delete all my data] --> CF{Confirm} -->|yes| WP[wipeData] --> S
  M --> SO[Sign out / exit demo] --> LS[Profile cleared, data kept]
```

### Onboarding tour

```mermaid
stateDiagram-v2
  [*] --> Check: view rendered
  Check --> Waiting: first visit for user + screen
  Check --> Idle: already seen
  Waiting --> Step: 1.6 s later, no dialog open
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
  participant B as Build stage (node)
  participant N as nginx :80 on tunnel_net
  participant Tab as Open browser tab
  participant SW as Service worker

  Dev->>DC: git pull && docker compose up -d --build
  DC->>B: npm ci, npm test, npm run audit, npm run build
  B-->>DC: fails → old container keeps running
  B->>N: new static build + version.json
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

Latest run: **50 tests in 8 suites — all passing**, **0 vulnerabilities** in production
dependencies. Full report: [reports/TEST_REPORT.md](reports/TEST_REPORT.md)
(raw results: [reports/test-results.json](reports/test-results.json)).

| Suite | Covers | Tests |
| --- | --- | ---: |
| `flightParser.test.js` | Gmail flight extraction (schema.org + multilingual text) | 10 |
| `gmail.test.js` | Gmail search queries, MIME / charset decoding | 2 |
| `googleRedirect.test.js` | Google OAuth redirect flow and state validation | 6 |
| `merge.test.js` | Flight merge / de-duplication, places, stats | 9 |
| `timeline.test.js` | Google Maps Timeline formats and aggregation | 4 |
| `tour.test.js` | Onboarding tour: once per user/screen, replay, storage failures | 4 |
| `ui.test.js` | No emoji anywhere in the UI, SVG flags, icon on every input | 4 |
| `security.test.js` | CSP + hardening headers, cache policy, port 80, container hardening, compose (no ports, `tunnel_net`, local build, no updater), no secrets, HTML escaping | 11 |

Security testing before deployment happens in three places: `npm run test:security` locally, the CI
workflow, and the Docker build stage (`npm test && npm run audit && npm run build`).

## Project structure

```
src/
  app.js                    Router + app actions (sign-in, demo, menu, tour)
  main.js                   Boot: config, data, app, PWA
  pwa.js                    Service worker registration, instant updates, install prompt
  auth/google.js            Google Identity Services: sign-in + incremental Gmail consent
  sources/gmail.js          Gmail search & fetch (rate-limit aware), MIME/charset decoding
  sources/flightParser.js   schema.org JSON-LD/microdata + heuristic flight extraction
  sources/timeline.js       Android / iOS / Takeout Timeline parsing & city aggregation
  workers/timeline.worker.js  runs the Timeline import off the main thread
  core/                     store (IndexedDB), flights (tz-aware durations), merge/dedupe, stats, datasets, version
  ui/                       globe (globe.gl), views, tour, replay, forms, modals, icons, motion (GSAP + Lenis)
deploy/                     nginx config, security headers, runtime-config entrypoint
scripts/build-data.mjs      dataset generator
scripts/test-report.mjs     test + audit runner that writes reports/TEST_REPORT.md
tests/                      Vitest unit + security tests
reports/                    saved test reports
```

## Data & credits

- Airports: [OurAirports](https://ourairports.com/data/) (public domain) + time zones from [mwgg/Airports](https://github.com/mwgg/Airports) (MIT)
- Cities: [GeoNames](https://www.geonames.org/) (CC BY 4.0)
- Countries: [Natural Earth](https://www.naturalearthdata.com/) (public domain)
- Country flags: [flag-icons](https://github.com/lipis/flag-icons) (MIT)
- Plane icon path: [Lucide](https://lucide.dev) (ISC)
- Globe: [globe.gl](https://github.com/vasturiano/globe.gl) / three.js · Animation: [GSAP](https://gsap.com) & [Lenis](https://lenis.darkroom.engineering)
