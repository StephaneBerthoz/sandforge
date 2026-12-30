import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { runsBesideClone } from './runsBesideClone.js';

const ORG = '00D000000000001AAA';
const MINUTE = 60_000;
const SENT = Date.parse('2026-10-15T09:00:00.000Z');
const CALLS = { from: SENT, to: SENT + 10 * MINUTE };

describe('runsBesideClone', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-beside-clone-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A clone's journal in the folder, begun `minutes` after the call, which created one contact. */
  async function cloneRan(journalId: string, minutes: number, contact: string): Promise<string> {
    const journals = nodeRunJournal(dir);
    const from = new Date(SENT + minutes * MINUTE);
    await journals.begin(journalId, ORG, from);
    const store = journals.open(journalId);
    store.beginPart(from);
    store.setMapping('created', '003000000000099AAA', contact, 'Contact');
    store.close();
    writeFileSync(
      journals.pathOf(journalId).replace(/\.ndjson$/, '.end.json'),
      `${JSON.stringify({
        end: { status: 'success', forgeId: `${journalId}#0`, at: from.toISOString() },
      })}\n`,
    );
    return journals.pathOf(journalId);
  }

  it('gives the clones that wrote in the time of the calls, and neither the clone itself nor a copy of its journal', async () => {
    const journal = await cloneRan('own', 0, '003000000000001AAA');
    writeFileSync(join(dir, 'forge-runs', 'copied.ndjson'), readFileSync(journal));
    await cloneRan('again', 4, '003000000000002AAA');
    await cloneRan('long-after', 45, '003000000000003AAA');

    const runs = await runsBesideClone({
      organizationId: ORG,
      alias: 'TGT',
      journal,
      journalDir: dir,
    })(CALLS);

    expect(runs).toEqual([{ ids: ['003000000000002AAA'] }]);
  });

  it('tells of a journal and of the file of a run that do not read, last written since the call went, which may name what it wrote', async () => {
    const journal = await cloneRan('own', 0, '003000000000001AAA');
    const unreadable = (folder: string, name: string, minutes: number): string => {
      mkdirSync(join(dir, folder), { recursive: true });
      const file = join(dir, folder, `${name}.ndjson`);
      writeFileSync(file, 'not what a run writes\nnor this\n');
      const at = new Date(SENT + minutes * MINUTE);
      utimesSync(file, at, at);
      return file;
    };
    const cloned = unreadable('forge-runs', 'unread', 4);
    const synced = unreadable('sync-runs', 'unread', 5);
    unreadable('sync-runs', 'before', -30);

    const runs = await runsBesideClone({
      organizationId: ORG,
      alias: 'TGT',
      journal,
      journalDir: dir,
    })(CALLS);

    expect(runs).toEqual([
      expect.objectContaining({ ids: [], idsUntold: true, notRead: cloned }),
      expect.objectContaining({ ids: [], idsUntold: true, notRead: synced }),
    ]);
  });
});
