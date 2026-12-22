/**
 * Sign-in links. A link belongs to the person who asked for it in the chat, so it
 * can be opened on somebody else's phone (to show the QR code there) and still
 * connect the right person's Aula.
 */

import { randomInt } from 'node:crypto';
import type { Person } from './identity.ts';

export const TICKET_MINUTES = 20;
/** MitID locks an account after repeated failures, so a link only gets a few tries. */
export const MAX_ATTEMPTS = 5;
const MAX_TICKETS = 100;
// No look-alikes, all lower case: the model has to copy the link letter by letter.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const LENGTH = 22; // ~109 bits

export interface Ticket {
  id: string;
  person: Person;
  expires: number;
  attempts: number;
  /** Set once Aula is connected. The link then only shows that it worked. */
  done?: boolean;
  /** For signing in on Aula's own page: the secret half stays here. */
  browser?: { state: string; verifier: string };
}

export class Tickets {
  private readonly all = new Map<string, Ticket>();
  constructor(private readonly now: () => number = Date.now) {}

  create(person: Person): Ticket {
    for (const [id, t] of this.all) if (t.expires <= this.now()) this.all.delete(id);
    // Asking twice gives the same link, so an older message in the chat still works.
    for (const t of this.all.values()) {
      if (t.person.sub === person.sub && !t.done && t.attempts < MAX_ATTEMPTS) {
        t.expires = this.now() + TICKET_MINUTES * 60_000;
        return t;
      }
    }
    if (this.all.size >= MAX_TICKETS) {
      const oldest = this.all.keys().next().value;
      if (oldest) this.all.delete(oldest);
    }
    const id = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const ticket: Ticket = {
      id,
      person,
      expires: this.now() + TICKET_MINUTES * 60_000,
      attempts: 0,
    };
    this.all.set(id, ticket);
    return ticket;
  }

  get(id: string): Ticket | undefined {
    const t = this.all.get(id);
    if (!t) return undefined;
    if (t.expires > this.now()) return t;
    this.all.delete(id);
    return undefined;
  }
}
