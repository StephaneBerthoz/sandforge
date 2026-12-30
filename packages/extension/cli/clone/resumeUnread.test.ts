import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { copyOf1951, writtenBy1951 } from '../../src/test/writtenBy.js';
import { noRunToTakeUpWords, noSetupWords } from './resumeUnread.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-resume-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const words = (path: string): Promise<string> => noRunToTakeUpWords(nodeRunJournal(dir), path);

describe('why --resume finds no run where it is told', () => {
  it('says a journal that is not there, one that does not read, and what to give instead', async () => {
    const gone = join(dir, 'gone.ndjson');
    expect(await words(gone)).toMatch(
      /gone\.ndjson: there is no journal of a run there\. Every run/,
    );

    const journal = copyOf1951('stoppedClone', dir);
    const text = readFileSync(journal, 'utf8');
    writeFileSync(journal, text.replace('"journalId":"', '"journal":"'));
    expect(await words(journal)).toMatch(
      /ccad70af\.ndjson is no journal this version can read: run\.journalId: .*give that file/,
    );
    writeFileSync(journal, text.slice(0, 200));
    expect(await words(journal)).toContain('its first line is not JSON');
  });

  it('says a summary that does not read apart from one that names no journal', async () => {
    const printed = readFileSync(writtenBy1951('cloneOfEverything'), 'utf8');
    const summary = join(dir, 'clone.json');
    writeFileSync(summary, printed);
    expect(await words(summary)).toMatch(/clone\.json names no journal to take its run up from\./);

    writeFileSync(summary, printed.replace('"tool": "sandforge-clone"', '"tool": "other"'));
    const refused = await words(summary);
    expect(refused).not.toContain('names no journal');
    expect(refused).toMatch(/clone\.json .*Every run that writes says its journal/);
  });
});

describe('noSetupWords', () => {
  it('names what does not read, and the way out', () => {
    expect(noSetupWords('/work/run.ndjson', undefined)).toMatch(
      /^--resume \/work\/run\.ndjson: the journal does not say how its run was set up, and the/,
    );
    const said = noSetupWords('/work/run.ndjson', 'run.resume.startedWith.graph: Invalid input');
    expect(said).toContain(
      'this version cannot read (run.resume.startedWith.graph: Invalid input)',
    );
    expect(said).toMatch(/--remove \/work\/run\.ndjson deletes what it wrote, then run the clone/);
  });
});
