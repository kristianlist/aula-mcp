/**
 * One Aula login per person: its own folder, its own encrypted token file and its
 * own AulaContext. Nothing is shared between two people.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AulaHttpClient,
  EncryptedFileTokenStore,
  type Logger,
  OAuthError,
  type StoredTokenRecord,
  silentLogger,
  type TokenStore,
} from '@aula-mcp/aula-auth';
import { AulaContext } from '../aula-context.ts';
import type { Person } from './identity.ts';

/** `none`: never signed in. `expired`: Aula ended the login, MitID is needed again. */
export type LoginState = 'ok' | 'none' | 'expired' | 'unreachable';

export interface Member {
  /** Folder name and log id. Not the person's name or MitID. */
  id: string;
  person: Person;
  store: TokenStore;
  context: AulaContext;
}

/** Aula refused the refresh token itself, rather than being down or unreachable. */
export function isLoginOver(err: unknown): boolean {
  return err instanceof OAuthError && /\(status 40[01]\)/.test(err.message);
}

export interface PeopleOptions {
  dir: string;
  logger?: Logger;
  http?: AulaHttpClient;
  /** Called once when somebody's login ends. */
  onExpired?: (member: Member) => void;
}

export class People {
  private readonly members = new Map<string, Member>();
  private readonly told = new Set<string>();
  private readonly logger: Logger;

  constructor(private readonly options: PeopleOptions) {
    this.logger = options.logger ?? silentLogger;
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    for (const entry of readdirSync(options.dir, { withFileTypes: true })) {
      const file = join(options.dir, entry.name, 'person.json');
      if (!entry.isDirectory() || !existsSync(file)) continue;
      try {
        this.member(JSON.parse(readFileSync(file, 'utf8')) as Person);
      } catch {
        this.logger.warn('family.person_unreadable', { id: entry.name.slice(0, 8) });
      }
    }
  }

  static idFor(sub: string): string {
    return createHash('sha256').update(sub).digest('hex').slice(0, 32);
  }

  member(person: Person): Member {
    const id = People.idFor(person.sub);
    const known = this.members.get(id);
    if (known) {
      if (known.person.name !== person.name) known.person = person;
      return known;
    }
    const dir = join(this.options.dir, id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'person.json'), JSON.stringify(person), { mode: 0o600 });
    const files = new EncryptedFileTokenStore({
      filePath: join(dir, 'tokens.json'),
      keyFilePath: join(dir, '.key'),
    });
    const told = this.told;
    // A new or removed login must take effect at once, also where the file
    // watcher doesn't fire (bind mounts).
    const store: TokenStore = {
      load: () => files.load(),
      save: async (record: StoredTokenRecord) => {
        await files.save(record);
        told.delete(id);
      },
      clear: () => files.clear(),
    };
    const context = new AulaContext({
      store,
      logger: this.logger,
      ...(this.options.http ? { http: this.options.http } : {}),
    });
    const member = { id, person, store, context };
    this.members.set(id, member);
    return member;
  }

  /** The store the sign-in page writes to. Drops the old session after a change. */
  signInStore(member: Member): TokenStore {
    return {
      load: () => member.store.load(),
      save: async (record) => {
        await member.store.save(record);
        member.context.invalidate();
      },
      clear: async () => {
        await member.store.clear();
        member.context.invalidate();
      },
    };
  }

  async state(member: Member): Promise<LoginState> {
    if (!(await member.store.load())) return 'none';
    try {
      await member.context.getClient();
      return 'ok';
    } catch (err) {
      if (!isLoginOver(err)) return 'unreachable';
      this.expired(member);
      return 'expired';
    }
  }

  /** Renew every login that is about to run out, so an idle one doesn't end. */
  async keepAlive(renewWithinSeconds = 15 * 60): Promise<void> {
    for (const member of this.members.values()) {
      try {
        await member.context.refreshIfExpiringWithin(renewWithinSeconds);
      } catch (err) {
        if (isLoginOver(err)) this.expired(member);
        else this.logger.warn('family.keepalive_failed', { id: member.id.slice(0, 8) });
      }
    }
  }

  private expired(member: Member): void {
    if (this.told.has(member.id)) return;
    this.told.add(member.id);
    this.logger.warn('family.login_expired', { id: member.id.slice(0, 8) });
    this.options.onExpired?.(member);
  }

  dispose(): void {
    for (const m of this.members.values()) m.context.dispose();
  }
}
