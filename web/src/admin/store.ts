import { create } from 'zustand';
import {
  DEFAULT_CONSOLE_STATE,
  DEFAULT_SETTINGS,
  type AuditEntry,
  type ConsoleInfo,
  type ConsoleState,
  type Countdown,
  type Group,
  type Presence,
  type Recording,
  type Room,
  type RoomStats,
  type Scene,
  type ScheduleItem,
  type Settings,
  type Sound,
  type User,
} from '@voxgrid/shared';
import type { SocketStatus } from '../lib/socket';
import type { LinkState, LinkStats } from '../transport/types';
import type { MicState, TalkState } from './audio/engine';

export type RoomStatus = 'offline' | 'connecting' | 'ready' | 'receiving';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

export type ModalKind =
  | null
  | 'room-editor'
  | 'groups'
  | 'schedule'
  | 'recordings'
  | 'audit'
  | 'health'
  | 'users'
  | 'settings'
  | 'shortcuts'
  | 'calibrate'
  | 'share';

export interface ConsoleStore {
  phase: 'loading' | 'setup' | 'login' | 'boot' | 'console';
  user: User | null;
  consoleId: string | null;
  socketStatus: SocketStatus;
  engaged: boolean;

  rooms: Room[];
  groups: Group[];
  scenes: Scene[];
  sounds: Sound[];
  schedule: ScheduleItem[];
  countdown: Countdown | null;
  settings: Settings;
  consoleState: ConsoleState;
  users: User[];
  recordings: Recording[];
  audit: AuditEntry[];

  presence: Record<number, Presence>;
  roomStats: Record<number, { stats: RoomStats; at: number }>;
  linkStates: Record<number, LinkState>;
  linkStats: Record<number, LinkStats>;
  consoles: ConsoleInfo[];
  speakingRooms: number[];
  selection: number[];

  // engine mirror
  micState: MicState;
  micError: string | null;
  micLabel: string | null;
  talk: TalkState;
  latch: boolean;
  systemActive: boolean;
  systemLabel: string | null;
  overrideActive: boolean;
  masterMuted: boolean;
  ducking: boolean;
  monitor: boolean;
  recording: boolean;
  inputDevices: MediaDeviceInfo[];

  // ui
  toasts: Toast[];
  modal: ModalKind;
  modalArg: number | null;
  inspectRoomId: number | null;
  remoteMode: boolean;

  set: (p: Partial<ConsoleStore>) => void;
}

export const useConsole = create<ConsoleStore>()((set) => ({
  phase: 'loading',
  user: null,
  consoleId: null,
  socketStatus: 'idle',
  engaged: false,
  rooms: [],
  groups: [],
  scenes: [],
  sounds: [],
  schedule: [],
  countdown: null,
  settings: DEFAULT_SETTINGS,
  consoleState: DEFAULT_CONSOLE_STATE,
  users: [],
  recordings: [],
  audit: [],
  presence: {},
  roomStats: {},
  linkStates: {},
  linkStats: {},
  consoles: [],
  speakingRooms: [],
  selection: [],
  micState: 'off',
  micError: null,
  micLabel: null,
  talk: 'off',
  latch: false,
  systemActive: false,
  systemLabel: null,
  overrideActive: false,
  masterMuted: false,
  ducking: false,
  monitor: false,
  recording: false,
  inputDevices: [],
  toasts: [],
  modal: null,
  modalArg: null,
  inspectRoomId: null,
  remoteMode: false,
  set: (p) => set(p),
}));

export function roomStatus(s: ConsoleStore, roomId: number): RoomStatus {
  const p = s.presence[roomId];
  if (!p?.online) return 'offline';
  const link = s.linkStates[roomId];
  const st = s.roomStats[roomId];
  const transportUp = link === 'connected' || link === 'fallback' || (st && st.stats.transport !== 'none');
  if (!transportUp) return 'connecting';
  if (st && st.stats.level > 0.004) return 'receiving';
  return 'ready';
}

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500): void {
  const id = ++toastId;
  useConsole.setState((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, text }] }));
  window.setTimeout(() => useConsole.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}
