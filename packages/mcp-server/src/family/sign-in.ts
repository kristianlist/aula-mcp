/**
 * The sign-in page a link from the chat opens. Two ways in:
 *
 *   - QR code: the page is shown on another screen and scanned with the MitID app.
 *   - Aula's own page (off by default): the phone signs in at Aula itself, and the
 *     address it ends on is pasted here. No MitID details pass through us.
 *
 * The MitID part is the setup UI's own (../setup-ui.ts), once per link.
 */

import {
  AulaHttpClient,
  buildAuthorizeUrl,
  DEFAULT_OAUTH_CONFIG,
  exchangeAuthorizationCode,
  generatePkce,
  type Logger,
  parseAuthorizationCallback,
  randomBase64Url,
  silentLogger,
} from '@aula-mcp/aula-auth';
import { type Context, Hono } from 'hono';
import QRCode from 'qrcode';
import { createSetupApp } from '../setup-ui.ts';
import { renderGone, renderSignIn } from './page.ts';
import type { People } from './people.ts';
import { MAX_ATTEMPTS, type Ticket, type Tickets } from './tickets.ts';

export interface SignInOptions {
  people: People;
  tickets: Tickets;
  publicUrl: string;
  /** Offer signing in on Aula's own page. */
  browserLogin?: boolean;
  logger?: Logger;
  http?: AulaHttpClient;
}

/** The setup UI logs the MitID username. That stays out of the log here. */
function withoutNames(logger: Logger): Logger {
  const strip = (meta?: Record<string, unknown>) => {
    if (!meta) return meta;
    const { username: _, ...rest } = meta;
    return rest;
  };
  return {
    debug: (m, meta) => logger.debug(m, strip(meta)),
    info: (m, meta) => logger.info(m, strip(meta)),
    warn: (m, meta) => logger.warn(m, strip(meta)),
    error: (m, meta) => logger.error(m, strip(meta)),
  };
}

/** Finds the finished sign-in in what was pasted, also inside Aula's "open the app" page. */
export function findCallback(pasted: string): { code: string; state: string } | undefined {
  for (const raw of pasted.match(/https:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      let url = new URL(raw);
      if (url.hostname === 'app-redirect.aula.dk') {
        const inner = url.searchParams.get('returnUri');
        if (!inner) continue;
        // `+` in base64 arrives as a space once the query string is decoded.
        url = new URL(Buffer.from(inner.replace(/ /g, '+'), 'base64').toString('utf8'));
      }
      if (url.origin !== DEFAULT_OAUTH_CONFIG.redirectUri) continue;
      return parseAuthorizationCallback(url.toString());
    } catch {
      // Not the address we need; try the next one.
    }
  }
  return undefined;
}

