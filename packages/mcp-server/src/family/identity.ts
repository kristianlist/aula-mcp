/**
 * Who is asking. The chat forwards the signed-in person's own access token from
 * the identity provider; the provider's userinfo endpoint says whose it is.
 * Nothing the chat or the model writes can choose another person.
 */

import { createHash } from 'node:crypto';

export interface Person {
  /** Stable id at the identity provider. */
  sub: string;
  name: string;
}

export interface IdentityOptions {
  userinfoUrl: string;
  /** Only accept tokens issued to this OIDC client (the chat). */
  clientId?: string;
  /** Only accept members of this group. */
  group?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  /** Told why somebody was refused. Never gets the token or a name. */
  onRefused?: (reason: string) => void;
}

export type Identify = (request: Request) => Promise<Person | undefined>;

const CACHE_MS = 2 * 60 * 1000;
const CACHE_MAX = 200;

/** The token's own claims. Only read after the provider has accepted the token. */
function claims(token: string): Record<string, unknown> | undefined {
  try {
    const part = token.split('.')[1];
    return part ? JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) : undefined;
  } catch {
    return undefined;
  }
}

function issuedTo(token: string, clientId: string): boolean {
  const c = claims(token);
  if (!c) return false;
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud];
  return audience.includes(clientId) || c.azp === clientId || c.client_id === clientId;
}

export function createIdentify(options: IdentityOptions): Identify {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const cache = new Map<string, { person: Person; until: number }>();
  const refuse = (reason: string): undefined => {
    options.onRefused?.(reason);
    return undefined;
  };

  return async (request) => {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!token) return refuse('no_token');
    const key = createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.person;
    cache.delete(key);

    let info: Record<string, unknown>;
    try {
      const res = await doFetch(options.userinfoUrl, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return refuse(`provider_said_${res.status}`);
      info = (await res.json()) as Record<string, unknown>;
    } catch {
      return refuse('provider_unreachable');
    }
    if (typeof info.sub !== 'string' || !info.sub) return refuse('no_subject');
    if (options.clientId && !issuedTo(token, options.clientId)) return refuse('other_client');
    if (options.group && !(Array.isArray(info.groups) && info.groups.includes(options.group))) {
      return refuse('not_in_group');
    }
    const name = [info.given_name, info.name, info.preferred_username].find(
      (n): n is string => typeof n === 'string' && n.trim() !== '',
    );
    const person = { sub: info.sub, name: name?.trim() ?? 'dig' };
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { person, until: now() + CACHE_MS });
    return person;
  };
}
