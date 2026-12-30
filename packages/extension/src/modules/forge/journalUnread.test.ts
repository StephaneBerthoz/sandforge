import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sayUnreadThrough } from '../../core/storage/unreadKept.js';
import { copyOf1951 } from '../../test/writtenBy.js';
import { nodeRunJournal } from './ForgeRunJournal.js';
import { headOrSaid, saySetupUnread } from './journalUnread.js';

const said = vi.fn<(line: string) => void>();
const lines = (): string[] => said.mock.calls.map(([line]) => line);
let dir: string;
let journal: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-journal-'));
  journal = copyOf1951('stoppedClone', dir);
  said.mockClear();
  sayUnreadThrough(said);
});
afterEach(() => {
  sayUnreadThrough();
  rmSync(dir, { recursive: true, force: true });
});

/** Change the first line of the journal, which says the run and what it was started with. */
function editHead(from: string, to: string): void {
  const [head, ...rest] = readFileSync(journal, 'utf8').split('\n');
  const edited = head!.replace(from, to);
  expect(edited).not.toBe(head);
  writeFileSync(journal, [edited, ...rest].join('\n'));
}

describe('the journal of a clone 1.95.1 stopped', () => {
  it('reads whole, with nothing said', async () => {
    const head = await headOrSaid(nodeRunJournal(dir), journal);
    expect(head?.resume?.startedWith?.graph.nodes.length).toBe(200);
    expect(head?.setupUnread).toBeUndefined();
    saySetupUnread(journal, head!);
    expect(await headOrSaid(nodeRunJournal(dir), join(dir, 'none.ndjson'))).toBeUndefined();
    expect(lines()).toEqual([]);
  });

  it('is named once its first line does not read, with what does not', async () => {
    editHead('"targetOrgId":"', '"targetOrgId":7,"was":"');
    expect(await headOrSaid(nodeRunJournal(dir), journal)).toBeUndefined();
    expect(lines()).toEqual([
      expect.stringMatching(
        /^The journal .*\.ndjson is kept, and does not read: run\.targetOrgId: /,
      ),
    ]);
  });

  it('is said by the listing of what closed windows left, unless its run ended', async () => {
    editHead('"targetOrgId":"', '"targetOrgId":7,"was":"');
    const runs = join(dir, 'forge-runs');
    mkdirSync(runs);
    renameSync(journal, join(runs, basename(journal)));
    expect(await nodeRunJournal(dir).leftOver()).toEqual([]);
    expect(lines()).toEqual([expect.stringMatching(/does not read: run\.targetOrgId: /)]);

    copyOf1951('stoppedCloneEnd', runs);
    const onUnread = vi.fn();
    expect(await nodeRunJournal(dir).leftOver(undefined, onUnread)).toEqual([]);
    expect(onUnread).not.toHaveBeenCalled();
  });

  it('is read for its org once what it was started with does not, which is said', async () => {
    editHead('"startedWith":{"graph":{', '"startedWith":{"graph":7,"was":{');
    const head = await headOrSaid(nodeRunJournal(dir), journal);
    expect(head?.targetOrgId).toBe('00D000000000002AAA');
    expect(head?.resume?.startedWith).toBeUndefined();
    expect(lines()).toEqual([]);
    saySetupUnread(journal, head!);
    expect(lines()).toEqual([
      expect.stringMatching(
        /^How the run of .* was set up is kept, and does not read: run\.resume\.startedWith\.graph/,
      ),
    ]);
  });
});
