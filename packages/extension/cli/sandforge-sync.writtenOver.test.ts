/**
 * `sandforge sync --anonymize-everything` over contacts the target already
 * holds under real names: what it says, at its end, of the lines of field
 * history and the posts of the feed that keep them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { writtenOverOrgs, type WrittenOverOrgs } from '../src/test/writtenOverOrgs.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
// What the target runs as the sync writes, as it reads it: nothing.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** One of the orgs, saying what it is as a sandbox does. */
function asSandbox(org: Record<string, unknown>, organizationId: string): never {
  const query = org.query as (soql: string) => Promise<unknown>;
  return {
    ...org,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? {
            ...{ totalSize: 1, done: true },
            records: [{ Id: organizationId, IsSandbox: true, OrganizationType: 'Sandbox' }],
          }
        : query(soql),
  } as never;
}

describe('sandforge sync, over records its target holds under real names', () => {
  let stdout: string;
  let stderr: string;
  let orgs: WrittenOverOrgs;

  beforeEach(() => {
    rmSync(join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', SYNC_RUNS_DIR), {
      recursive: true,
      force: true,
    });
    orgs = writtenOverOrgs();
    vi.mocked(makeConn).mockImplementation((session: unknown) =>
      (session as { alias: string }).alias === 'SRC'
        ? asSandbox(orgs.source, '00D000000000001AAA')
        : asSandbox(orgs.target, '00D000000000002AAA'),
    );
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}\n${stdout}\n${stderr}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const line = (...more: string[]): string[] =>
    argv('--source', 'SRC', '--target', 'TGT', '--object', 'Contact:Key__c', ...more);

  it('makes no post of what it writes over, and says the lines of history that keep it with the line that deletes them', async () => {
    const change = { FieldName: 'Contact.LastName', OldValue: 'Ada', NewValue: 'Quillhaven 1' };
    orgs.followed.post({ ParentId: [...orgs.held.keys()][0], changes: [change] });

    await main(line('--anonymize-everything'));

    const said = stdout + stderr;
    expect(orgs.followed.posts).toHaveLength(1);
    expect(said).toContain('Contact: 3 line(s) of ContactHistory hold a value of a field');
    expect(said).toContain('Contact: 1 post(s) of ContactFeed hold a value of a field');
    expect(said).toMatch(
      /anonymize --org TGT --object Contact --anonymize-everything --purge-history\n/,
    );
    expect(said).not.toMatch(/Quillhaven|Ada/);
  });

  it('names them in --json, and says none of a run that writes the values of its source', async () => {
    await main(line('--anonymize-everything', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({
      historyLeft: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 3 }],
    });

    stdout = '';
    await main(line('--json'));
    expect(JSON.parse(stdout)).not.toHaveProperty('historyLeft');
  });
});
