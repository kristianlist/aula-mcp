import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AulaHttpClient, AulaTokens, Logger } from '@aula-mcp/aula-auth';
import { createFamilyApp } from './app.ts';
import { createIdentify } from './identity.ts';
import { People } from './people.ts';
import { findCallback } from './sign-in.ts';
import { news, timetable } from './summaries.ts';
import { MAX_ATTEMPTS, TICKET_MINUTES, Tickets } from './tickets.ts';

const URL_ = 'https://aula.example.dk';
const KEY = 'ab'.repeat(32);
let dir: string;
let oldKey: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'family-'));
  oldKey = process.env.AULA_MCP_KEY;
  process.env.AULA_MCP_KEY = KEY;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (oldKey === undefined) delete process.env.AULA_MCP_KEY;
  else process.env.AULA_MCP_KEY = oldKey;
});

const tokens = (who: string, expiresIn = 3600): AulaTokens => {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: `AT-${who}`,
    refresh_token: `RT-${who}`,
    token_type: 'Bearer',
    expires_in: expiresIn,
    expires_at: now + expiresIn,
    obtained_at: now,
  };
};
const record = (who: string, expiresIn?: number) => ({
  version: 1 as const,
  username: `mitid-${who}`,
  tokens: tokens(who, expiresIn),
  saved_at: 0,
});

/** An Aula with two parents. What it answers follows the access token only. */
function fakeAula(refresh = 200) {
  const seen: string[] = [];
  const http = {
    seen,
    async request(url: string, options: { method?: string; body?: unknown } = {}) {
      const reply = (status: number, data: unknown) => ({
        status,
        headers: new Headers(),
        body: typeof data === 'string' ? data : JSON.stringify({ status: { code: 0 }, data }),
        url,
      });
      const u = new URL(url);
      if (u.hostname === 'login.aula.dk') {
        const body = new URLSearchParams(String(options.body));
        if (body.get('grant_type') === 'authorization_code') {
          seen.push(`code:${body.get('code')}:${body.get('code_verifier')?.length}`);
          const t = tokens('far');
          return reply(200, JSON.stringify({ ...t }));
        }
        return refresh === 200
          ? reply(200, JSON.stringify({ ...tokens('far') }))
          : reply(refresh, 'secret-looking body');
      }
      const who = u.searchParams.get('access_token')?.replace('AT-', '');
      const method = u.searchParams.get('method');
      seen.push(`${who}:${method}`);
      const children =
        who === 'far' ? [{ id: 11, name: 'Anton Test' }] : [{ id: 12, name: 'Freja Test' }];
      const at = new Date(Date.now() - 3_600_000).toISOString();
      if (method === 'profiles.getProfilesByLogin') {
        return reply(200, { profiles: [{ displayName: who, children }] });
      }
      if (method === 'profiles.getProfileContext') {
        return reply(200, { userId: `u-${who}`, institutionProfile: {}, institutions: [] });
      }
      if (method === 'messaging.getThreads') {
        return reply(200, {
          threads: [
            { id: 1, read: true, subject: `Til ${who}`, lastMessage: { sendDateTime: at } },
          ],
        });
      }
      if (method === 'messaging.getMessagesForThread') {
        return reply(200, {
          subject: `Til ${who}`,
          messages: [
            {
              text: { html: `<p>Kun for ${who}</p>` },
              sender: { fullName: 'Mette Testlærer' },
              sendDateTime: at,
            },
          ],
        });
      }
      return reply(500, 'nope');
    },
  };
  return http as typeof http & AulaHttpClient;
}

/** The identity provider: the token `chat-far` belongs to far, and so on. */
const provider = async (_url: string, init: RequestInit) => {
  const token = new Headers(init.headers).get('authorization')?.slice(7) ?? '';
  const who = /^chat-(far|mor)$/.exec(token)?.[1];
  return who
    ? Response.json({ sub: `sub-${who}`, name: who === 'far' ? 'Far' : 'Mor', groups: ['chat'] })
    : new Response('no', { status: 401 });
};

