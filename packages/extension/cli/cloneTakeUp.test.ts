import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { tlsNotOpened } from '../src/core/common/tlsNotOpened.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { ForgeAbortedError, ForgeJournalRefusedError } from '../src/modules/forge/forgeAborted.js';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';
import type { StoredMapping } from '../src/modules/forge/ForgeRunStore.js';
import {
  dropJournal,
  filesOfAJournal,
  journalCutLine,
  journalNotBegun,
  journalStopOf,
  journalStoppedLine,
  leftAtTheStop,
  notReachedOf,
  leftToTakeUp,
  removalNotKept,
  stoppedByJournal,
  stoppedOnAnErrorLines,
  targetLostJson,
  targetLostLine,
  type UnkeptSaid,
} from './cloneTakeUp.js';
import { typedWord } from './invocation.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

describe('how a clone whose rows were not all sent goes on', () => {
  const journal = '/runs/my clones/run-1.ndjson';

  const lost = (loss: ForgeTargetLostError['loss']) =>
    new ForgeTargetLostError(new Error('no'), loss);
  const happened =
    'The target could no longer be written to (no), and the run stopped there: what it wrote is ' +
    'kept, and nothing after it was sent.';
  const takeUp = `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`;

  it.each([
    [
      'session',
      'The session of TGT is over: "sf org login web --alias TGT" signs in again, with ' +
        '"--instance-url https://test.salesforce.com" added for a sandbox or a scratch org.',
    ],
    ['unreached', 'No call reaches TGT: wait until it answers.'],
    [
      'requests',
      'TGT gives no more API requests until its last 24 hours hold fewer: wait until it does.',
    ],
  ] as const)(
    'names what to do first, and the line that takes up a run its target left (%s)',
    (loss, first) => {
      expect(targetLostLine(lost(loss), 'TGT', journal)).toBe(`${happened} ${first} ${takeUp}`);
    },
  );

  it('has what stands on this machine set right, not an org waited for that no call goes to', () => {
    const untrusted = tlsNotOpened(
      { code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' },
      'TGT',
    );
    const line = targetLostLine(new ForgeTargetLostError(untrusted, 'unreached'), 'TGT', journal);
    expect(line).toContain(untrusted.fix);
    expect(line).toContain(` was sent. Do that first. ${takeUp}`);
    expect(line).not.toContain('wait until it answers');
  });

  it('gives a CI job the code of a target gone, and none of another failure', () => {
    expect(targetLostJson(lost('unreached'))).toEqual({
      error: expect.stringContaining(happened) as string,
      code: 'ORG_TEMPORARILY_UNREACHABLE',
    });
    expect(targetLostJson(new Error('disk full'))).toEqual({ error: 'disk full' });
  });

  it('has a run that wrote nothing run again, which kept no journal', () => {
    expect(targetLostLine(lost('session'), 'TGT', undefined)).toMatch(
      /signs in again, with .* a scratch org\. Then run the clone again\.$/,
    );
  });

  const again = `The same line with --resume ${typedWord(journal)}`;
  const orders = {
    objectApiName: 'Order',
    stage: 'insert' as const,
    failedCount: 2,
    attemptedCount: 5,
    samples: [],
  };

  it('names the objects of a run that ended without some of their records', () => {
    expect(leftToTakeUp({ cutShort: ['Contact', 'Case'], errors: [] }, 'TGT', journal)).toEqual([
      'Contact, Case: a call failed, and the records after it were not sent to TGT. ' +
        `${again} sends them, and nothing twice.`,
    ]);
  });

  it('says of a file whose answer was lost that the target may hold it, and not that it never went', () => {
    expect(
      leftToTakeUp({ cutShort: ['ContentDocument', 'Attachment'], errors: [] }, 'TGT', journal),
    ).toEqual([
      'ContentDocument, Attachment: TGT never answered the call of a file, which it may hold. ' +
        `${again} looks for it there, and sends it only when it is not.`,
    ]);
  });

  it('names the objects of the records gone from the source, and how the same line copies them', () => {
    const gone = (objectApiName: string) => ({
      ...orders,
      objectApiName,
      goneFromSource: { rows: 1, ids: ['001A'] },
    });
    expect(
      leftToTakeUp({ errors: [gone('Account'), orders, gone('Contact')] }, 'TGT', journal),
    ).toEqual([
      'Account, Contact: records this clone starts from, or was still to write, are gone from the ' +
        `source org. ${again} copies them once they are restored there, from its recycle bin.`,
    ]);
  });

  it('names the records a lookup is not set on, and the line that sets it', () => {
    const errors = [
      {
        ...orders,
        objectApiName: '__pass2__',
        lookupsOwed: [
          { objectApiName: 'Account', field: 'ParentId', count: 1, recordIds: ['001A'] },
          { objectApiName: 'Contact', field: 'ReportsToId', count: 5, recordIds: ['003A', '003B'] },
        ],
      },
    ];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([
      'Account 001A: ParentId is not set, the call that sets it having failed each time it was ' +
        `sent to TGT. ${again} sets it.`,
      'Contact 003A, 003B and 3 more: ReportsToId is not set, the call that sets it having failed ' +
        `each time it was sent to TGT. ${again} sets it.`,
    ]);
  });

  it('names what a run that stopped leaves undone of the records it wrote, a line for each lookup, and the drafts', () => {
    const lookup = (objectApiName: string, field: string, count: number, recordIds: string[]) => ({
      objectApiName,
      field,
      count,
      recordIds,
    });
    const errors = [
      {
        ...orders,
        objectApiName: '__pass2__',
        lookupsOwed: [
          lookup('Account', 'Primary__c', 1, ['001A']),
          lookup('Contact', 'ReportsToId', 5, ['003A', '003B']),
        ],
      },
      { ...orders, failedCount: 5, leftDraft: true, perhapsDraft: 3 },
      {
        ...orders,
        objectApiName: 'Contact',
        lookupsSetSince: [lookup('Contact', 'A__c', 1, ['003C'])],
      },
      { ...orders, valuesSetSince: [lookup('Order', 'Status', 2, ['801A', '801B'])] },
    ];
    expect(leftAtTheStop({ errors }, 'TGT')).toEqual([
      'still to set: Account.Primary__c on 1 record(s): 001A',
      'still to set: Contact.ReportsToId on 5 record(s): 003A, 003B and 3 more',
      'still in Draft in TGT: Order: 2',
      'with their status, or still in Draft, TGT did not say: Order: 3',
      'set to another record since the run left it empty, and left as it is: ' +
        'Contact.A__c on 1 record(s): 003C',
      'set to another value since the run wrote the record, and left as it is: ' +
        'Order.Status on 2 record(s): 801A, 801B',
    ]);
    expect(leftAtTheStop({ errors: [orders] }, 'TGT')).toEqual([]);
  });

  it('counts the records a stop kept from the target out of those the run had read, by object', () => {
    // "success: 26" alone read as a clone of 26 records, where it had read 35.
    expect(
      leftAtTheStop(
        {
          errors: [],
          readByObject: [
            { objectApiName: 'Account', read: 20 },
            { objectApiName: 'Contact', read: 15 },
          ],
          notSentByObject: [{ objectApiName: 'Contact', notSent: 9 }],
          notReached: ['Case', 'Task'],
        },
        'TGT',
      ),
    ).toEqual([
      'never sent to TGT: Contact: 9 of the 15 record(s) read',
      'not reached: Case, Task',
    ]);
  });

  it('names the objects a stop came before, and neither those it began nor those left out of the run', () => {
    const nodes = [
      { objectApiName: 'Account', included: true },
      { objectApiName: 'Contact', included: true },
      { objectApiName: 'Case', included: true },
      { objectApiName: 'Lead', included: false },
    ];
    expect(notReachedOf({ nodes }, new Set(['Account', 'Contact']))).toEqual({
      notReached: ['Case'],
    });
    expect(notReachedOf({ nodes }, new Set(['Account', 'Contact', 'Case']))).toEqual({});
  });

  it('names the orders and contracts left as drafts, and what gives them their status back', () => {
    const errors = [
      { ...orders, leftDraft: true },
      { ...orders, objectApiName: 'Contract', failedCount: 1, leftDraft: true },
    ];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([
      `Order: 2, Contract: 1 still in Draft in TGT. ${again} gives them their status back, once ` +
        'TGT takes it.',
    ]);
  });

  it('says apart those whose status it never had the answer for, which may not be drafts', () => {
    const errors = [
      { ...orders, failedCount: 5, leftDraft: true, perhapsDraft: 3 },
      { ...orders, objectApiName: 'Contract', failedCount: 1, leftDraft: true, perhapsDraft: 1 },
    ];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([
      `Order: 2 still in Draft in TGT. ${again} gives them their status back, once TGT takes it.`,
      'Order: 3, Contract: 1 with their status, or still in Draft: TGT did not say. ' +
        `${again} looks at each in TGT, and gives it to those still in Draft alone.`,
    ]);
  });

  it('leaves nothing to a run whose drafts stay so as it was asked, or that was refused records', () => {
    const errors = [{ ...orders, leftDraftAsAsked: true }, orders];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([]);
  });
});

describe('a clone an error ended once it had written', () => {
  it('names what deletes what it created, its summary when it keeps one, what takes it up, then why on one line', () => {
    const journal = '/runs/my clones/run-1.ndjson';
    const fault = new Error('a fault\nin two lines');

    expect(stoppedOnAnErrorLines(fault, undefined, journal)).toEqual([
      `the clone stopped on an error; what it created is kept in ${journal}, and --remove ` +
        `${typedWord(journal)} deletes it; the same line with --resume ${typedWord(journal)} ` +
        'writes what is left, and nothing twice',
      'failed: a fault in two lines',
    ]);
    expect(stoppedOnAnErrorLines(fault, '/tmp/clone.json', undefined)[0]).toBe(
      'the clone stopped on an error; what it created is kept in /tmp/clone.json, and --remove ' +
        '/tmp/clone.json deletes it',
    );
    expect(stoppedOnAnErrorLines(fault, undefined, undefined)[0]).toContain(
      'given that summary saved to a file (--json)',
    );
  });
});

describe('a clone its journal stopped', () => {
  const journal = '/runs/my clones/run-1.ndjson';
  const stop = new ForgeJournalRefusedError('ENOSPC: no space left on device');
  const did = (counts: Partial<ExecutionSummary>) =>
    ({
      successCount: 0,
      updatedCount: 0,
      failedCount: 0,
      errors: [],
      ...counts,
    }) as ExecutionSummary;

  afterEach(() => void vi.unstubAllEnvs());

  it('is partial once it wrote, a failure when the target refused all it was sent, and refused when it sent nothing', () => {
    expect(journalStopOf(stop, did({ successCount: 2 }))).toMatchObject({
      code: 'RUN_FILE_UNWRITTEN',
      message: stop.message,
      status: 'partial',
      sentNothing: false,
    });
    expect(journalStopOf(stop, did({ failedCount: 2 }))).toMatchObject({
      status: 'failure',
      sentNothing: false,
    });
    expect(journalStopOf(stop, did({}))).toMatchObject({ sentNothing: true });
    expect(journalStopOf(stop, undefined)).toMatchObject({ sentNothing: true });
    expect(journalStopOf(new ForgeAbortedError('cancelled'), did({}))).toBeUndefined();
  });

  it('says so in its summary as Sync and Seed do, and leaves the summary of any other run as it is', () => {
    const document = { result: { status: 'partial' } };
    expect(stoppedByJournal(document, journalStopOf(stop, did({ successCount: 2 })))).toEqual({
      result: {
        status: 'partial',
        stopped: { code: 'RUN_FILE_UNWRITTEN', message: stop.message },
      },
    });
    expect(stoppedByJournal(document, undefined)).toBe(document);
  });

  it('names the line that takes it back and the one that takes it up, and no --resume to an environment', () => {
    const back = `--remove ${typedWord(journal)} --target TGT deletes what it created`;
    const said = journalStoppedLine('TGT', journal, { unkept: [] });
    expect(said).toContain('What it wrote is in TGT. Free some space on that disk');
    expect(said).toContain(back);
    expect(said).toContain(
      `--resume ${typedWord(journal)} writes what is left, and nothing twice.`,
    );
    expect(journalStoppedLine('TGT', undefined, { unkept: [] })).not.toContain('--remove');

    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env apply');
    const relayed = journalStoppedLine('TGT', journal, { unkept: [] });
    expect(relayed).toContain(back);
    expect(relayed).not.toContain('--resume');
  });

  describe('of a run whose journal does not name all it created', () => {
    const mapped = (kind: StoredMapping['kind'], n: number): StoredMapping => ({
      kind,
      sourceId: `001S0000000000${String(n).padStart(4, '0')}`,
      targetId: `001T0000000000${String(n).padStart(4, '0')}`,
      objectApiName: 'Account',
      earlier: false,
    });
    const unkept = [mapped('created', 1), mapped('existing', 2), mapped('created', 3)];
    const lines = (said: UnkeptSaid): string[] => [
      journalStoppedLine('TGT', journal, said),
      journalCutLine('TGT', journal, 'ENOSPC', said),
    ];

    it('has the summary that names them take it back, or up', () => {
      for (const said of lines({ unkept, summary: 'clone.json', json: true })) {
        expect(said).toContain('does not name 2 Account it created; the summary does.');
        expect(said).toContain('--remove clone.json --target TGT deletes all of it');
      }
      expect(lines({ unkept, summary: 'clone.json' })[0]).toContain(
        ', or the same line with --resume clone.json, and another --summary file, writes what is ' +
          'left, and nothing twice.',
      );
      for (const said of lines({ unkept, json: true })) {
        expect(said).toContain('then save the summary above to a file, and ');
        expect(said).toContain('--remove <file> --target TGT deletes all of it');
      }
      expect(lines({ unkept, json: true })[0]).toContain(
        ', or the same line with --resume <file> writes what is left, and nothing twice.',
      );
    });

    it('names them itself when no summary does, a call of them at most, and says the removal looks for them', () => {
      for (const said of lines({ unkept })) {
        expect(said).toContain(
          'does not name 2 Account it created: 001T00000000000001, 001T00000000000003.',
        );
        expect(said).toContain(
          `--remove ${typedWord(journal)} --target TGT deletes what the journal names, and what ` +
            'it finds of those by the values they were sent with',
        );
      }
      // Promised with its condition: nothing it is given names them.
      expect(lines({ unkept })[0]).toContain(
        `. The same line with --resume ${typedWord(journal)} looks for those in TGT first, by the ` +
          'values they were sent with, and is refused when it cannot tell them',
      );
      const many = Array.from({ length: 203 }, (_, n) => mapped('created', n));
      expect(lines({ unkept: many })[0]).toContain('001T00000000000199, and 3 more.');
    });

    it('says nothing of records it only linked to', () => {
      const linked = [mapped('existing', 1), mapped('updated', 2)];
      expect(lines({ unkept: linked })).toEqual(lines({ unkept: [] }));
    });
  });

  it('says a run refused, a removal refused and last lines lost with the file, why and what to do', () => {
    const full = new Error('ENOSPC: no space left on device');
    for (const said of [
      journalNotBegun(journal, full).message,
      journalNotBegun(journal, stop).message,
      removalNotKept(journal, full).message,
      journalCutLine('TGT', journal, full.message, { unkept: [] }),
    ]) {
      expect(said).toContain(journal);
      expect(said).toContain('ENOSPC');
      expect(said).toContain('Free some space on that disk');
    }
    expect(journalNotBegun(journal, full).message).toContain('Nothing was written');
    expect(removalNotKept(journal, full).message).toContain('Nothing was deleted');
  });

  it('drops with a journal its run let go how its part ended, the key it made names up with and the addresses it gave', () => {
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-dropped-journal-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', folder);
    try {
      for (const dir of ['forge-runs', 'keys']) mkdirSync(join(folder, dir));
      const path = join(folder, 'forge-runs', 'run-1.ndjson');
      const files = filesOfAJournal(path);
      expect(files.map((file) => relative(folder, file))).toEqual([
        join('forge-runs', 'run-1.ndjson'),
        join('forge-runs', 'run-1.end.json'),
        join('keys', 'run-1.masking-key'),
        join('keys', 'run-1.made-up-addresses'),
      ]);
      for (const file of files) writeFileSync(file, 'x');
      dropJournal(path);
      expect(readdirSync(folder, { recursive: true }).sort()).toEqual(['forge-runs', 'keys']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
