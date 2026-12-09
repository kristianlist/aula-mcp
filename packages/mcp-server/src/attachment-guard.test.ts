import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachmentHosts,
  attachmentsDir,
  isAllowedAttachmentUrl,
  isInside,
  resolveAttachmentPath,
} from './attachment-guard.ts';

describe('attachmentHosts', () => {
  test('aula.dk by default', () => {
    expect(attachmentHosts({})).toEqual(['aula.dk']);
  });

  test('adds trimmed, lower-cased extra hosts and drops empty entries', () => {
    expect(
      attachmentHosts({ AULA_MCP_ATTACHMENT_HOSTS: ' Files.Example.dk, ,.cdn.example ' }),
    ).toEqual(['aula.dk', 'files.example.dk', 'cdn.example']);
  });
});

describe('isAllowedAttachmentUrl', () => {
  const hosts = ['aula.dk'];

  test("accepts Aula's file hosts over https", () => {
    expect(
      isAllowedAttachmentUrl(
        'https://media-prod.aula.dk/1786/x/Kostplan.pdf?Expires=1&Signature=abc&Key-Pair-Id=K',
        hosts,
      ),
    ).toBe(true);
    expect(isAllowedAttachmentUrl('https://aula.dk/file.pdf', hosts)).toBe(true);
  });

  test('refuses other hosts, including look-alikes', () => {
    expect(isAllowedAttachmentUrl('https://evil.example/x.pdf', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('https://notaula.dk/x.pdf', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('https://aula.dk.evil.example/x.pdf', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('https://192.168.1.11:8123/api/states', hosts)).toBe(false);
  });

  test('refuses plain http, credentials in the URL, and non-URLs', () => {
    expect(isAllowedAttachmentUrl('http://media-prod.aula.dk/x.pdf', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('https://user:pw@media-prod.aula.dk/x.pdf', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('file:///etc/passwd', hosts)).toBe(false);
    expect(isAllowedAttachmentUrl('not a url', hosts)).toBe(false);
  });
});

describe('attachmentsDir', () => {
  test('honours AULA_MCP_ATTACHMENTS_DIR', () => {
    expect(attachmentsDir({ AULA_MCP_ATTACHMENTS_DIR: '/data/att' })).toBe('/data/att');
  });

  test('defaults to aula-attachments in the temp dir', () => {
    expect(attachmentsDir({})).toBe(join(tmpdir(), 'aula-attachments'));
  });
});

describe('isInside', () => {
  test('only strict descendants count', () => {
    expect(isInside('/a/b', '/a/b/c.pdf')).toBe(true);
    expect(isInside('/a/b', '/a/b/d/c.pdf')).toBe(true);
    expect(isInside('/a/b', '/a/b')).toBe(false);
    expect(isInside('/a/b', '/a/bc/x.pdf')).toBe(false);
    expect(isInside('/a/b', '/a/x.pdf')).toBe(false);
  });
});

describe('resolveAttachmentPath', () => {
  let root: string;
  let dir: string;
  let outside: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'aula-guard-'));
    dir = join(root, 'attachments');
    await mkdir(dir);
    await writeFile(join(dir, 'post-1-Kostplan.pdf'), '%PDF-1.4');
    outside = join(root, 'tokens.json');
    await writeFile(outside, '{}');
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('returns the real path of a file in the folder', async () => {
    const got = await resolveAttachmentPath(join(dir, 'post-1-Kostplan.pdf'), dir);
    expect(got).toBeDefined();
    expect(got?.endsWith('post-1-Kostplan.pdf')).toBe(true);
  });

  test('refuses a file outside the folder, also via ..', async () => {
    expect(await resolveAttachmentPath(outside, dir)).toBeUndefined();
    expect(await resolveAttachmentPath(join(dir, '..', 'tokens.json'), dir)).toBeUndefined();
  });

  test('refuses a missing file and the folder itself', async () => {
    expect(await resolveAttachmentPath(join(dir, 'nope.pdf'), dir)).toBeUndefined();
    expect(await resolveAttachmentPath(dir, dir)).toBeUndefined();
  });

  test('refuses a symlink in the folder that points out of it', async () => {
    const link = join(dir, 'link.pdf');
    try {
      await symlink(outside, link);
    } catch {
      // Symlinks need extra rights on Windows; nothing to test there.
      return;
    }
    expect(await resolveAttachmentPath(link, dir)).toBeUndefined();
  });
});
