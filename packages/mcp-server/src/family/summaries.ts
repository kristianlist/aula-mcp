/**
 * Aula's answers as short, plain Danish text for a small local model: newest
 * first, no HTML, no long file links, dates written out.
 */

import {
  addDays,
  aulaTs,
  startOfDayCopenhagen,
  startOfWeekMondayCopenhagen,
} from '../calendar-range.ts';

const ZONE = 'Europe/Copenhagen';
const MAX_TEXT = 6_000;
const MAX_TOTAL = 60_000;

// biome-ignore lint/suspicious/noExplicitAny: Aula's payloads don't always match the declared types
type Loose = any;

/** Calls one of the ordinary aula.* tools. Undefined when it failed. */
export type Ask = (tool: string, args?: Record<string, unknown>) => Promise<Loose | undefined>;

const part = (d: Date, options: Intl.DateTimeFormatOptions, locale = 'da-DK'): string =>
  new Intl.DateTimeFormat(locale, { timeZone: ZONE, ...options }).format(d);

export const isoDay = (d: Date): string =>
  part(d, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA');
export const clock = (d: Date): string =>
  part(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, 'en-GB');
export const longDay = (d: Date): string =>
  `${part(d, { weekday: 'long' })} d. ${part(d, { day: 'numeric', month: 'long', year: 'numeric' })}`;

function parse(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const d = new Date(value.trim().replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Midnight in Denmark, `n` days from the day `d` is in. Safe across clock changes. */
function dayFrom(d: Date, n: number): Date {
  const noon = new Date(startOfDayCopenhagen(d).getTime() + 12 * 3_600_000);
  return startOfDayCopenhagen(addDays(noon, n));
}

const cut = (s: string): string =>
  s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)} […resten kan læses i Aula]` : s;

const list = (v: unknown): Loose[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const names = (v: unknown[]): string[] =>
  v.filter((n): n is string => typeof n === 'string' && !!n);

interface Found {
  at: Date | undefined;
  kind: 'besked' | 'opslag';
  from: string;
  subject: string;
  text: string;
  link: string;
  attachments: string[];
}

export const LOGIN_HINT = 'Prøv igen om lidt.';

export async function news(
  ask: Ask,
  toText: (html: string) => string,
  askedDays: number | undefined,
  now = new Date(),
) {
  const days = Math.min(60, Math.max(1, Math.round(askedDays || 14)));
  const since = dayFrom(now, -(days - 1));
  const inPeriod = (d: Date | undefined): boolean => !d || d >= since;

  const [inbox, feed, family] = await Promise.all([
    ask('aula.messages.list_threads', { page: 0, includeContent: 'none' }),
    ask('aula.posts.list', { limit: 50 }),
    ask('aula.discover'),
  ]);
  const found: Found[] = [];
  const notes: string[] = [];
  const missing: string[] = [];
  let sensitive = 0;

  if (!Array.isArray(inbox?.threads)) missing.push('Beskederne');
  const threads = list(inbox?.threads);
  const recent = threads.filter((t) =>
    inPeriod(parse(t.lastMessage?.sendDateTime ?? t.latestMessage?.sendDateTime)),
  );
  const open = recent.filter((t) => !t.withheld && !t.sensitive);
  sensitive += recent.length - open.length;

  let unread = 0;
  // Four at a time: polite to Aula, and still a few seconds for a full page.
  for (let i = 0; i < open.length; i += 4) {
    await Promise.all(
      open.slice(i, i + 4).map(async (row) => {
        const t = await ask('aula.messages.get_thread', { threadId: row.id });
        if (t?.error === 'sensitive_withheld' || t?.error === 'step_up_required') {
          sensitive += 1;
          return;
        }
        if (!Array.isArray(t?.messages)) {
          unread += 1;
          return;
        }
        for (const m of t.messages) {
          const at = parse(m.sendDateTime);
          const body = toText(text(m.text?.html) || text(m.text?.plain));
          const attachments = names(
            list(m.attachments).map((a) => a.file?.name ?? a.media?.file?.name),
          );
          if (!inPeriod(at) || (!body && attachments.length === 0)) continue;
          found.push({
            at,
            kind: 'besked',
            from: text(m.sender?.fullName) || 'ukendt',
            subject: text(t.subject) || text(row.subject),
            text: cut(body),
            link: text(row.webUrl),
            attachments,
          });
        }
      }),
    );
  }

  if (!Array.isArray(feed?.posts)) missing.push('Opslagene');
  for (const p of list(feed?.posts)) {
    const at = parse(p.date);
    if (!inPeriod(at)) continue;
    found.push({
      at,
      kind: 'opslag',
      from: names([p.author, p.institution]).join(', ') || 'ukendt',
      subject: text(p.title),
      text: cut(text(p.content)),
      link: text(p.webUrl),
      attachments: names(list(p.attachments).map((a) => a.name)),
    });
  }

  // An empty list next to "couldn't be read" made the model say there was nothing
  // new. So without anything to show, a failure is all it gets.
  if (missing.length > 0 && found.length === 0) {
    return { error: `Aula kunne ikke læses. Det vides ikke, om der er noget nyt. ${LOGIN_HINT}` };
  }

  if (unread) notes.push(`${unread} besked(er) kunne ikke læses lige nu.`);
  if (sensitive) {
    notes.push(`${sensitive} følsom(me) besked(er) vises ikke her. De skal læses i Aula.`);
  }
  if (inbox?.hasMorePages && recent.length === threads.length) {
    notes.push('Der kan være flere, ældre beskeder i perioden end dem her.');
  }

  found.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
  const items: Array<Record<string, unknown>> = [];
  let size = 0;
  for (const { at, attachments, ...rest } of found) {
    size += rest.text.length + 200;
    if (size > MAX_TOTAL) {
      notes.push('De ældste i perioden er udeladt. Spørg om færre dage.');
      break;
    }
    items.push({
      date: at ? `${longDay(at)} kl. ${clock(at)}` : 'ukendt dato',
      ...rest,
      ...(attachments.length ? { attachments } : {}),
    });
  }
  if (items.some((i) => i.attachments)) {
    notes.push('Vedhæftede filer kan ikke åbnes her, kun i Aula.');
  }
  const children = names(list(family?.children).map((c) => c.name));
  return {
    ...(missing.length
      ? { warning: `Listen er ikke komplet: ${missing.join(' og ')} kunne ikke læses lige nu.` }
      : {}),
    period: `fra ${part(since, { day: 'numeric', month: 'long', year: 'numeric' })} til nu`,
    ...(children.length ? { children_on_this_login: children } : {}),
    count: items.length,
    items,
    notes,
  };
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;
function day(value: string | undefined): Date | undefined {
  const m = DAY.exec(value ?? '');
  if (!m) return undefined;
  const noon = new Date(`${m[0]}T12:00:00Z`);
  // `2027-02-31` parses to March; refuse it.
  if (Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== m[0]) return undefined;
  return startOfDayCopenhagen(noon);
}

export async function timetable(
  ask: Ask,
  fromDay: string | undefined,
  toDay: string | undefined,
  now = new Date(),
) {
  const from = day(fromDay) ?? startOfDayCopenhagen(startOfWeekMondayCopenhagen(now));
  let to = day(toDay) ?? dayFrom(from, 6);
  if (to < from) to = from;
  const last = dayFrom(from, 30);
  if (to > last) to = last;

  // Without this, the model could read an empty timetable as a day off.
  const failed = {
    error: `Skemaet kunne ikke læses i Aula. Det vides ikke, hvornår der er skole. ${LOGIN_HINT}`,
  };
  const family = await ask('aula.discover');
  const children = list(family?.children).filter((c) => typeof c.id === 'number');
  if (children.length === 0) return failed;
  const events = await ask('aula.calendar.events', {
    profileIds: children.map((c) => c.id),
    start: aulaTs(from),
    end: aulaTs(dayFrom(to, 1)),
  });
  if (!Array.isArray(events)) return failed;

  interface Day {
    sort: string;
    child: string;
    day: string;
    entries: Loose[];
  }
  const days = new Map<string, Day>();
  for (const e of events) {
    const start = parse(e.startDateTime);
    const end = parse(e.endDateTime);
    if (!start) continue;
    const teachers = [
      ...new Set(names(list(e.lesson?.participants).map((p: Loose) => p.teacherName))),
    ];
    for (const c of children) {
      if (!list(e.belongsToProfiles).includes(c.id)) continue;
      const key = `${isoDay(start)}|${c.name}`;
      const d: Day = days.get(key) ?? {
        sort: key,
        child: c.name,
        day: longDay(start),
        entries: [],
      };
      days.set(key, d);
      d.entries.push({
        from: clock(start),
        to: end ? clock(end) : '',
        title: text(e.title),
        kind: e.type === 'lesson' ? 'lektion' : 'andet',
        ...(teachers.length ? { teachers } : {}),
        ...(e.primaryResource?.name ? { room: e.primaryResource.name } : {}),
      });
    }
  }
  const rows = [...days.values()]
    .sort((a, b) => a.sort.localeCompare(b.sort))
    .map(({ sort: _, entries, ...d }) => {
      entries.sort((a, b) => a.from.localeCompare(b.from));
      const lessons = entries.filter((x) => x.kind === 'lektion');
      const ends = lessons.map((x) => x.to as string).sort();
      return {
        ...d,
        ...(lessons.length
          ? { first_lesson_starts: lessons[0].from, last_lesson_ends: ends[ends.length - 1] }
          : {}),
        entries,
      };
    });
  const without = children.filter((c) => !rows.some((r) => r.child === c.name)).map((c) => c.name);
  return {
    period: `${isoDay(from)} til ${isoDay(to)}`,
    children_on_this_login: children.map((c) => c.name),
    days: rows,
    notes: without.length ? [`Aula har intet skema i perioden for: ${without.join(', ')}.`] : [],
  };
}
