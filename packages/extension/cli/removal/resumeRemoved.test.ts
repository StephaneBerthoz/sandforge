import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepBesideItsJournal } from '../clone/remove.js';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { resumeRemovedRefusal } from './resumeRemoved.js';

const ACCOUNT = { source: '001000000000001AAA', target: '001000000000901AAA' };
const CONTACT = { source: '003000000000001AAA', target: '003000000000901AAA' };

describe('resumeRemovedRefusal', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'resume-removed-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A journal whose run created the account, and how to add to what it created. */
  async function journaled() {
    const journals = nodeRunJournal(dir);
    await journals.begin('run', '00D000000000002AAA', new Date('2026-11-09T10:15:00.000Z'));
    const store = journals.open('run');
    store.beginPart(new Date('2026-11-09T10:15:00.000Z'));
    store.setMapping('created', ACCOUNT.source, ACCOUNT.target, 'Account');
    store.close();
    const alsoCreated = (): void => {
      const more = journals.open('run');
      more.setMapping('created', CONTACT.source, CONTACT.target, 'Contact');
      more.close();
    };
    return { journals, path: journals.pathOf('run'), alsoCreated };
  }

  const taken = {
    stamps: {},
    span: {
      first: '2026-11-09T10:20:00.000Z',
      last: '2026-11-09T10:20:09.000Z',
      userId: '005000000000001AAA',
    },
    gone: [ACCOUNT.target],
    lastRemoval: undefined,
  };

  it('says nothing of a run no removal ran on', async () => {
    const { journals, path } = await journaled();

    expect(await resumeRemovedRefusal(journals, path)).toBeUndefined();
  });

  it('refuses a run whose journal gained records since the removal, which names the run otherwise', async () => {
    const { journals, path, alsoCreated } = await journaled();
    expect(
      await keepBesideItsJournal(path, join(dir, 'summary.removals.json'), taken, journals),
    ).toBeUndefined();
    alsoCreated();

    expect(await resumeRemovedRefusal(journals, path)).toMatchObject({
      code: 'RESUME_UNAVAILABLE',
      message: expect.stringContaining(
        `a removal deleted records this run had created (it ended ${taken.span.last})`,
      ),
    });
  });
});
