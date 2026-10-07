# VOXGRID network guide

VOXGRID is designed for a **single local network**: one admin laptop runs the server, every room laptop opens a web page on it. This guide covers what has to be true about that network, how to fix the usual venue problems, and how to test before the event.

---

## 1. What talks to what

| Traffic | From → To | Protocol / port | Notes |
| --- | --- | --- | --- |
| Web pages, REST API | every device → admin laptop | TCP **8080** (HTTP), **8443** (HTTPS, optional) | `PORT` / `HTTPS_PORT` in `.env` |
| Control channel (signaling, stats, commands) | every device → admin laptop | WebSocket on the same port (`/ws`) | |
| Audio (primary) | admin laptop ↔ each room laptop | **WebRTC / UDP**, random high ports (≈ 49152–65535) | peer-to-peer, never via the server |
| Audio (fallback) | admin → server → room | WebSocket over TCP 8080 | used automatically if WebRTC can't connect within ~6 s |

So the minimum requirement is: **room laptops can reach the admin laptop on TCP 8080**. If UDP also works between them you get WebRTC (lowest latency); if not, VOXGRID silently falls back to WebSocket audio and the room's diagnostics corner shows `WS-OPUS` or `WS-PCM` instead of `WEBRTC`.

---

## 2. Wi-Fi client / AP isolation (the #1 venue problem)

Many campus, hotel and "guest" Wi-Fi networks enable **client isolation** (also called AP isolation, station isolation, "public network" mode). Devices get internet access but **cannot talk to each other** — not even TCP. Symptoms:

* the room laptop can't open `http://<admin-ip>:8080/room` at all (times out), while internet works fine;
* `ping <admin-ip>` from a room laptop fails.

Fixes, best first:

1. **Bring your own router / access point.** A cheap travel router (e.g. GL.iNet) or any home Wi-Fi router, no internet needed. Connect the admin laptop by **Ethernet** to it and the room laptops by Wi-Fi or Ethernet. This is the most reliable setup by far.
2. Ask the venue IT to put your devices on a VLAN/SSID **without client isolation** (sometimes called the "staff" or "AV" network).
3. Use **Ethernet** for room laptops where classroom ports are on the same subnet.
4. A phone hotspot works for 2–5 rooms in a pinch (most hotspots don't isolate clients), but range and capacity are limited.

Multicast is often blocked even when unicast works. Chrome hides local IPs behind random `*.local` (mDNS) names in WebRTC; if multicast is blocked those names can't be resolved. VOXGRID handles this: the server rewrites each `*.local` candidate to the IP address it sees for that device, so WebRTC still connects.

---

## 3. Windows Defender Firewall prompts

The first time `npm start` (or `npm run dev`) runs, Windows shows **"Windows Defender Firewall has blocked some features of Node.js"**.

* Tick **Private networks** (and **Public networks** if the venue Wi-Fi is classified as public — check under *Settings → Network & Internet → Wi-Fi → (network) → Network profile type*).
* Click **Allow access**.

If you dismissed the prompt, open *Windows Security → Firewall & network protection → Allow an app through firewall → Change settings*, find **Node.js JavaScript Runtime**, and tick both boxes. Or from an **administrator** PowerShell:

```powershell
New-NetFirewallRule -DisplayName "VOXGRID HTTP" -Direction Inbound -Protocol TCP -LocalPort 8080,8443 -Action Allow
New-NetFirewallRule -DisplayName "VOXGRID WebRTC (Node)" -Direction Inbound -Program (Get-Command node).Source -Action Allow
```

Room laptops only make outgoing connections plus WebRTC (handled by the browser, which normally already has firewall permission), so they rarely need changes. If a room laptop shows `WS-…` transport while others show `WEBRTC`, its firewall or a VPN is blocking UDP — the fallback keeps it working.

**Set the network profile to Private** on the admin laptop when possible; Windows blocks more on "Public" networks.

macOS: allow incoming connections for `node` when prompted (System Settings → Network → Firewall → Options).
Linux: `sudo ufw allow 8080,8443/tcp` if ufw is enabled.

---

## 4. Ethernet vs Wi-Fi

| | Ethernet | Wi-Fi |
| --- | --- | --- |
| Latency | ~1 ms, stable | 2–30 ms, spiky under load |
| Packet loss | ~0 % | 0–3 %, bursts when crowded (a hackathon with 300 laptops *is* crowded) |
| Recommended for | **the admin laptop**, room laptops near a port | room laptops |

* Put the **admin laptop on Ethernet** whenever you can: it sends one stream per room, so its uplink carries `rooms × ~130 kbps` (30 rooms ≈ 4 Mbps — trivial for Ethernet, noticeable on a busy 2.4 GHz channel).
* Prefer **5 GHz** Wi-Fi for room laptops.
* Opus in-band FEC hides occasional loss; raise a room's **Stability ⟷ latency** slider (inspector) to 80–150 ms if it crackles.
* Disable laptop **Wi-Fi power saving** on room laptops (Windows: *Device Manager → network adapter → Power Management → uncheck "Allow the computer to turn off this device"*; power plan "High performance" / "Best performance" while plugged in).

---

## 5. HTTPS and the microphone

Browsers only allow microphone capture in a **secure context**:

* `http://localhost:8080/admin` **on the admin laptop itself** counts as secure → this is the default and needs nothing.
* To run the console from another device (phone/tablet as a remote, or a different laptop), run `npm run cert`, restart, and open `https://<admin-ip>:8443/admin`.
  * With [mkcert](https://github.com/FiloSottile/mkcert) installed the certificate is trusted on that machine; on other devices you'll see a warning once → *Advanced → Proceed*.
  * Re-run `npm run cert` if the admin laptop's IP changes.

Room pages don't need a microphone, so they work over plain `http://`.

---

## 6. Using it over the internet (optional)

Set `ICE_SERVERS` in `.env` with STUN/TURN servers, expose the server port (reverse proxy with TLS, or a tunnel), and keep the WebSocket fallback in mind for restrictive networks:

```env
ICE_SERVERS=[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"user","credential":"pass"}]
```

A TURN server (e.g. coturn) is needed when both sides are behind symmetric NATs.

---

## 7. How to test the setup (do this the day before)

1. Start the server on the admin laptop (`npm start`). Note the **room URL** printed in the banner (e.g. `http://192.168.8.20:8080/room`).
2. On each room laptop open **`http://<admin-ip>:8080/diagnostics`** → *Run all checks*. Every check explains its fix. "Server reachable" and "WebSocket control link" must pass.
3. Join each room (password or QR magic link). In the admin console the room node turns green (`live-ready`) and shows a latency in ms.
4. Click **Ping** on each room — you should hear a ding *only* in that room. Use **Identify** to flash the room screen if you're not sure which laptop is which.
5. Open **System health** (activity icon): every row should be green with transport `webrtc`, RTT < 20 ms on Ethernet / < 60 ms on Wi-Fi, loss < 1 %.
6. Walk around while talking with push-to-talk; listen for dropouts. Raise the jitter buffer on rooms that crackle.
7. Pull the network cable of one room laptop for 10 s and plug it back: it must come back by itself within a few seconds (the admin console shows a toast when it drops).

Command-line checks if something fails:

```powershell
ipconfig                         # admin laptop IP (IPv4 Address of the active adapter)
ping 192.168.8.20                # from a room laptop
curl http://192.168.8.20:8080/healthz
Test-NetConnection 192.168.8.20 -Port 8080   # PowerShell
```

If the banner shows the wrong IP (e.g. a VPN or virtual adapter), set `PUBLIC_HOST=192.168.x.y` in `.env`.
