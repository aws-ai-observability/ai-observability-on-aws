import {randomBytes, scryptSync, timingSafeEqual, createHash} from 'node:crypto';
import type {IncomingMessage, ServerResponse} from 'node:http';

export class Sessions {
  private salt = randomBytes(32);
  private hash: Buffer;
  private sessions = new Map<string, number>();
  private attempts: number[] = [];
  constructor(password: string) {
    if (password.length < 12 || password.length > 256) throw new Error('OPS_OPERATOR_PASSWORD must be 12–256 characters.');
    this.hash = scryptSync(password, this.salt, 32);
  }
  private key(token: string) {return createHash('sha256').update(token).digest('hex');}
  private token(req: IncomingMessage) {return req.headers.cookie?.split(';').find(item => item.trim().startsWith('ops_session='))?.trim().slice('ops_session='.length) ?? '';}
  authenticated(req: IncomingMessage) {
    const key = this.key(this.token(req));
    const expiry = this.sessions.get(key);
    if (!expiry || expiry <= Date.now()) {this.sessions.delete(key); return false;}
    return true;
  }
  identity(req: IncomingMessage) {return this.authenticated(req) ? this.key(this.token(req)) : undefined;}
  login(password: unknown, res: ServerResponse): 'ok' | 'denied' | 'limited' {
    this.attempts = this.attempts.filter(at => Date.now() - at < 60000);
    if (this.attempts.length >= 5) return 'limited';
    this.attempts.push(Date.now());
    if (typeof password !== 'string' || password.length > 256 || !timingSafeEqual(scryptSync(password, this.salt, 32), this.hash)) return 'denied';
    this.attempts = [];
    for (const [key, expiry] of this.sessions) if (expiry < Date.now()) this.sessions.delete(key);
    if (this.sessions.size >= 8) this.sessions.delete(this.sessions.keys().next().value!);
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(this.key(token), Date.now() + 3600000);
    res.setHeader('set-cookie', `ops_session=${token}; HttpOnly; SameSite=Strict; Path=/api/ops; Max-Age=3600`);
    return 'ok';
  }
  logout(req: IncomingMessage, res: ServerResponse) {
    this.sessions.delete(this.key(this.token(req)));
    res.setHeader('set-cookie', 'ops_session=; HttpOnly; SameSite=Strict; Path=/api/ops; Max-Age=0');
  }
}