function start(options: { http?: AulaHttpClient; logger?: Logger; now?: () => number } = {}) {
  const expired: string[] = [];
  const family = createFamilyApp({
    dir,
    publicUrl: URL_,
    userinfoUrl: 'https://id.example.dk/userinfo',
    fetch: provider,
    browserLogin: true,
    http: options.http ?? fakeAula(),
    onExpired: (name) => expired.push(name),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const rpc = async (token: string, method: string, params: unknown = {}, session?: string) => {
    const res = await family.app.request(`${URL_}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return res;
  };
  const open = async (token: string) => {
    const res = await rpc(token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    });
    return res.headers.get('mcp-session-id') ?? '';
  };
  const call = async (token: string, name: string, args: unknown = {}) => {
    const session = await open(token);
    const res = await rpc(token, 'tools/call', { name, arguments: args }, session);
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return JSON.parse(body.result.content[0]?.text ?? '{}');
  };
  const page = (path: string, init: RequestInit = {}) =>
    family.app.request(`${URL_}${path}`, {
      ...init,
      headers: { origin: URL_, 'content-type': 'application/json', ...init.headers },
    });
  return { ...family, rpc, open, call, page, expired };
}
const person = (who: string) => ({ sub: `sub-${who}`, name: who });

describe('two people', () => {
  test('each reads their own Aula and nothing of the other', async () => {
    const http = fakeAula();
    const f = start({ http });
    await f.people.member(person('far')).store.save(record('far'));
    await f.people.member(person('mor')).store.save(record('mor'));
    const [far, mor] = await Promise.all([
      f.call('chat-far', 'Read_Aula_messages', { Days: 7 }),
      f.call('chat-mor', 'Read_Aula_messages', { Days: 7 }),
    ]);
    expect(far.items.map((i: { text: string }) => i.text)).toEqual(['Kun for far']);
    expect(mor.items.map((i: { text: string }) => i.text)).toEqual(['Kun for mor']);
    expect(far.children_on_this_login).toEqual(['Anton Test']);
    expect(mor.children_on_this_login).toEqual(['Freja Test']);
    await f.close();
  });

  test('a session cannot be used by somebody else', async () => {
    const f = start();
    const session = await f.open('chat-far');
    expect((await f.rpc('chat-far', 'tools/list', {}, session)).status).toBe(200);
    expect((await f.rpc('chat-mor', 'tools/list', {}, session)).status).toBe(404);
    await f.close();
  });

  test('without a valid token nobody gets in', async () => {
    const f = start();
    expect((await f.rpc('', 'initialize')).status).toBe(401);
    expect((await f.rpc('chat-ukendt', 'initialize')).status).toBe(401);
    await f.close();
  });

  test('signing one out leaves the other signed in', async () => {
    const f = start();
    await f.people.member(person('far')).store.save(record('far'));
    await f.people.member(person('mor')).store.save(record('mor'));
    const { link } = await f.call('chat-far', 'Check_Aula_login');
    const path = new URL(link).pathname;
    expect(await (await f.page(path)).text()).toContain(
      'id="done" class="card ok" aria-live="polite">',
    );
    expect((await f.page(`${path}/sign-out`, { method: 'POST' })).status).toBe(200);
    expect((await f.call('chat-far', 'Read_Aula_messages')).sign_in_needed).toBe(true);
    expect((await f.call('chat-mor', 'Read_Aula_messages')).count).toBe(1);
    await f.close();
  });

  test('the names and MitID ids are not in the file names, and the tokens are encrypted', async () => {
    const f = start();
    const far = f.people.member(person('far'));
    await far.store.save(record('far'));
    expect(readdirSync(dir)).toEqual([far.id]);
    const raw = readFileSync(join(dir, far.id, 'tokens.json'), 'utf8');
    expect(raw).not.toContain('RT-far');
    expect(raw).not.toContain('mitid-far');
    await f.close();
  });

  test('logins survive a restart', async () => {
    const f = start();
    await f.people.member(person('far')).store.save(record('far'));
    await f.close();
    const again = start();
    expect((await again.call('chat-far', 'Read_Aula_messages')).count).toBe(1);
    await again.close();
  });
});

describe('when the login is missing or over', () => {
  test('the answer is a personal link, the same one when asked twice', async () => {
    const f = start();
    const a = await f.call('chat-far', 'Read_Aula_messages');
    const b = await f.call('chat-far', 'Read_school_timetable');
    const c = await f.call('chat-mor', 'Read_Aula_messages');
    expect(a.sign_in_needed).toBe(true);
    expect(a.link).toMatch(/^https:\/\/aula\.example\.dk\/s\/[a-z2-9]{22}$/);
    expect(b.link).toBe(a.link);
    expect(c.link).not.toBe(a.link);
    await f.close();
  });

  test('Aula refusing the refresh token means signing in again, told once', async () => {
    const f = start({ http: fakeAula(400) });
    await f.people.member(person('far')).store.save(record('far', -10));
    const a = await f.call('chat-far', 'Read_Aula_messages');
    expect(a.sign_in_needed).toBe(true);
    expect(a.say_this_to_the_user).toContain('udløbet');
    expect(JSON.stringify(a)).not.toContain('secret-looking');
    await f.keepAlive();
    await f.keepAlive();
    expect(f.expired).toEqual(['Far']);
    await f.close();
  });

  test('Aula being down is not a reason to sign in again', async () => {
    const f = start({ http: fakeAula(503) });
    await f.people.member(person('far')).store.save(record('far', -10));
    const a = await f.call('chat-far', 'Read_Aula_messages');
    expect(a.sign_in_needed).toBeUndefined();
    expect(a.error).toContain('Det vides ikke');
    expect(f.expired).toEqual([]);
    await f.close();
  });
});

describe('the sign-in page', () => {
  test('unknown and old links say so in Danish', async () => {
    const f = start();
    const res = await f.page('/s/findesikke');
    expect(res.status).toBe(410);
    expect(await res.text()).toContain('Linket virker ikke mere');
    let now = 0;
    const tickets = new Tickets(() => now);
    const t = tickets.create(person('far'));
    now = TICKET_MINUTES * 60_000 + 1;
    expect(tickets.get(t.id)).toBeUndefined();
    await f.close();
  });

  test('a name cannot put anything into the page', async () => {
    const f = start();
    const t = f.tickets.create({ sub: 'x', name: '<img src=x onerror=alert(1)>' });
    const body = await (await f.page(`/s/${t.id}`)).text();
    expect(body).not.toContain('<img');
    await f.close();
  });

  test('other websites cannot use it', async () => {
    const f = start();
    const t = f.tickets.create(person('far'));
    for (const path of ['sign-out', 'paste', 'browser', 'mitid/login/start']) {
      const res = await f.page(`/s/${t.id}/${path}`, {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      });
      expect(res.status).toBe(403);
    }
    const res = await f.page(`/s/${t.id}`);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
    await f.close();
  });

  test("the setup UI's own page, status and logout are not reachable", async () => {
    const f = start();
    const t = f.tickets.create(person('far'));
    expect((await f.page(`/s/${t.id}/mitid/status`)).status).toBe(404);
    expect((await f.page(`/s/${t.id}/mitid/logout`, { method: 'POST' })).status).toBe(404);
    await f.close();
  });

  test('a link stops after a few tries, before MitID locks the account', async () => {
    const f = start();
    const t = f.tickets.create(person('far'));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect((await f.page(`/s/${t.id}/browser`, { method: 'POST' })).status).toBe(200);
    }
    expect((await f.page(`/s/${t.id}/browser`, { method: 'POST' })).status).toBe(429);
    const start_ = { method: 'POST', body: JSON.stringify({ username: 'x' }) };
    expect((await f.page(`/s/${t.id}/mitid/login/start`, start_)).status).toBe(429);
    expect(f.tickets.create(person('far')).id).not.toBe(t.id);
    await f.close();
  });

  test('signing in on Aula itself: the pasted address connects the right person', async () => {
    const http = fakeAula();
    const f = start({ http });
    const path = new URL((await f.call('chat-far', 'Check_Aula_login')).link).pathname;
    const paste = (text: string) =>
      f.page(`${path}/paste`, { method: 'POST', body: JSON.stringify({ text }) });
    const { url } = (await (await f.page(`${path}/browser`, { method: 'POST' })).json()) as {
      url: string;
    };
    const state = new URL(url).searchParams.get('state');
    expect(new URL(url).hostname).toBe('login.aula.dk');
    expect(await (await paste('https://www.aula.dk/portal')).json()).toEqual({ error: 'not_it' });
    const wrong = await paste('https://app-private.aula.dk/?code=C&state=en-anden');
    expect(await wrong.json()).toEqual({ error: 'old' });
    expect(http.seen.some((s) => s.startsWith('code:'))).toBe(false);
    const good = `https://app-private.aula.dk/?code=C1&state=${state}`;
    expect((await paste(`Her: ${good}`)).status).toBe(200);
    expect(http.seen).toContain('code:C1:43');
    expect((await paste(good)).status).toBe(409);
    expect(await (await f.page(`${path}/state`)).json()).toEqual({ done: true });
    expect((await f.call('chat-far', 'Read_Aula_messages')).count).toBe(1);
    expect((await f.call('chat-mor', 'Read_Aula_messages')).sign_in_needed).toBe(true);
    await f.close();
  });

  test('finds the address on both of the pages Aula ends on, and nowhere else', () => {
    const good = 'https://app-private.aula.dk/?code=a%2Bb&state=s';
    const wrapped = `https://app-redirect.aula.dk/?returnUri=${btoa(good)}`;
    expect(findCallback(good)).toEqual({ code: 'a+b', state: 's' });
    expect(findCallback(`  ${wrapped}\n`)).toEqual({ code: 'a+b', state: 's' });
    expect(findCallback('https://app-private.aula.dk.evil.dk/?code=a&state=s')).toBeUndefined();
    expect(findCallback('http://app-private.aula.dk/?code=a&state=s')).toBeUndefined();
    expect(findCallback('https://app-private.aula.dk/?error=access_denied')).toBeUndefined();
    expect(findCallback('hej')).toBeUndefined();
  });
});

describe('who is asking', () => {
  const jwt = (claims: object) => `h.${btoa(JSON.stringify(claims))}.s`;
  const ask = (options: object, token: string, info: object = { sub: 's', name: 'Far' }) =>
    createIdentify({
      userinfoUrl: 'https://id/userinfo',
      fetch: async () => Response.json(info),
      ...options,
    })(new Request('https://x/', { headers: { authorization: `Bearer ${token}` } }));

  test('a token for another app is refused', async () => {
    expect(await ask({ clientId: 'chat' }, jwt({ aud: ['chat'] }))).toBeDefined();
    expect(await ask({ clientId: 'chat' }, jwt({ aud: ['andet'] }))).toBeUndefined();
    expect(await ask({ clientId: 'chat' }, 'uden-indhold')).toBeUndefined();
  });

  test('the group can be required', async () => {
    const info = { sub: 's', name: 'Far', groups: ['foraeldre'] };
    expect(await ask({ group: 'foraeldre' }, 't', info)).toBeDefined();
    expect(await ask({ group: 'foraeldre' }, 't')).toBeUndefined();
  });

  test('no subject, or no provider, means nobody', async () => {
    expect(await ask({}, 't', { name: 'Far' })).toBeUndefined();
    const down = async () => {
      throw new Error('down');
    };
    expect(await ask({ fetch: down }, 't')).toBeUndefined();
  });
});

describe('the text', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const strip = (h: string) => h.replace(/<[^>]+>/g, '');
  const answers =
    (map: Record<string, unknown>) =>
    async (tool: string, args: Record<string, unknown> = {}) =>
      tool === 'aula.messages.get_thread'
        ? (map.threads as Record<string, unknown>)[String(args.threadId)]
        : map[tool];

  test('news: newest first, Danish dates, old and sensitive left out', async () => {
    const at = (s: string) => ({ lastMessage: { sendDateTime: s } });
    const r = await news(
      answers({
        'aula.messages.list_threads': {
          threads: [
            { id: 1, webUrl: 'https://www.aula.dk/1', ...at('2026-12-21T21:12:00+00:00') },
            { id: 2, sensitive: true, withheld: true, ...at('2026-12-20T08:00:00+00:00') },
            { id: 3, ...at('2026-11-01T08:00:00+00:00') },
            { id: 4, ...at('2026-12-19T08:00:00+00:00') },
          ],
          hasMorePages: true,
        },
        threads: {
          1: {
            subject: 'Lektier',
            messages: [
              {
                text: { html: '<p>Læs side 14</p>' },
                sender: { fullName: 'Mette' },
                sendDateTime: '2026-12-21T21:12:00+00:00',
                attachments: [{ file: { name: 'Plan.pdf', url: 'https://x/hemmelig' } }],
              },
              { text: { html: 'gammel' }, sendDateTime: '2026-10-01T08:00:00+00:00' },
            ],
          },
          4: { readable: false, error: 'sensitive_withheld' },
        },
        'aula.posts.list': {
          posts: [{ title: 'Skov', date: '2026-12-22T06:00:00Z', content: 'Husk madpakke' }],
        },
        'aula.discover': { children: [{ id: 1, name: 'Anton' }] },
      }),
      strip,
      14,
      now,
    );
    if ('error' in r) throw new Error('failed');
    expect(r.items.map((i) => i.date)).toEqual([
      'tirsdag d. 22. december 2026 kl. 07:00',
      'mandag d. 21. december 2026 kl. 22:12',
    ]);
    expect(r.items[1]).toMatchObject({
      from: 'Mette',
      text: 'Læs side 14',
      attachments: ['Plan.pdf'],
    });
    expect(JSON.stringify(r)).not.toContain('hemmelig');
    expect(r.notes[0]).toContain('2 følsom');
    expect(r.children_on_this_login).toEqual(['Anton']);
  });

  test('a failure is never shown as an empty list', async () => {
    const r = await news(async () => undefined, strip, 14, now);
    expect(r).toEqual({ error: expect.stringContaining('Det vides ikke') });
    const half = await news(
      answers({
        'aula.posts.list': { posts: [{ title: 'x', date: now.toISOString(), content: 'y' }] },
      }),
      strip,
      1,
      now,
    );
    expect('warning' in half && half.warning).toContain('Beskederne');
    expect(await timetable(async () => undefined, '', '', now)).toHaveProperty('error');
  });

  test('timetable: whole days in Danish time, also when the clocks change', async () => {
    let asked: Record<string, unknown> = {};
    const lesson = (start: string, end: string, title: string) => ({
      type: 'lesson',
      title,
      startDateTime: start,
      endDateTime: end,
      belongsToProfiles: [11],
    });
    const ask = async (tool: string, args: Record<string, unknown> = {}) => {
      if (tool === 'aula.discover') {
        return {
          children: [
            { id: 11, name: 'Anton' },
            { id: 12, name: 'Oskar' },
          ],
        };
      }
      asked = args;
      return [
        lesson('2027-03-29T09:00:00+02:00', '2027-03-29T09:45:00+02:00', 'Matematik'),
        lesson('2027-03-29T08:00:00+02:00', '2027-03-29T08:45:00+02:00', 'Dansk'),
      ];
    };
    // Summer time starts on Sunday 28 March 2027.
    const r = await timetable(ask, '2027-03-27', '2027-03-29', now);
    expect(asked.start).toBe('2027-03-27 00:00:00.0000+0100');
    expect(asked.end).toBe('2027-03-30 00:00:00.0000+0200');
    if ('error' in r) throw new Error('failed');
    expect(r.days[0]).toMatchObject({
      child: 'Anton',
      day: 'mandag d. 29. marts 2027',
      first_lesson_starts: '08:00',
      last_lesson_ends: '09:45',
    });
    expect(r.notes[0]).toContain('Oskar');
  });

  test('timetable: odd dates fall back to a sensible period', async () => {
    let asked: Record<string, unknown> = {};
    const ask = async (tool: string, args: Record<string, unknown> = {}) => {
      if (tool === 'aula.discover') return { children: [{ id: 11, name: 'Anton' }] };
      asked = args;
      return [];
    };
    await timetable(ask, 'i morgen', '2027-02-31', now);
    expect(asked.start).toBe('2026-12-21 00:00:00.0000+0100');
    expect(asked.end).toBe('2026-12-28 00:00:00.0000+0100');
    await timetable(ask, '2027-01-01', '2028-01-01', now);
    expect(asked.end).toBe('2027-02-01 00:00:00.0000+0100');
  });
});

test('nothing private in the log', async () => {
  const lines: string[] = [];
  const log = (m: string, meta?: unknown) => lines.push(`${m} ${JSON.stringify(meta ?? {})}`);
  const f = start({ logger: { debug: log, info: log, warn: log, error: log } });
  await f.people.member(person('far')).store.save(record('far'));
  await f.call('chat-far', 'Read_Aula_messages');
  const { link } = await f.call('chat-mor', 'Read_Aula_messages');
  await f.page(new URL(link).pathname);
  const all = lines.join('\n');
  for (const secret of [
    'Kun for',
    'mitid-',
    'chat-far',
    'AT-far',
    'Anton',
    new URL(link).pathname,
  ]) {
    expect(all).not.toContain(secret);
  }
  expect(People.idFor('sub-far')).toHaveLength(32);
  await f.close();
});
