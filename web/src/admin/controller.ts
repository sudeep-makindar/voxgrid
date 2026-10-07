import {
  DEFAULT_CONSOLE_STATE,
  type AuditEntry,
  type AuthResponse,
  type ConsoleState,
  type Countdown,
  type Group,
  type Recording,
  type Room,
  type RoomCommand,
  type RoomPatch,
  type Scene,
  type ScheduleItem,
  type Settings,
  type Sound,
  type User,
} from '@voxgrid/shared';
import { api, adminSession, freshAccessToken, ApiError } from '../lib/api';
import { VoxSocket } from '../lib/socket';
import { MeshTransport } from '../transport/mesh';
import { AudioEngine, type SourceKey } from './audio/engine';
import { meters } from './audio/meters';
import { toast, useConsole, type ConsoleStore } from './store';
import { uiSound } from './uiSounds';

type Collection =
  | 'rooms'
  | 'groups'
  | 'scenes'
  | 'schedule'
  | 'sounds'
  | 'settings'
  | 'countdown'
  | 'recordings'
  | 'users'
  | 'audit';

const S = () => useConsole.getState();
const set = (p: Partial<ConsoleStore>) => useConsole.setState(p);

/**
 * The console brain: owns the control socket, the audio engine and the per-room transport links,
 * and mirrors everything into the zustand store for the UI.
 */
class ConsoleController {
  socket: VoxSocket | null = null;
  engine: AudioEngine | null = null;
  transport: MeshTransport | null = null;
  private iceServers: RTCIceServer[] = [];
  private saveTimer: number | undefined;
  private statsTimer: number | undefined;
  private onAirTimer: number | undefined;
  private lastOnAir = false;
  private lastOnAirKey = '';
  private recorder: MediaRecorder | null = null;
  private recordChunks: Blob[] = [];
  private recordStarted = 0;
  private recordStopTimer: number | undefined;
  private unsubSession: (() => void) | null = null;

  // ───────────────────────────── auth / lifecycle ─────────────────────────────

  async init(): Promise<void> {
    this.unsubSession ??= adminSession.subscribe((s) => {
      if (!s && S().phase !== 'login' && S().phase !== 'setup')
        this.toLogin('Session expired — please sign in again');
    });
    try {
      const st = await api<{ setupRequired: boolean }>('/api/status', { auth: 'none' });
      if (st.setupRequired) return set({ phase: 'setup' });
    } catch {
      set({ phase: 'login' });
      toast('Server unreachable. Is VOXGRID running?', 'error', 8000);
      return;
    }
    if (!adminSession.get()) return set({ phase: 'login' });
    try {
      const user = await api<User>('/api/me');
      set({ user });
      await this.afterAuth();
    } catch {
      set({ phase: 'login' });
    }
  }

  async setup(username: string, password: string): Promise<void> {
    const r = await api<AuthResponse>('/api/setup', { body: { username, password }, auth: 'none' });
    adminSession.set(r);
    set({ user: r.user });
    await this.afterAuth();
  }

  async login(username: string, password: string): Promise<void> {
    const r = await api<AuthResponse>('/api/auth/login', { body: { username, password }, auth: 'none' });
    adminSession.set(r);
    set({ user: r.user });
    await this.afterAuth();
  }

  async logout(): Promise<void> {
    const s = adminSession.get();
    if (s)
      await api('/api/auth/logout', { body: { refreshToken: s.refreshToken }, auth: 'none' }).catch(() => {});
    adminSession.set(null);
    this.teardown();
    set({ phase: 'login', user: null, engaged: false });
  }

  private toLogin(msg: string): void {
    this.teardown();
    set({ phase: 'login', engaged: false });
    toast(msg, 'warn');
  }

  private teardown(): void {
    clearInterval(this.statsTimer);
    this.transport?.closeAll();
    this.transport = null;
    this.socket?.destroy();
    this.socket = null;
    void this.engine?.close();
    this.engine = null;
  }

  private async afterAuth(): Promise<void> {
    await this.loadAll();
    this.connectSocket();
    set({ phase: S().engaged ? 'console' : 'boot' });
  }

