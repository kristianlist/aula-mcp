/** Puts it together: /mcp for the chat, /s/… for signing in. */

import { type AulaHttpClient, type Logger, silentLogger } from '@aula-mcp/aula-auth';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { pickEvictableSession } from '../session-evict.ts';
import { createIdentify, type IdentityOptions } from './identity.ts';
import { People } from './people.ts';
import { createSignInApp } from './sign-in.ts';
import type { Ask } from './summaries.ts';
import { Tickets } from './tickets.ts';
import { createAsk, createFamilyMcp } from './tools.ts';

const MAX_SESSIONS = 32;
const IDLE_MS = 5 * 60_000;

export interface FamilyAppOptions extends IdentityOptions {
  dir: string;
  publicUrl: string;
  browserLogin?: boolean;
  logger?: Logger;
  http?: AulaHttpClient;
  onExpired?: (name: string) => void;
  now?: () => number;
}

interface Session {
  transport: WebStandardStreamableHTTPServerTransport;
  mcp: McpServer;
  /** Whose session it is. A session id alone never opens somebody else's. */
  memberId: string;
  lastActivityAt: number;
  inFlight: number;
}

export function createFamilyApp(options: FamilyAppOptions) {
  const logger = options.logger ?? silentLogger;
  const identify = createIdentify({
    ...options,
    onRefused: (reason) => logger.warn('family.refused', { reason }),
  });
  const tickets = new Tickets(options.now);
  const { onExpired } = options;
  const people = new People({
    dir: options.dir,
    logger,
    ...(options.http ? { http: options.http } : {}),
    ...(onExpired ? { onExpired: (m) => onExpired(m.person.name) } : {}),
  });
  const asks = new Map<string, Ask>();
  const sessions = new Map<string, Session>();

  const close = async (id: string): Promise<void> => {
    const s = sessions.get(id);
    sessions.delete(id);
    await s?.transport.close().catch(() => {});
    await s?.mcp.close().catch(() => {});
  };

  const app = new Hono();
  app.get('/healthz', (c) => c.json({ ok: true }));

  app.all('/mcp', async (c) => {
    const person = await identify(c.req.raw);
    if (!person) return c.json({ error: 'unauthorized' }, 401);
    const member = people.member(person);

    const sessionId = c.req.header('mcp-session-id');
    if (sessionId) {
      const s = sessions.get(sessionId);
      if (!s || s.memberId !== member.id) {
        return c.json(
          { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null },
          404,
        );
      }
      s.lastActivityAt = Date.now();
      s.inFlight++;
      try {
        return await s.transport.handleRequest(c.req.raw);
      } finally {
        s.inFlight--;
        s.lastActivityAt = Date.now();
      }
    }

    for (const [id, s] of sessions) {
      if (s.inFlight === 0 && Date.now() - s.lastActivityAt > IDLE_MS) await close(id);
    }
    if (sessions.size >= MAX_SESSIONS) {
      const victim = pickEvictableSession(sessions);
      if (!victim) return c.json({ error: 'busy' }, 503);
      await close(victim);
    }

    let ask = asks.get(member.id);
    if (!ask) {
      ask = createAsk(member, logger);
      asks.set(member.id, ask);
    }
    const mcp = createFamilyMcp({
      member,
      people,
      ask,
      signInLink: () => `${options.publicUrl}/s/${tickets.create(member.person).id}`,
    });
    let started = false;
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        started = true;
        sessions.set(id, {
          transport,
          mcp,
          memberId: member.id,
          lastActivityAt: Date.now(),
          inFlight: 0,
        });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    });
    await mcp.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      if (!started) await mcp.close().catch(() => {});
    }
  });

  app.route(
    '/',
    createSignInApp({
      people,
      tickets,
      publicUrl: options.publicUrl,
      browserLogin: options.browserLogin === true,
      logger,
      ...(options.http ? { http: options.http } : {}),
    }),
  );

  return {
    app,
    people,
    tickets,
    keepAlive: () => people.keepAlive(),
    close: async () => {
      await Promise.all([...sessions.keys()].map(close));
      people.dispose();
    },
  };
}