export function createSignInApp(options: SignInOptions): Hono {
  const { people, tickets } = options;
  const logger = withoutNames(options.logger ?? silentLogger);
  const mitid = new WeakMap<Ticket, Hono>();
  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
    c.header('referrer-policy', 'no-referrer');
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'DENY');
    c.header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; " +
        "img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; " +
        "frame-ancestors 'none'",
    );
  });

  // Another website must not be able to press the buttons.
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.header('origin') !== new URL(options.publicUrl).origin) {
      return c.json({ error: 'wrong origin' }, 403);
    }
    await next();
  });

  const ticketOf = (c: Context): Ticket | undefined => tickets.get(c.req.param('ticket') ?? '');
  const loggedIn = async (t: Ticket) => (await people.state(people.member(t.person))) === 'ok';

  app.get('/s/:ticket', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.html(renderGone(), 410);
    const here = `${options.publicUrl}/s/${ticket.id}`;
    return c.html(
      renderSignIn({
        name: ticket.person.name,
        base: `/s/${ticket.id}`,
        // The other screen opens the same link, and goes straight to the QR code.
        otherScreenQr: await QRCode.toString(`${here}?screen=1`, { type: 'svg', margin: 1 }),
        otherScreen: c.req.query('screen') === '1',
        browserLogin: options.browserLogin === true,
        signedIn: ticket.done === true || (await loggedIn(ticket)),
      }),
    );
  });

  app.get('/s/:ticket/state', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.json({ gone: true }, 410);
    return c.json({ done: ticket.done === true });
  });

  app.post('/s/:ticket/sign-out', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.json({ gone: true }, 410);
    await people.signInStore(people.member(ticket.person)).clear();
    ticket.done = false;
    return c.json({ ok: true });
  });

  /** One more try, or the answer to send when there are none left. */
  const attempt = (c: Context, ticket: Ticket) => {
    if (ticket.done) return c.json({ error: 'done' }, 409);
    if (ticket.attempts >= MAX_ATTEMPTS) return c.json({ error: 'too_many' }, 429);
    ticket.attempts += 1;
    return undefined;
  };

  // --- QR code ------------------------------------------------------------

  app.all('/s/:ticket/mitid/*', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.json({ gone: true }, 410);
    const path = c.req.path.slice(`/s/${ticket.id}/mitid`.length);
    // Only the login itself: not the setup UI's page, status or logout.
    if (!['/login/start', '/login/events', '/login/identity'].includes(path)) return c.notFound();
    if (path === '/login/start') {
      const no = attempt(c, ticket);
      if (no) return no;
    }
    let inner = mitid.get(ticket);
    if (!inner) {
      const store = people.signInStore(people.member(ticket.person));
      inner = createSetupApp({
        logger,
        store: {
          ...store,
          save: async (record) => {
            // A second login on the same link must not replace the first one.
            if (ticket.done) throw new Error('This link has already been used.');
            await store.save(record);
            ticket.done = true;
          },
        },
      });
      mitid.set(ticket, inner);
    }
    const url = new URL(c.req.url);
    url.pathname = path;
    return inner.fetch(
      new Request(url.toString(), {
        method: c.req.method,
        headers: c.req.raw.headers,
        signal: c.req.raw.signal,
        ...(c.req.method === 'POST' ? { body: await c.req.text() } : {}),
      }),
    );
  });

  // --- Aula's own page ----------------------------------------------------

  app.post('/s/:ticket/browser', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.json({ gone: true }, 410);
    if (!options.browserLogin) return c.notFound();
    const no = attempt(c, ticket);
    if (no) return no;
    const pkce = generatePkce();
    const state = randomBase64Url(24);
    ticket.browser = { state, verifier: pkce.verifier };
    return c.json({
      url: buildAuthorizeUrl({
        config: DEFAULT_OAUTH_CONFIG,
        state,
        codeChallenge: pkce.challenge,
      }),
    });
  });

  app.post('/s/:ticket/paste', async (c) => {
    const ticket = ticketOf(c);
    if (!ticket) return c.json({ gone: true }, 410);
    if (!options.browserLogin) return c.notFound();
    if (ticket.done) return c.json({ error: 'done' }, 409);
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    const found = findCallback(typeof body.text === 'string' ? body.text.slice(0, 20_000) : '');
    if (!found) return c.json({ error: 'not_it' }, 400);
    const browser = ticket.browser;
    // The state ties the address to the sign-in this link started, and no other.
    if (!browser || browser.state !== found.state) return c.json({ error: 'old' }, 400);
    delete ticket.browser;
    try {
      const tokens = await exchangeAuthorizationCode(
        // A fresh client each time: its cookies must not reach the next person's login.
        options.http ?? new AulaHttpClient({ logger }),
        DEFAULT_OAUTH_CONFIG,
        { code: found.code, codeVerifier: browser.verifier },
        logger,
      );
      await people.signInStore(people.member(ticket.person)).save({
        version: 1,
        username: 'browser',
        tokens,
        saved_at: Math.floor(Date.now() / 1000),
      });
      ticket.done = true;
      return c.json({ ok: true });
    } catch (err) {
      logger.warn('family.browser_login_failed', { name: (err as Error).name });
      return c.json({ error: 'refused' }, 502);
    }
  });

  return app;
}
