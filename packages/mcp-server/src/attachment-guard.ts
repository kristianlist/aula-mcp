/**
 * Limits on the two attachment tools that take their target from the model.
 *
 * `aula.posts.get_attachment` takes a URL argument and `aula.utils.extract_pdf_text`
 * a path argument. Both are filled in by the LLM, and the LLM reads Aula
 * messages and posts written by other people, so a crafted post could steer it
 * into fetching an arbitrary URL from the server (a LAN address, or a URL that
 * carries data out in its query string) or reading an arbitrary local file.
 * These checks keep both tools to what they are for: Aula's own files, and
 * the folder the download tools write into.
 */

import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

/**
 * Hosts a post attachment may come from: aula.dk and its subdomains (Aula's
 * CloudFront distribution serves files as media-prod.aula.dk). More host
 * suffixes can be added with AULA_MCP_ATTACHMENT_HOSTS (comma-separated), in
 * case a school's files turn up somewhere else.
 */
const DEFAULT_ATTACHMENT_HOSTS = ['aula.dk'];

export function attachmentHosts(env: Record<string, string | undefined> = process.env): string[] {
  const extra = (env.AULA_MCP_ATTACHMENT_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/^\.+/, ''))
    .filter(Boolean);
  return [...DEFAULT_ATTACHMENT_HOSTS, ...extra];
}

/** True for an https URL whose host is one of `hosts` or a subdomain of one. */
export function isAllowedAttachmentUrl(raw: string, hosts: string[] = attachmentHosts()): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** The folder the download tools write into (and the PDF tool may read from). */
export function attachmentsDir(env: Record<string, string | undefined> = process.env): string {
  return env.AULA_MCP_ATTACHMENTS_DIR ?? join(tmpdir(), 'aula-attachments');
}

/** True when `child` (already absolute and resolved) lies inside `parent`. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Resolve `path` and check it is a file inside the attachments folder,
 * following symlinks on both sides so a link inside the folder can't point
 * out of it. Returns the real path, or undefined when it's outside or missing.
 */
export async function resolveAttachmentPath(
  path: string,
  dir: string = attachmentsDir(),
): Promise<string | undefined> {
  let realDir: string;
  let realFile: string;
  try {
    realDir = await realpath(resolve(dir));
    realFile = await realpath(resolve(path));
  } catch {
    return undefined;
  }
  return isInside(realDir, realFile) ? realFile : undefined;
}
