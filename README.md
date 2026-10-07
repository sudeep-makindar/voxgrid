# VOXGRID

**Live multi-room PA and music broadcast over your local network.** One admin laptop becomes mission control: pick rooms, hold Space, and your voice (or Spotify, YouTube, a playlist, a jingle) comes out of the speakers in exactly those rooms, at the same time. Room laptops just open a web page and play what they receive through their aux output. Nothing needs installing on the room laptops.

![Mission control: orbital view while on air](docs/screenshots/console-orbital.jpg)

| Room kiosk | Grid view + inspector | Phone remote |
| --- | --- | --- |
| ![Room kiosk](docs/screenshots/room-kiosk.jpg) | ![Grid view](docs/screenshots/console-grid.jpg) | ![Remote layout](docs/screenshots/remote-mobile.jpg) |

| Boot sequence | System health | Self-test |
| --- | --- | --- |
| ![Boot](docs/screenshots/boot.jpg) | ![Health](docs/screenshots/health.jpg) | ![Diagnostics](docs/screenshots/diagnostics.jpg) |

---

## Contents

- [Features](#features)
- [Quick start (Windows)](#quick-start-windows)
- [Default URLs and where the passwords are](#default-urls-and-where-the-passwords-are)
- [Running the event](#running-the-event)
- [Setting up room laptops](#setting-up-room-laptops)
- [Event day checklist](#event-day-checklist)
- [Troubleshooting](#troubleshooting)
- [Architecture](#architecture)
- [Synchronisation: what to expect](#synchronisation-what-to-expect)
- [Design decisions](#design-decisions)
- [Configuration, scripts, tests](#configuration-scripts-tests)
- [Network guide →](docs/NETWORK.md)

---

## Features

**Broadcast**
- **Push-to-talk** (hold <kbd>Space</kbd> or the big button), **latch** mode, a pulsing **ON AIR** state, and an optional **pre-announcement chime**.
- **Mic controls:** device picker, input gain, noise suppression, echo cancellation and auto-gain toggles. If the mic is unplugged mid-broadcast, VOXGRID switches to the default device.
- **System and tab audio** (Spotify, YouTube…) via screen sharing, with step-by-step instructions in the UI.
- **Media player:** drag-and-drop files, playlist, seek, 3-second fade in/out, loop one or all.
- **Soundboard:** synthesized chime, ding, airhorn, countdown beeps, "hackathon starts now" and "time up" jingles, plus your own uploads. No copyrighted assets.
- **Text-to-speech announcements:** choose a voice, rate and an optional chime.
- **Auto-ducking:** music drops by a configurable amount (with attack and release) while you talk or a room is speaking TTS.
- **Safety:** brickwall-style **limiter**, **master** level, live **spectrum and waveform**, and peak/RMS meters for every source and every room.
- **Emergency override "ALL ROOMS"** (press and hold for 1 s): the mic goes to every room at full volume, bypassing selection and mutes, and music is muted.

**Rooms**
- **Dynamic rooms:** create, rename, reorder, colour-tag and delete. No hard limit; four rooms are seeded.
- **Groups and floors:** one click toggles a whole floor, and a room can belong to several groups.
- **Scenes:** save a selection ("All floors", "Judges room") and recall it with <kbd>Shift</kbd>+<kbd>1…9</kbd>.
- **Per-room controls:** toggle, mute, solo, volume trim, delay compensation, jitter-buffer ("stability ⟷ latency"), remote output volume (lockable), output-device lock, **ping** (a ding in that room only), 1 kHz **test tone**, **identify** (flashes the room's screen), reload, and re-link.
- **Per-room passwords:** generate a readable one (`ember-falcon-4821`), set your own, rotate or disable it. Rotating instantly signs the room laptop out.
- **One-time QR magic links** so a laptop can join by scanning, with no typing. Links are revocable and can expire.

**Operations**
- **Scheduler:** announcements (TTS or a sound) at a set time, optionally daily, with a countdown in the top bar. Executed by the **server**, so they fire even if the console is closed.
- **Event countdown:** shows in the top bar and can announce "1 hour left", "30 minutes"… in the rooms.
- **Broadcast recording:** every on-air session is recorded to a `.webm` on the server and can be played back or downloaded in the UI.
- **System health:** per-room RTT, jitter, loss, bitrate, ICE state, transport, buffer, battery and last-seen time, with colour-coded alerts. Toasts and a soft alert sound fire when a room drops during a broadcast.
- **Audit log:** joins and leaves, every broadcast with its rooms and sources, emergency use, password changes and logins.
- **Roles:** an *owner* has full control. An *operator* can broadcast only to their allowed rooms.
- **Self-test page:** `/diagnostics` checks mic, output, WebRTC loopback, WebSocket, clock sync, codecs and wake lock, and explains each fix in plain English.

**Resilience**
- **Room laptops:** after a page refresh, network drop, server restart or reboot they rejoin by themselves (exponential backoff, stored session). They also keep a screen wake lock, play a silent keep-alive so the browser doesn't throttle the tab, and the admin is told when one needs a tap.
- **Admin console:** survives a refresh. Rooms, scenes, schedule, soundboard and settings live in SQLite, and the **live selection is restored**.
- **Automatic transport fallback:** if WebRTC can't connect within 6 s, audio streams over WebSocket instead (WebCodecs Opus, or PCM). It's invisible to users and shown in diagnostics.

**Look and feel**
- Near-black, neon "starship bridge" UI: glass panels with chamfered corners and animated gradient edges, grid parallax, scanlines and grain. A WebGL **core orb** reacts to the mix and glows red-magenta when on air. The **orbital radar** sends flowing light lines to active rooms, with a **grid view** toggle (<kbd>G</kbd>).
- Boot sequence, Framer Motion transitions, optional UI sounds (off by default), a **high-contrast light theme**, an **accent colour picker**, and support for `prefers-reduced-motion`.
- Fully responsive. On a phone or tablet the console switches to a **remote layout** with large touch targets.
- Fonts (Orbitron, Rajdhani, JetBrains Mono, Inter) are self-hosted, so it works offline.

---

## Quick start (Windows)

> Run the **admin console in Chrome or Edge**. Room laptops can run Chrome or Edge (best), or Firefox or Safari (reduced features).

1. **Install Node.js 22 LTS** from <https://nodejs.org> (Node 20.19+ also works). Accept the defaults.
2. **Get the project** onto the admin laptop (`git clone …` or unzip) and open **PowerShell** in the folder.
3. Install and build (one time):
   ```powershell
   npm install
   npm run build
   ```
4. Start it:
   ```powershell
   npm start
   ```
   When Windows Defender asks, **allow Node.js on Private networks** (see [docs/NETWORK.md](docs/NETWORK.md#3-windows-defender-firewall-prompts)).
5. The terminal prints a banner with the **admin URL**, the **room URL**, a **QR code** for the room page, and the **seeded room passwords** (shown once).
6. On the admin laptop open **<http://localhost:8080/admin>**, create the admin password (first launch only), and press **ENGAGE**.
7. On each room laptop open the **room URL** (for example `http://192.168.1.20:8080/room`), pick the room, type its password, and tap **TAP TO ACTIVATE AUDIO**. Plug the laptop's headphone/aux jack into the room speakers.

That's it: select rooms, hold <kbd>Space</kbd>, talk.

macOS and Linux use the same commands in a terminal.

### Development mode

```bash
npm run dev      # server (tsx watch, :8080) + Vite dev server (:5173, proxies /api and /ws)
```

In dev mode the banner points at the Vite port. Open `http://localhost:5173/admin`.

### Using the console from a phone, tablet or another laptop (HTTPS)

The microphone needs a secure context, and `localhost` counts. From any other device you need HTTPS:

```powershell
npm run cert     # uses mkcert if installed (trusted), otherwise a self-signed cert
npm start        # now also serves https://<lan-ip>:8443/admin
```

Room pages keep working over plain HTTP.

### Fixed admin password (no setup screen)

Set the admin login in an environment variable and VOXGRID creates the owner account from it at startup (no first-launch screen, no external sign-in):

```powershell
# .env in the project folder (copy .env.example)
ADMIN_USERNAME=admin
ADMIN_PASSWORD=pick-a-long-password-here
```

- The password is stored as an argon2 hash. Change the value and restart to rotate it; existing admin sessions are signed out.
- Brute-force protection still applies: rate limiting plus a lockout after 5 wrong attempts (1 min, doubling up to 15 min).
- Room passwords are separate and are still managed in the console.

### Hosting it somewhere other than the admin laptop

**Vercel (and Netlify, Cloudflare Pages) can't run VOXGRID.** Their serverless functions can't hold the long-lived WebSocket connections that every room uses, and they have no persistent disk for the SQLite database. Use one of these instead:

| Option | Notes |
| --- | --- |
| **The admin laptop on the LAN** (recommended) | Lowest latency, works without internet. This is what the quick start does. |
| **Render / Railway / Fly.io** | Deploy the included `Dockerfile`, attach a persistent volume at `/app/data`, and set `ADMIN_PASSWORD` in the service's environment variables. HTTPS is provided by the platform. |
| **Any VPS** | `docker build -t voxgrid . && docker run -p 8080:8080 -v voxgrid-data:/app/data -e ADMIN_PASSWORD=… voxgrid`, behind a TLS reverse proxy (Caddy or nginx). |

Hosted on the internet, room laptops and the console connect from different networks, so set `ICE_SERVERS` with a TURN server (see [NETWORK.md](docs/NETWORK.md#6-using-it-over-the-internet-optional)). Otherwise audio uses the WebSocket fallback, which works but adds latency.

---

## Default URLs and where the passwords are

| What | URL |
| --- | --- |
| Admin console (on the admin laptop) | `http://localhost:8080/admin` |
| Admin console (other devices, after `npm run cert`) | `https://<lan-ip>:8443/admin` |
| Room join page | `http://<lan-ip>:8080/room` (also `/room/<slug>`, e.g. `/room/room-1`) |
| Magic link | `http://<lan-ip>:8080/room/join#magic=…` (created in the console) |
| Self-test | `http://<lan-ip>:8080/diagnostics` |
| Health check | `http://<lan-ip>:8080/healthz` |

`<lan-ip>` is auto-detected and printed in the startup banner. Override it with `PUBLIC_HOST` in `.env`.

**Room passwords:**
- On **first start**, VOXGRID creates Room 1–4 and prints their passwords **once** in the terminal banner.
- `npm run seed` resets the rooms to Room 1–4 and prints new passwords (stop the server first or restart it after).
- Passwords are stored only as argon2 hashes, so they can't be shown again. If you lose one, open **Rooms** (+ icon) → expand the room → **Rotate**, and the new password is shown once. **Magic link / QR** is usually faster than typing anyway.
- There is **no default admin password**. You create it on first launch, or set `ADMIN_PASSWORD` (see above).

---

## Running the event

| Task | How |
| --- | --- |
| Talk to selected rooms | Hold <kbd>Space</kbd> or the **PUSH TO TALK** button. <kbd>L</kbd> latches. |
| Pick rooms | Click nodes. <kbd>1</kbd>–<kbd>9</kbd> toggle rooms 1–9. <kbd>A</kbd> all, <kbd>N</kbd> none, <kbd>I</kbd> invert. Click a group chip to toggle a floor. |
| Scenes | **Save scene** stores the current selection. Recall with a click or <kbd>Shift</kbd>+<kbd>1…9</kbd>. |
| Play music | **Sources → System** (share a Chrome tab with "Share tab audio", or the entire screen with "Share system audio") or **Sources → Player** (drop files). |
| Soundboard | **Sources → Board**. **Edit** adds built-ins or uploads. |
| Announcement by voice synthesis | **Sources → TTS**. Type, pick a voice, then **Announce**. |
| Schedule something | Clock icon → **Schedule & countdown**. |
| Mute one room | Mute on its grid card, or the inspector (sliders icon on a node). |
| Check a room is alive | **Ping**, which plays a ding in that room only. **Identify** flashes its screen. |
| Something's wrong | <kbd>Esc</kbd> kills all audio. <kbd>M</kbd> mutes the master. |
| Emergency | Press and **hold** the red **ALL ROOMS** button for 1 s. Click again to end. |
| Cheat sheet | <kbd>?</kbd> |

---

## Setting up room laptops

1. Plug the headphone/aux output into the room's speaker system and set the laptop volume to ~80 %.
2. Open the room URL in Chrome or Edge. Join with the password or scan the **magic link QR** (inspector → **Link / QR**).
3. Tap **TAP TO ACTIVATE AUDIO**. The page goes fullscreen into the kiosk view.
4. If the speakers aren't on the default output, use the ⚙ diagnostics corner → **Output device** (click **Show device names** if the list shows "Output 1, 2…").
5. Power settings: plugged in, **never sleep** and **never turn off the display**. The page also requests a wake lock.
6. Optional, for fully unattended kiosks that survive a reboot without anyone tapping: create a shortcut that launches Chrome with autoplay allowed:
   ```text
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --autoplay-policy=no-user-gesture-required http://192.168.1.20:8080/room/room-1
   ```
   Put it in `shell:startup`. The saved session rejoins automatically. Exit kiosk mode with <kbd>Alt</kbd>+<kbd>F4</kbd>.

---

## Event day checklist

**The day before**
- [ ] Router or venue network confirmed **without client isolation** ([guide](docs/NETWORK.md#2-wi-fi-client--ap-isolation-the-1-venue-problem)). Admin laptop on **Ethernet** if possible.
- [ ] `npm install && npm run build` done on the admin laptop. Node.js allowed through Windows Firewall.
- [ ] Rooms created, renamed (e.g. "Lab 204"), grouped into floors, colours set. Scenes saved.
- [ ] Passwords noted, or magic-link QR codes printed for each room.
- [ ] Soundboard and scheduled announcements (lunch, judging, closing) entered. Countdown end time set.
- [ ] Every room laptop: `/diagnostics` all green (or understood), joined, output device chosen, power plan set to never sleep, laptop charger connected.

**Morning of**
- [ ] `npm start` on the admin laptop. Banner IP matches what room laptops use.
- [ ] Open the admin console, ENGAGE, and check mic levels (**Sources → Mic**).
- [ ] **System health:** every room green, transport `webrtc`, no "needs tap".
- [ ] **Ping** each room and walk the floors once. **Identify** any laptop you're unsure about.
- [ ] Push-to-talk test to **All floors**. Check the volume in the loudest and quietest rooms and adjust **trim**.
- [ ] Music test: share a tab and check ducking while talking.
- [ ] Practise the **emergency hold** once, so you know how it feels.
- [ ] Enable **Record broadcasts** if you want an archive.
- [ ] Keep the admin laptop **plugged in**, with sleep disabled. The console holds a wake lock, but don't close the lid.

**During**
- [ ] Watch the top bar for rooms online, and toasts for drops.
- [ ] If a room shows **needs tap**, someone taps its screen once.
- [ ] If a room crackles, raise its **Stability ⟷ latency** slider to 80–150 ms.

---

## Troubleshooting

| Symptom | Likely cause → fix |
| --- | --- |
| Room laptop can't open the room URL | Wrong IP, firewall, or **client isolation**. Ping the admin IP, allow Node.js in the firewall, use your own router. See [NETWORK.md](docs/NETWORK.md). |
| Banner shows a strange IP (`172.x`, `169.254.x`) | A VPN or virtual adapter was picked. Set `PUBLIC_HOST=<real-ip>` in `.env`. |
| Mic shows "denied" | Click the lock icon in the address bar → Microphone → Allow → **Retry**. |
| Mic shows "needs secure context" | You opened the console via an IP over HTTP. Use `http://localhost:8080/admin` on the admin laptop, or `npm run cert` and HTTPS. |
| Room node stays **connecting** | WebRTC is blocked. Within ~6 s it switches to WebSocket audio (`WS-OPUS` in the room corner). If it never connects, the room's control link is down; check the network. |
| Room shows **needs tap** in Health | The browser blocked autoplay after a reload. Tap the room screen, or use the kiosk shortcut with `--autoplay-policy=no-user-gesture-required`. |
| Audio choppy in one room | Weak Wi-Fi. Raise its jitter buffer, move closer to the AP or use 5 GHz, disable Wi-Fi power saving. |
| Echo or feedback | The admin laptop is playing the program out loud near the mic. Keep **Monitor** off and mute admin speakers. |
| "Share system audio" checkbox missing | macOS can only share **tab** audio. Play the music in a Chrome tab, or run the admin on Windows. |
| TTS voice differs between rooms | Each laptop speaks with its own installed voices (same name → same voice, otherwise same language). Install the same voice packs, or record a clip and use the soundboard. |
| Room was kicked to the login screen | Its password was rotated, the room was deleted, or the room was opened on another device. |
| Port 8080 already in use | Set `PORT=8090` in `.env`. |
| Forgot the admin password | Stop the server, delete `data/voxgrid.db` (this resets **everything**), start again. Or, if you have a second owner account, reset it from **Operators**. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Admin["Admin laptop (Chrome)"]
    UI["React console<br/>Zustand store"]
    ENG["Web Audio engine<br/>mixer · ducking · limiter<br/>per-room chains"]
    TX["AudioTransport<br/>(mesh: 1 RTCPeerConnection / room)"]
    UI <--> ENG --> TX
  end
  subgraph Server["Node server (same laptop)"]
    F["Fastify REST<br/>auth · rooms · schedule"]
    HUB["WebSocket hub<br/>signaling · presence · commands<br/>fallback audio relay"]
    DB[("SQLite")]
    SCH["Scheduler<br/>TTS / sounds / countdown"]
    F --- DB
    HUB --- DB
    SCH --> HUB
  end
  subgraph Rooms["Room laptops (any browser)"]
    R1["Room receiver<br/>kiosk · wake lock · local TTS"]
    R2["Room receiver"]
  end
  UI <-- "REST + WS control" --> F
  UI <-- "WS" --> HUB
  HUB <-- "WS control" --> R1
  HUB <-- "WS control" --> R2
  TX == "WebRTC Opus (UDP, peer-to-peer)" ==> R1
  TX == "WebRTC Opus" ==> R2
  TX -. "fallback: Opus/PCM frames over WS" .-> HUB -.-> R2
```

**Audio graph (admin):**

```mermaid
flowchart LR
  MIC[Mic] --> IG[Input gain] --> PTT[PTT gate] --> M
  IG --> OV[Emergency override]
  SYS[System / tab audio] --> SG[Gain] --> DUCK
  PL[Media player] --> FADE[Fade] --> PG[Gain] --> DUCK[Music duck] --> M
  FX[Soundboard] --> FG[Gain] --> M
  M[Master] --> LIM[Limiter] --> OUT[Master out]
  OUT --> S1[Room 1: select → trim → mute → delay] --> SUM1[Σ] --> D1[MediaStreamDestination → peer 1]
  OUT --> S2[Room n: …] --> SUMN[Σ] --> DN[… → peer n]
  OV --> SUM1
  OV --> SUMN
  T[Ping / test tone / click] --> SUM1
```

Each room has its own gain chain. Selecting, muting and trimming are parameter ramps (`setTargetAtTime`), so changes are instant and click-free, and **links stay open while a room is deselected**: toggling never renegotiates.

**Project layout**

```
shared/   zod schemas + types for every REST payload and WebSocket message (validated on both ends)
server/   Fastify app, WS hub, SQLite store, auth (argon2, JWT, lockout), scheduler, banner, scripts
web/      React app: /admin (console, audio engine, transport), /room (receiver), /diagnostics
e2e/      Playwright: admin + simulated rooms with fake audio devices
docs/     NETWORK.md, screenshots
```

The transport sits behind the `AudioTransport` interface (`web/src/transport/types.ts`). The mesh implementation (`mesh.ts`) can be swapped for an SFU (e.g. mediasoup: publish one track per room channel) without touching the engine or UI.

---

## Synchronisation: what to expect

- **Latency:** on a wired or good Wi-Fi LAN, voice reaches the rooms in about **60–120 ms**. That's roughly Opus framing (~27 ms), network (1–10 ms), the receiver jitter buffer (default 40 ms, adjustable) and audio output buffering (10–40 ms, depends on the laptop and OS). The console shows a per-room estimate. It's derived from measured RTT, the reported jitter-buffer delay and the codec overhead, but it doesn't include each laptop's sound-card buffer.
- **Room-to-room alignment:** rooms typically play **within a few tens of milliseconds** of each other. That's fine for separate rooms, because you never hear two of them at once. In a hallway where two rooms overlap, use **delay compensation** and the **calibration helper** (Settings → Delay calibration helper) to line them up by ear. Expect ±10–20 ms after tuning, not sample-accurate sync.
- **Clocks:** every client runs NTP-style ping/pong against the server, and the console also pings each room directly over the WebRTC data channel. That measures offset and RTT for display and diagnostics. WebRTC playout itself isn't time-stamped against a shared clock, which is why alignment is "tens of ms" rather than "single ms".
- **WebSocket fallback** adds about 40–100 ms (TCP and a larger jitter buffer). It's meant for robustness, not tight sync.

---

## Design decisions

These are documented here instead of asked about.

- **TTS is spoken on the room laptops.** Browsers don't expose `speechSynthesis` audio to Web Audio, so it can't be mixed into a stream. The console sends the text, each room speaks it locally (same voice by name, else same language, with an optional chime), and console music ducks while any room is speaking. Bonus: scheduled and countdown announcements work even when the console is closed.
- **Scheduled items run on the server.** They're delivered as room commands (TTS or sound). Items more than 5 minutes overdue (for example, the server was off) are skipped and logged instead of firing late.
- **Links to all online rooms stay open.** Selection is a gain ramp, not a connection. That costs a few kbps per idle room and makes toggles instant. The mesh is sized for **30+ rooms on a LAN**: each room costs one Opus encoder and ~130 kbps of uplink (about 4 Mbps for 30 rooms). For much larger deployments, swap in an SFU behind the same interface.
- **One device per room.** Opening a room on a second laptop signs the first one out (shown as a clear message). That avoids double playback.
- **Passwords are only stored as argon2 hashes.** They're shown once on creation or rotation. Magic links are one-time, hashed, revocable tokens. Rotating a password bumps a version embedded in room JWTs, which invalidates all existing room sessions and kicks the live one.
- **Sessions:** admin access tokens last 15 min, with rotating 30-day refresh tokens. Room tokens last 180 days (kiosks must survive reboots) but die on password rotation.
- **Emergency override** feeds the raw mic into every room channel after the mute stage, mutes music, and tells receivers to output at 100 % until the override ends. Receivers also clear it on their own if no console is on air any more.
- **Recording** captures the master program (what selected rooms hear, before per-room trims), as webm/opus.
- **Operators** can broadcast and change live controls (mute, trim, delay, volume, latency) on their allowed rooms. Room creation, passwords, groups and accounts are owner-only, and the server enforces every check.

---

## Configuration, scripts, tests

Copy `.env.example` to `.env` to change anything:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port (rooms, API, WS) |
| `HTTPS_PORT` | `8443` | HTTPS port, active when `certs/cert.pem` + `key.pem` exist |
| `HOST` | `0.0.0.0` | Bind address |
| `PUBLIC_HOST` | auto | IP or hostname printed in URLs and QR codes |
| `DATA_DIR` | `./data` | SQLite DB, uploads, recordings, JWT secret |
| `JWT_SECRET` | random, persisted | Override the signing secret |
| `ICE_SERVERS` | none | JSON array of STUN/TURN servers for internet use |
| `ADMIN_USERNAME` | `admin` | Username for the env-defined owner account |
| `ADMIN_PASSWORD` | none | Fixed owner password (min 8 chars); skips the setup screen |
| `LOG_LEVEL` | `info` | pino log level |

| Script | What it does |
| --- | --- |
| `npm run dev` | Server with hot reload + Vite dev server |
| `npm run build` | Build the frontend and bundle the server |
| `npm start` | Run the production server (serves the built frontend) |
| `npm run cert` | Create an HTTPS certificate for the LAN IP (mkcert or self-signed) |
| `npm run seed` | Reset to Room 1–4 and print new passwords once |
| `npm test` | Vitest unit tests (auth, lockout, JWT, rooms, magic links, schemas, hub relay and authorisation, scheduler, SDP, clock sync) |
| `npm run test:e2e` | Playwright (needs `npm run build` and `npx playwright install chromium`). It launches an admin and simulated rooms with fake audio devices and asserts audio levels for per-room routing, broadcast, mute, WebSocket fallback, password-rotation kick, magic links, scheduler, recording, refresh restore and server-restart rejoin. |
| `npm run typecheck` / `npm run lint` / `npm run format` | Strict TypeScript, ESLint, Prettier |

Logs are structured JSON (pino) in production and pretty-printed in dev. `GET /healthz` returns uptime, rooms online and consoles.

For debugging in DevTools: `window.__vx` (console controller and store) on the admin page, and `window.__vxReceiver` on room pages.

### Browser support

| | Admin console | Room receiver |
| --- | --- | --- |
| Chrome / Edge (desktop) | ✅ full | ✅ full |
| Firefox | ⚠ works; system-audio capture is limited | ✅ (output picker via `<audio>`; older versions use the PCM fallback) |
| Safari | ⚠ tab audio capture unavailable | ✅ basic (no output picker, no wake lock on older versions) |
