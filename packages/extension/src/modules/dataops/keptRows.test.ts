import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackupRecordStore, nodeBackupFiles, type BackupRecord } from './BackupRecordStore.js';
import { KeptRows } from './keptRows.js';
import { sinceSideOf, type SinceLine } from './keptSince.js';

const ONE = { Id: '003000000000001AAA', FirstName: 'Ada', LastName: 'Ash', Phone: '1' };
const TWO = { Id: '003000000000002AAA', FirstName: 'Bo', LastName: 'Elm', Phone: '2' };

const LINES: SinceLine[] = [
  { Id: ONE.Id, now: { Phone: '11' }, unsure: { LastName: 'Yew' } },
  { Id: TWO.Id, unsure: { Phone: '22' } },
];

/** Every record of `read`, in one list; null when there is none to read. */
async function allOf(read: AsyncIterable<BackupRecord[]> | null): Promise<BackupRecord[] | null> {
  if (read === null) return null;
  const all: BackupRecord[] = [];
  for await (const batch of read) all.push(...batch);
  return all;
}

describe('the records a backup keeps', () => {
  let dir: string;
  let list: Map<string, unknown>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-kept-rows-'));
    list = new Map();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The two records and their lines, in files, or in the config store of a host with none. */
  async function keptIn(where: 'files' | 'list'): Promise<KeptRows> {
    const get = <T>(key: string): T | undefined => list.get(key) as T | undefined;
    if (where === 'list') {
      list.set('backup:b-1:Contact', [ONE, TWO]);
      list.set(`backup:b-1:${sinceSideOf('Contact')}`, LINES);
      return new KeptRows({ get }, () => undefined);
    }
    const files = new BackupRecordStore(nodeBackupFiles(dir));
    await files.begin('b-1', 'Contact');
    await files.append('b-1', 'Contact', [ONE, TWO]);
    await files.keepSince('b-1', 'Contact', LINES.slice(0, 1));
    await files.keepSince('b-1', 'Contact', LINES.slice(1));
    return new KeptRows({ get }, () => files);
  }

  it.each(['files', 'list'] as const)(
    'are read from its %s, as first read and as a restore gives them back',
    async (where) => {
      const rows = await keptIn(where);
      expect(await allOf(await rows.asFirstRead('b-1', 'Contact', 1))).toEqual([ONE, TWO]);
      expect(await allOf(await rows.latest('b-1', 'Contact', 1))).toEqual([
        { ...ONE, Phone: '11' },
        TWO,
      ]);
      expect(await rows.firstOfChanged('b-1', 'Contact', 1)).toEqual(
        new Map([[ONE.Id.slice(0, 15), ONE]]),
      );
    },
  );

  it.each(['files', 'list'] as const)(
    'are all there to look someone up in, of its %s',
    async (where) => {
      const all = (await allOf(await (await keptIn(where)).everyValue('b-1', 'Contact', 10))) ?? [];
      expect(all.map(({ Phone }) => Phone)).toEqual(expect.arrayContaining(['1', '11', '2', '22']));
      expect(all.map(({ LastName }) => LastName)).toContain('Yew');
    },
  );

  it.each(['files', 'list'] as const)(
    'say what a field held first and since, of those it changed on alone, of its %s',
    async (where) => {
      const rows = await keptIn(where);

      expect(await rows.heldOf('b-1', 'Contact', 'Phone', 1)).toEqual(
        new Map([
          [ONE.Id.slice(0, 15), ['1', '11']],
          [TWO.Id.slice(0, 15), ['2', '22']],
        ]),
      );
      expect(await rows.heldOf('b-1', 'Contact', 'LastName', 10)).toEqual(
        new Map([[ONE.Id.slice(0, 15), ['Ash', 'Yew']]]),
      );
      expect((await rows.heldOf('b-1', 'Contact', 'Email', 1)).size).toBe(0);
    },
  );

  it('are none, and nothing changed, where it keeps none', async () => {
    const rows = await keptIn('files');
    expect(await rows.latest('b-1', 'Lead', 10)).toBeNull();
    expect(await rows.everyValue('b-1', 'Lead', 10)).toBeNull();
    expect((await rows.firstOfChanged('b-1', 'Lead', 10)).size).toBe(0);
    expect(await allOf(await rows.since('b-1', 'Lead', 10))).toEqual([]);
  });
});
