import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';

import { journalCopiedFrom } from './copiedJournal.js';

const ORG = '00D000000000001AAA';

describe('journalCopiedFrom', () => {
  let dir: string;
  let journals: ReturnType<typeof nodeRunJournal>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-copied-journal-'));
    journals = nodeRunJournal(join(dir, 'journals'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const written = (path: string, journalId: string, targetOrgId = ORG): string => {
    mkdirSync(dirname(path), { recursive: true });
    const run = { journalId, targetOrgId, startedAt: '2026-12-22T10:00:00.000Z' };
    writeFileSync(path, `${JSON.stringify({ run })}\n`, 'utf8');
    return path;
  };

  it('finds the journal of the folder by the run’s id, whatever the copy is called', async () => {
    const own = written(journals.pathOf('run-1'), 'run-1');
    written(journals.pathOf('run-2'), 'run-2');

    expect(await journalCopiedFrom(written(join(dir, 'ticket.ndjson'), 'run-1'), journals)).toBe(
      own,
    );
    // The same org, its id written with fifteen characters.
    const short = written(join(dir, 'short.ndjson'), 'run-1', ORG.slice(0, 15));
    expect(await journalCopiedFrom(short, journals)).toBe(own);
  });

  it('finds none for the folder’s own journal, however its path is written', async () => {
    const own = written(journals.pathOf('run-1'), 'run-1');

    expect(await journalCopiedFrom(own, journals)).toBeUndefined();
    expect(await journalCopiedFrom(relative(process.cwd(), own), journals)).toBeUndefined();
  });

  it('finds none when the folder holds none, or the one of another org, or the copy does not read', async () => {
    const copy = written(join(dir, 'ticket.ndjson'), 'run-1');
    expect(await journalCopiedFrom(copy, journals)).toBeUndefined();

    written(journals.pathOf('run-1'), 'run-1', '00D000000000009AAA');
    expect(await journalCopiedFrom(copy, journals)).toBeUndefined();

    writeFileSync(copy, 'not a journal\n', 'utf8');
    expect(await journalCopiedFrom(copy, journals)).toBeUndefined();
    expect(await journalCopiedFrom(join(dir, 'gone.ndjson'), journals)).toBeUndefined();
  });
});
