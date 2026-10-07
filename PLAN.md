# VOXGRID — Build Plan

VOXGRID turns one admin laptop into a live multi-room PA and music broadcast system over a LAN.
Room laptops open a web page, join their room, and play what they receive through the aux output.

## Architecture at a glance

```
shared/   zod schemas + TS types for every WS message and REST payload, constants
server/   Fastify (HTTP + optional HTTPS listener), ws hub (auth, presence, signaling relay,
          binary audio relay for fallback), SQLite (better-sqlite3), argon2, JWT, pino,
          scheduler (server-driven TTS / clip announcements), banner + QR
web/      React + Vite + Tailwind + Framer Motion + Zustand
          /admin       mission-control console (audio engine + transport live here)
          /room        receiver kiosk
          /diagnostics self-test
e2e/      Playwright smoke test (admin + 2 fake rooms, fake audio device)
```

### Audio path

```
mic ─► inputGain ─► pttGate ─┐
system audio ─► gain ─► duck ─┤
media player ─► gain ─► duck ─┼─► master ─► limiter ─► masterOut ─┬─► room[i].select ─► trim ─► mute ─► delay ─► sum ─► MediaStreamDestination ─► transport(room i)
soundboard ─► gain ───────────┘                                    │                                         ▲
                                       mic ─► overrideGain ────────┼─────────────────────────────────────────┘ (emergency: bypasses select/mute)
                                       room-only (tone/ping/click) ───────────────────────────────────────────┘
```

* Each room has its own gain chain, so toggles/mutes are per room and click-free (`setTargetAtTime`).
* The console keeps a link to **every online room** it may broadcast to; selecting a room only ramps
  its gain. That makes toggles instant (no renegotiation). Links are idle-cheap (Opus DTX-ish silence).

### Transport

`AudioTransport` interface → `RoomLink` per room:
1. WebRTC (Opus 48k stereo, 128 kbps, FEC). Admin is the offerer. Signaling through the WS hub.
   The hub rewrites Chrome mDNS (`*.local`) host candidates to the IP it observed for that socket,
   so LANs that block multicast still connect.
2. If not `connected` within ~6 s → WS fallback: AudioWorklet capture → WebCodecs `AudioEncoder`
   (Opus) → binary WS frames → hub → room `AudioDecoder` → playout worklet. PCM16 (24 kHz mono)
   if WebCodecs is missing. The room shows which transport is active in diagnostics.

### Sync

* Every client runs NTP-style ping/pong against the server (offset + RTT, best-of-N by min RTT).
* Console ↔ room direct ping over the WebRTC data channel (or relayed WS) gives per-room RTT;
  displayed delay = RTT/2 + room-reported jitter-buffer delay + delay compensation.
* Per-room `DelayNode` for alignment + click calibration helper.

### TTS decision

Browsers do not expose `speechSynthesis` audio to Web Audio, so it cannot be mixed into the stream.
VOXGRID sends the text to the selected rooms and each room laptop speaks it locally (same voice
picked by name/lang), while the console ducks music for the duration. Scheduled TTS and countdown
announcements are executed by the **server**, so they fire even if the admin tab is closed.

## Phases

1. **Foundation** — monorepo, server, DB schema, auth (setup/login/refresh), room CRUD,
   password generation/rotation, shared types, unit tests.
2. **Signaling + transport** — WS hub, WebRTC admin→room audio, mic test, per-room toggle,
   reconnect, clock sync.
3. **Audio engine** — full mixer graph, mic, system audio, ducking, limiter, per-room gain, meters, PTT.
4. **Admin UI** — futuristic dashboard, orbital view, core orb, scenes, per-room controls, shortcuts.
5. **Extra sources** — media player, soundboard, TTS, scheduler, countdown, recording.
6. **Room client polish** — kiosk, wake lock, autoplay unlock, sink selection, diagnostics, magic links/QR.
7. **Resilience** — WS audio fallback, health panel, diagnostics page, audit log, operator roles.
8. **Finishing** — polish, responsive/remote layout, tests (Vitest + Playwright), docs, checklist.

Each phase: typecheck, tests, run, commit.