  /** Must run inside a user gesture (boot sequence "ENGAGE"): creates the AudioContext. */
  async engage(): Promise<void> {
    if (this.engine) return;
    const engine = new AudioEngine();
    this.engine = engine;
    await engine.resume();
    engine.applySettings(S().settings);
    for (const [k, db] of Object.entries(S().consoleState.sourceGains))
      engine.setSourceGain(k as SourceKey, db);
    engine.setSourceGain('mic', S().consoleState.micGainDb);
    for (const k of ['mic', 'system', 'player', 'fx', 'master'] as const)
      meters.register(k, engine.analysers[k]);
    engine.subscribe(() => this.mirrorEngine());
    engine.player.addEventListener('play', () => this.scheduleOnAir());
    engine.player.addEventListener('pause', () => this.scheduleOnAir());

    this.transport = new MeshTransport(engine.ctx, this.socket!);
    this.transport.iceServers = this.iceServers;
    this.transport.onLinkState = (roomId, st) => set({ linkStates: { ...S().linkStates, [roomId]: st } });
    this.syncRooms();
    this.openAllLinks();
    this.statsTimer = window.setInterval(() => void this.pollStats(), 1000);

    set({ engaged: true, phase: 'console' });
    if (S().consoleState.micEnabled) await this.startMic();
    void this.refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.refreshDevices());
  }

  private mirrorEngine(): void {
    const e = this.engine;
    if (!e) return;
    set({
      micState: e.micState,
      micError: e.micError,
      micLabel: e.micLabel,
      talk: e.talk,
      systemActive: e.systemActive,
      systemLabel: e.systemLabel,
      overrideActive: e.overrideActive,
      masterMuted: e.masterMuted,
      ducking: e.ducking,
    });
    this.scheduleOnAir();
  }

  // ───────────────────────────── data ─────────────────────────────

  private async loadAll(): Promise<void> {
    const owner = S().user?.role === 'owner';
    const [
      rooms,
      groups,
      scenes,
      sounds,
      schedule,
      countdown,
      settings,
      consoleState,
      recordings,
      audit,
      users,
    ] = await Promise.all([
      api<Room[]>('/api/rooms'),
      api<Group[]>('/api/groups'),
      api<Scene[]>('/api/scenes'),
      api<Sound[]>('/api/sounds'),
      api<ScheduleItem[]>('/api/schedule'),
      api<Countdown>('/api/countdown'),
      api<Settings>('/api/settings'),
      api<ConsoleState>('/api/console-state').catch(() => DEFAULT_CONSOLE_STATE),
      api<Recording[]>('/api/recordings'),
      api<AuditEntry[]>('/api/audit?limit=200'),
      owner ? api<User[]>('/api/users') : Promise.resolve([] as User[]),
    ]);
    const roomIds = new Set(rooms.map((r) => r.id));
    set({
      rooms,
      groups,
      scenes,
      sounds,
      schedule,
      countdown,
      settings,
      consoleState,
      recordings,
      audit,
      users,
      selection: consoleState.selection.filter((id) => roomIds.has(id)),
    });
    this.applyTheme(settings);
  }

  async refetch(what: Collection): Promise<void> {
    try {
      switch (what) {
        case 'rooms': {
          // keep in-flight local edits so a refetch doesn't make a dragged slider jump back
          const rooms = (await api<Room[]>('/api/rooms')).map((r) => ({
            ...r,
            ...this.pendingRoomPatches.get(r.id)?.patch,
          }));
          const ids = new Set(rooms.map((r) => r.id));
          set({ rooms, selection: S().selection.filter((id) => ids.has(id)) });
          this.syncRooms();
          this.openAllLinks();
          break;
        }
        case 'groups':
          set({ groups: await api<Group[]>('/api/groups') });
          break;
        case 'scenes':
          set({ scenes: await api<Scene[]>('/api/scenes') });
          break;
        case 'sounds':
          set({ sounds: await api<Sound[]>('/api/sounds') });
          break;
        case 'schedule':
          set({ schedule: await api<ScheduleItem[]>('/api/schedule') });
          break;
        case 'countdown':
          set({ countdown: await api<Countdown>('/api/countdown') });
          break;
        case 'settings': {
          const settings = { ...(await api<Settings>('/api/settings')), ...this.pendingSettings };
          set({ settings });
          this.engine?.applySettings(settings);
          this.applyTheme(settings);
          break;
        }
        case 'recordings':
          set({ recordings: await api<Recording[]>('/api/recordings') });
          break;
        case 'audit':
          set({ audit: await api<AuditEntry[]>('/api/audit?limit=200') });
          break;
        case 'users':
          if (S().user?.role === 'owner') set({ users: await api<User[]>('/api/users') });
          break;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      console.warn('[voxgrid] refetch failed', what, err);
    }
  }

  applyTheme(s: Settings): void {
    const root = document.documentElement;
    root.dataset.theme = s.theme;
    root.style.setProperty('--accent', s.accent);
  }

  // ───────────────────────────── socket ─────────────────────────────

  private connectSocket(): void {
    if (this.socket) return;
    const socket = new VoxSocket({
      auth: async () => {
        const token = await freshAccessToken();
        return token ? { t: 'auth.admin', token } : null;
      },
      onFatal: (reason) => this.toLogin(reason),
    });
    this.socket = socket;
    socket.onStatus((socketStatus) => {
      set({ socketStatus });
      if (socketStatus === 'reconnecting') {
        // signaling is gone: links will be renegotiated on the next hello
        this.transport?.closeAll();
      }
    });
    socket.on('hello.admin', (m) => {
      this.iceServers = m.iceServers as RTCIceServer[];
      if (this.transport) this.transport.iceServers = this.iceServers;
      set({
        consoleId: m.consoleId,
        presence: Object.fromEntries(m.presence.map((p) => [p.roomId, p])),
        consoles: m.consoles,
      });
      this.transport?.closeAll();
      this.openAllLinks();
      void this.refetch('rooms');
    });
    socket.on('presence', ({ presence }) => {
      const prev = S().presence[presence.roomId];
      set({ presence: { ...S().presence, [presence.roomId]: presence } });
      if (presence.online) {
        if (!prev?.online || prev.since !== presence.since) this.openLink(presence.roomId);
      } else {
        this.transport?.close(presence.roomId);
        const rs = { ...S().roomStats };
        delete rs[presence.roomId];
        set({ roomStats: rs });
        if (prev?.online) this.onRoomDropped(presence.roomId);
      }
    });
    socket.on('signal.fromRoom', (m) => this.transport?.handleSignal(m.roomId, m.payload));
    socket.on('relay.pong', (m) => this.transport?.get(m.roomId)?.onPong(m.t0, m.t1));
    socket.on('room.stats', (m) => {
      set({ roomStats: { ...S().roomStats, [m.roomId]: { stats: m.stats, at: Date.now() } } });
      meters.setExternal(`rx:${m.roomId}`, m.stats.level);
    });
    socket.on('room.event', (m) => {
      const cur = new Set(S().speakingRooms);
      if (m.event === 'speaking') cur.add(m.roomId);
      else cur.delete(m.roomId);
      set({ speakingRooms: [...cur] });
      this.engine?.setExternalDuck(cur.size > 0);
    });
    socket.on('consoles', (m) => set({ consoles: m.consoles }));
    socket.on('changed', (m) => void this.refetch(m.what));
    socket.on('schedule.fired', (m) => {
      toast(`⏰ ${m.label} → ${m.roomIds.length} room${m.roomIds.length === 1 ? '' : 's'}`, 'info', 6000);
    });
    socket.start();
  }

  private onRoomDropped(roomId: number): void {
    const s = S();
    const room = s.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const broadcasting = this.lastOnAir && s.selection.includes(roomId);
    toast(
      `${room.name} went offline${broadcasting ? ' during a broadcast' : ''}`,
      broadcasting ? 'error' : 'warn',
      7000,
    );
    if (broadcasting && s.settings.offlineAlert) this.alertBeep();
  }

  /** Subtle local alert (admin speakers only — never into the rooms). */
  private alertBeep(): void {
    const ctx = this.engine?.ctx;
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(660, ctx.currentTime);
    o.frequency.setValueAtTime(440, ctx.currentTime + 0.15);
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.45);
  }

  // ───────────────────────────── links ─────────────────────────────

  private openAllLinks(): void {
    if (!this.engine || !this.transport || !this.socket?.isOpen) return;
    const ids = new Set(S().rooms.map((r) => r.id));
    for (const p of Object.values(S().presence))
      if (p.online && ids.has(p.roomId) && !this.transport.get(p.roomId)) this.openLink(p.roomId);
    for (const id of this.transport.ids()) if (!ids.has(id)) this.transport.close(id);
  }

  private openLink(roomId: number): void {
    if (!this.engine || !this.transport || !this.socket?.isOpen) return;
    if (!S().rooms.some((r) => r.id === roomId)) return;
    const ch = this.engine.ensureRoom(roomId);
    this.syncRooms();
    this.transport.open(roomId, ch.dest.stream, ch.sum);
    meters.register(`out:${roomId}`, ch.analyser);
  }

  /** Force a fresh WebRTC negotiation for one room (health panel "reconnect"). */
  reconnectRoom(roomId: number): void {
    this.transport?.get(roomId)?.restart();
  }

  private async pollStats(): Promise<void> {
    if (!this.transport) return;
    const out: ConsoleStore['linkStats'] = {};
    await Promise.all(
      this.transport.ids().map(async (id) => {
        const l = this.transport?.get(id);
        if (l) out[id] = await l.stats();
      }),
    );
    set({ linkStats: out });
  }

  // ───────────────────────────── selection ─────────────────────────────

  syncRooms(): void {
    if (!this.engine) return;
    const sel = new Set(S().selection);
    this.engine.updateRooms(
      S().rooms.map((r) => ({
        id: r.id,
        selected: sel.has(r.id),
        solo: r.solo,
        muted: r.muted,
        trimDb: r.trimDb,
        delayMs: r.delayMs,
      })),
    );
  }

  setSelection(ids: number[]): void {
    const valid = new Set(S().rooms.map((r) => r.id));
    const selection = [...new Set(ids)].filter((id) => valid.has(id));
    set({ selection });
    this.syncRooms();
    this.saveConsoleState({ selection });
    this.scheduleOnAir();
    uiSound('tick');
  }

  toggleRoom(id: number): void {
    const s = new Set(S().selection);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    this.setSelection([...s]);
  }

  selectAll(): void {
    this.setSelection(S().rooms.map((r) => r.id));
  }
  selectNone(): void {
    this.setSelection([]);
  }
  invertSelection(): void {
    const s = new Set(S().selection);
    this.setSelection(
      S()
        .rooms.filter((r) => !s.has(r.id))
        .map((r) => r.id),
    );
  }
  /** Selecting a group toggles all its rooms: if all are selected → deselect, else select all. */
  toggleGroup(groupId: number): void {
    const g = S().groups.find((x) => x.id === groupId);
    if (!g) return;
    const s = new Set(S().selection);
    const all = g.roomIds.length > 0 && g.roomIds.every((id) => s.has(id));
    for (const id of g.roomIds) {
      if (all) s.delete(id);
      else s.add(id);
    }
    this.setSelection([...s]);
  }
  applyScene(sceneId: number): void {
    const sc = S().scenes.find((x) => x.id === sceneId);
    if (sc) {
      this.setSelection(sc.roomIds);
      toast(`Scene: ${sc.name}`, 'info', 1800);
    }
  }
  async saveScene(name: string): Promise<void> {
    await api('/api/scenes', { body: { name, roomIds: S().selection } });
    toast(`Scene "${name}" saved`, 'success');
  }

  private saveConsoleState(p: Partial<ConsoleState>): void {
    set({ consoleState: { ...S().consoleState, ...p } });
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void api('/api/console-state', { method: 'PUT', body: S().consoleState }).catch(() => {});
    }, 400);
  }

  // ───────────────────────────── rooms ─────────────────────────────

  /** Optimistic room update (live controls must feel instant). */
  private pendingRoomPatches = new Map<number, { patch: RoomPatch; timer: number }>();

  /**
   * Optimistic room update: audio changes apply instantly, the network write is debounced so
   * dragging a slider doesn't send one request per pixel.
   */
  patchRoom(id: number, patch: RoomPatch): Promise<void> {
    set({ rooms: S().rooms.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
    this.syncRooms();
    const prev = this.pendingRoomPatches.get(id);
    clearTimeout(prev?.timer);
    const merged = { ...prev?.patch, ...patch };
    return new Promise((resolve) => {
      const timer = window.setTimeout(async () => {
        this.pendingRoomPatches.delete(id);
        try {
          await api(`/api/rooms/${id}`, { method: 'PATCH', body: merged });
        } catch (err) {
          toast((err as Error).message, 'error');
          void this.refetch('rooms');
        }
        resolve();
      }, 150);
      this.pendingRoomPatches.set(id, { patch: merged, timer });
    });
  }

  roomCommand(roomIds: number[], cmd: RoomCommand): void {
    this.socket?.send({ t: 'room.cmd', roomIds, cmd });
  }

  ping(roomId: number): void {
    void this.engine?.playToRoom(roomId, 'builtin:ding', -3);
    uiSound('tick');
  }

  testTone(roomId: number): boolean {
    return this.engine?.toggleTestTone(roomId) ?? false;
  }

  /** Calibration: clicks every second into the given rooms, scheduled on the same audio clock. */
  calibrationClicks(roomIds: number[], count = 8): void {
    const e = this.engine;
    if (!e) return;
    const t0 = e.ctx.currentTime + 0.2;
    for (let i = 0; i < count; i++)
      for (const id of roomIds) void e.playToRoom(id, 'builtin:click', 0, t0 + i);
  }

  /** Rooms that will actually hear the program right now. */
  audibleRooms(): number[] {
    const s = S();
    const sel = new Set(s.selection);
    const anySolo = s.rooms.some((r) => r.solo && sel.has(r.id));
    return s.rooms.filter((r) => sel.has(r.id) && !r.muted && (!anySolo || r.solo)).map((r) => r.id);
  }

  // ───────────────────────────── sources ─────────────────────────────

  async startMic(): Promise<void> {
    const cs = S().consoleState;
    await this.engine?.startMic({ deviceId: cs.micDeviceId, ...cs.micProcessing });
    this.saveConsoleState({ micEnabled: this.engine?.hasMic ?? false });
    void this.refreshDevices();
  }

  stopMic(): void {
    this.engine?.stopMic();
    this.saveConsoleState({ micEnabled: false });
  }

  async setMicDevice(deviceId: string | null): Promise<void> {
    this.saveConsoleState({ micDeviceId: deviceId });
    await this.startMic();
  }

  async setMicProcessing(p: Partial<ConsoleState['micProcessing']>): Promise<void> {
    this.saveConsoleState({ micProcessing: { ...S().consoleState.micProcessing, ...p } });
    if (this.engine?.hasMic) await this.startMic();
  }

  setSourceGain(key: SourceKey, db: number): void {
    this.engine?.setSourceGain(key, db);
    if (key === 'mic') this.saveConsoleState({ micGainDb: db });
    else this.saveConsoleState({ sourceGains: { ...S().consoleState.sourceGains, [key]: db } });
  }

  private async refreshDevices(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      set({ inputDevices: all.filter((d) => d.kind === 'audioinput') });
    } catch {
      /* no permission */
    }
  }

  talk(on: boolean): void {
    if (!this.engine) return;
    if (on && !this.engine.hasMic) {
      toast(S().micError ?? 'No microphone — enable the mic first', 'warn');
      return;
    }
    this.engine.setTalk(on);
    if (!on) set({ latch: false });
    uiSound(on ? 'on' : 'off');
  }

  toggleLatch(): void {
    const latch = !S().latch;
    set({ latch });
    this.talk(latch);
  }

  emergency(on: boolean): void {
    if (!this.engine) return;
    if (on && !this.engine.hasMic) {
      toast('Emergency override needs the microphone', 'error');
      return;
    }
    this.engine.setOverride(on);
    this.roomCommand(
      S().rooms.map((r) => r.id),
      { k: 'emergency', on },
    );
    if (on) {
      this.socket?.send({
        t: 'console.onAir',
        onAir: true,
        roomIds: S().rooms.map((r) => r.id),
        sources: ['emergency-mic'],
        emergency: true,
      });
      toast('EMERGENCY OVERRIDE — mic live in ALL rooms', 'error', 3000);
    }
  }

  async startSystemAudio(): Promise<void> {
    try {
      await this.engine?.startSystemAudio();
      toast('System audio connected', 'success');
    } catch (err) {
      const e = err as Error;
      if (e.name === 'NotAllowedError') toast('Sharing was cancelled', 'warn');
      else toast(e.message, 'error', 7000);
    }
  }

  stopSystemAudio(): void {
    this.engine?.stopSystemAudio();
  }

  async playSound(s: Sound): Promise<void> {
    try {
      await this.engine?.playFx(s.source, s.gainDb);
    } catch (err) {
      toast(`Couldn't play ${s.label}: ${(err as Error).message}`, 'error');
    }
  }

  /** TTS is spoken by the room laptops themselves (see README: browsers can't capture speechSynthesis). */
  speak(
    text: string,
    opts: { voice?: string; lang?: string; rate?: number; pitch?: number; chime?: boolean },
  ): number {
    const targets = this.audibleRooms();
    if (!targets.length) {
      toast('Select at least one (unmuted) room first', 'warn');
      return 0;
    }
    const id = Math.random().toString(36).slice(2, 10);
    this.roomCommand(targets, { k: 'tts', id, text, ...opts });
    toast(`Announcement sent to ${targets.length} room${targets.length === 1 ? '' : 's'}`, 'success', 2500);
    return targets.length;
  }

  killAll(): void {
    this.engine?.killAll();
    set({ latch: false });
    this.roomCommand(
      S().rooms.map((r) => r.id),
      { k: 'stopLocal' },
    );
    toast('All audio stopped', 'warn', 2000);
  }

  toggleMasterMute(): void {
    if (!this.engine) return;
    this.engine.setMasterMute(!this.engine.masterMuted);
    toast(
      this.engine.masterMuted ? 'Master muted (M)' : 'Master unmuted',
      this.engine.masterMuted ? 'warn' : 'info',
      1500,
    );
  }

  setMonitor(on: boolean): void {
    this.engine?.setMonitor(on);
    set({ monitor: on });
  }

  private pendingSettings: Partial<Settings> = {};
  private settingsTimer: number | undefined;

  updateSettings(p: Partial<Settings>): Promise<void> {
    const settings = { ...S().settings, ...p };
    set({ settings });
    this.engine?.applySettings(settings);
    this.applyTheme(settings);
    if (S().user?.role !== 'owner') return Promise.resolve();
    this.pendingSettings = { ...this.pendingSettings, ...p };
    clearTimeout(this.settingsTimer);
    return new Promise((resolve) => {
      this.settingsTimer = window.setTimeout(async () => {
        const body = this.pendingSettings;
        this.pendingSettings = {};
        try {
          await api('/api/settings', { method: 'PUT', body });
        } catch (err) {
          toast((err as Error).message, 'error');
        }
        resolve();
      }, 200);
    });
  }

  // ───────────────────────────── on-air + recording ─────────────────────────────

  private scheduleOnAir(): void {
    clearTimeout(this.onAirTimer);
    this.onAirTimer = window.setTimeout(() => this.updateOnAir(), 250);
  }

  private updateOnAir(): void {
    const e = this.engine;
    if (!e) return;
    const sources = e.activeSources();
    const rooms = e.overrideActive ? S().rooms.map((r) => r.id) : this.audibleRooms();
    const onAir = sources.length > 0 && rooms.length > 0;
    const key = `${onAir}|${rooms.join(',')}|${sources.join(',')}`;
    if (key !== this.lastOnAirKey && (onAir || this.lastOnAir)) {
      this.socket?.send({ t: 'console.onAir', onAir, roomIds: rooms, sources, emergency: e.overrideActive });
    }
    this.lastOnAirKey = key;
    this.lastOnAir = onAir;
    this.updateRecording(onAir, rooms);
  }

  private updateRecording(onAir: boolean, rooms: number[]): void {
    if (!S().settings.recordBroadcasts || !this.engine || typeof MediaRecorder === 'undefined') {
      if (this.recorder) this.stopRecording(rooms);
      return;
    }
    if (onAir) {
      clearTimeout(this.recordStopTimer);
      this.recordStopTimer = undefined;
      if (!this.recorder) this.startRecording();
    } else if (this.recorder && !this.recordStopTimer) {
      // grace period so short pauses between talk-overs stay in one file
      this.recordStopTimer = window.setTimeout(() => this.stopRecording(rooms), 4000);
    }
  }

  private startRecording(): void {
    const stream = this.engine!.recordDest.stream;
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) =>
      MediaRecorder.isTypeSupported(m),
    );
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
    this.recordChunks = [];
    this.recordStarted = Date.now();
    rec.ondataavailable = (ev) => ev.data.size && this.recordChunks.push(ev.data);
    rec.start(1000);
    this.recorder = rec;
    set({ recording: true });
  }

  private stopRecording(rooms: number[]): void {
    const rec = this.recorder;
    if (!rec) return;
    this.recorder = null;
    this.recordStopTimer = undefined;
    const started = this.recordStarted;
    rec.onstop = () => {
      const blob = new Blob(this.recordChunks, { type: 'audio/webm' });
      this.recordChunks = [];
      set({ recording: false });
      const durationMs = Date.now() - started;
      if (blob.size < 2000) return;
      void api(`/api/recordings?startedAt=${started}&durationMs=${durationMs}&rooms=${rooms.join(',')}`, {
        method: 'POST',
        raw: blob,
        contentType: 'audio/webm',
      })
        .then(() => toast('Broadcast recording saved', 'success', 2500))
        .catch((err) => toast(`Recording upload failed: ${(err as Error).message}`, 'error'));
    };
    rec.stop();
  }
}

export const consoleCtl = new ConsoleController();

// Debug handle for DevTools and the Playwright smoke test.
(window as unknown as { __vx: unknown }).__vx = { ctl: consoleCtl, store: useConsole };
