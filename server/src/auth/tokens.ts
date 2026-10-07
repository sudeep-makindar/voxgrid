import { SignJWT, jwtVerify } from 'jose';
import { ACCESS_TOKEN_TTL_S, ROOM_TOKEN_TTL_S, type Role } from '@voxgrid/shared';

export interface AdminClaims {
  kind: 'admin';
  uid: number;
  username: string;
  role: Role;
}
export interface RoomClaims {
  kind: 'room';
  roomId: number;
  /** room password version: rotating the password invalidates every issued room token */
  pv: number;
}

const ISSUER = 'voxgrid';

export class TokenService {
  constructor(private readonly secret: Uint8Array) {}

  signAdmin(c: Omit<AdminClaims, 'kind'>): Promise<string> {
    return new SignJWT({ kind: 'admin', uid: c.uid, username: c.username, role: c.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_S}s`)
      .sign(this.secret);
  }

  signRoom(c: Omit<RoomClaims, 'kind'>): Promise<string> {
    return new SignJWT({ kind: 'room', roomId: c.roomId, pv: c.pv })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ROOM_TOKEN_TTL_S}s`)
      .sign(this.secret);
  }

  async verifyAdmin(token: string): Promise<AdminClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: ISSUER, algorithms: ['HS256'] });
      if (payload.kind !== 'admin' || typeof payload.uid !== 'number') return null;
      return {
        kind: 'admin',
        uid: payload.uid,
        username: String(payload.username),
        role: payload.role as Role,
      };
    } catch {
      return null;
    }
  }

  async verifyRoom(token: string): Promise<RoomClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: ISSUER, algorithms: ['HS256'] });
      if (payload.kind !== 'room' || typeof payload.roomId !== 'number' || typeof payload.pv !== 'number')
        return null;
      return { kind: 'room', roomId: payload.roomId, pv: payload.pv };
    } catch {
      return null;
    }
  }
}
