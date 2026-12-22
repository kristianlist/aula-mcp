/**
 * Aula for a family chat (Open WebUI): every person signs in to their own Aula,
 * from a link in the chat. See docs/family.md.
 */

import { consoleLogger } from '@aula-mcp/aula-auth';
import { createFamilyApp } from './app.ts';

const env = process.env;
function need(name: string): string {
  const value = env[name]?.trim();
  if (value) return value;
  process.stderr.write(`${name} is not set. See docs/family.md.\n`);
  process.exit(2);
}

const publicUrl = need('AULA_FAMILY_URL').replace(/\/+$/, '');
if (new URL(publicUrl).protocol !== 'https:' && env.AULA_FAMILY_ALLOW_HTTP !== '1') {
  process.stderr.write('AULA_FAMILY_URL must start with https://.\n');
  process.exit(2);
}
if (!/^[0-9a-f]{64}$/i.test(need('AULA_MCP_KEY'))) {
  process.stderr.write('AULA_MCP_KEY must be 64 hex characters (openssl rand -hex 32).\n');
  process.exit(2);
}

const gotifyUrl = env.AULA_FAMILY_GOTIFY_URL?.trim().replace(/\/+$/, '');
const gotifyToken = env.AULA_FAMILY_GOTIFY_TOKEN?.trim();
const logger = consoleLogger('aula-family');

const family = createFamilyApp({
  dir: env.AULA_FAMILY_DIR ?? '/data',
  publicUrl,
  userinfoUrl: need('AULA_FAMILY_USERINFO_URL'),
  ...(env.AULA_FAMILY_CLIENT_ID ? { clientId: env.AULA_FAMILY_CLIENT_ID } : {}),
  ...(env.AULA_FAMILY_GROUP ? { group: env.AULA_FAMILY_GROUP } : {}),
  browserLogin: env.AULA_FAMILY_BROWSER_LOGIN === '1',
  logger,
  ...(gotifyUrl && gotifyToken
    ? {
        onExpired: (name: string) => {
          fetch(`${gotifyUrl}/message`, {
            method: 'POST',
            headers: { 'x-gotify-key': gotifyToken, 'content-type': 'application/json' },
            body: JSON.stringify({
              title: 'Aula-login er udløbet',
              message: `${name} skal logge ind igen. Spørg "Er der noget nyt i Aula?" i chatten.`,
              priority: 5,
            }),
          }).catch(() => logger.warn('family.gotify_failed'));
        },
      }
    : {}),
});

const timer = setInterval(() => void family.keepAlive(), 5 * 60_000);
void family.keepAlive();

const port = Number(env.AULA_FAMILY_PORT ?? 7879);
const server = Bun.serve({
  port,
  hostname: env.AULA_FAMILY_HOST ?? '0.0.0.0',
  // The sign-in page follows the login over one long connection.
  idleTimeout: 240,
  fetch: family.app.fetch,
});
logger.info('family.listening', { port });

async function stop(): Promise<void> {
  clearInterval(timer);
  await family.close();
  await server.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
