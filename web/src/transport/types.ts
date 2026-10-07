import type { SignalPayload, TransportKind } from '@voxgrid/shared';

export type LinkState = 'connecting' | 'connected' | 'fallback' | 'failed' | 'closed';

export interface LinkStats {
  transport: TransportKind;
  state: LinkState;
  iceState: string;
  candidatePair: string | null;
  /** console↔room round trip (ms) */
  rttMs: number | null;
  /** room clock - console clock (ms), from direct pings */
  offsetMs: number | null;
  jitterMs: number | null;
  packetsLost: number | null;
  fractionLost: number | null;
  bitrateKbps: number | null;
}

/** One audio path from the console to one room. */
export interface AudioLink {
  readonly roomId: number;
  readonly state: LinkState;
  handleSignal(payload: SignalPayload): void;
  stats(): Promise<LinkStats>;
  /** force a fresh negotiation (e.g. room page reloaded) */
  restart(): void;
  close(): void;
}

/**
 * Transport abstraction. The mesh implementation opens one WebRTC peer per room; an SFU
 * (e.g. mediasoup) can implement the same interface by publishing one track per room.
 */
export interface AudioTransport {
  open(roomId: number, stream: MediaStream, tap: AudioNode): AudioLink;
  get(roomId: number): AudioLink | undefined;
  handleSignal(roomId: number, payload: SignalPayload): void;
  close(roomId: number): void;
  closeAll(): void;
}
