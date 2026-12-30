import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import {
  countedByPartsOf,
  laterPartsOf,
  machineSpanOf,
  runPartsOf,
  spansOf,
  spanToTakeOf,
  stillLeft,
  type RunPart,
} from './cloneRunParts';
import { partsTaken } from './clone/remove.js';
import { lastModifiedLine } from '../src/modules/forge/changedWhileWriting.js';
import { changedAsItWroteLine } from '../src/modules/forge/journalChanges.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const at = (time: string): string => `2026-10-01T${time}.000Z`;

describe('the parts of a run cut and taken up, read from its journal', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clone-run-parts-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function journal(lines: unknown[]): string {
    const path = join(dir, 'run.ndjson');
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8');
    return path;
  }

  it('says what each part created, linked to, wrote beyond its records, and when it ran', async () => {
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['x', '0.1', 'Opportunity', at('10:00:02'), ['Name'], [[id('006', 1), 'f']], []],
      ['c', id('006', 1), id('006', 901), 'Opportunity'],
      ['a', '0.1'],
      { end: { status: 'cancelled', forgeId: 'run#0', at: at('10:00:05') } },
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['e', id('01s', 1), id('01s', 901), ''],
      ['x', '1.1', 'Quote', at('10:02:01'), ['Name'], [[id('0Q0', 1), 'f']], []],
      ['c', id('0Q0', 1), id('0Q0', 901), 'Quote'],
      ['a', '1.1'],
      ['p', id('006', 901), 'SyncedQuoteId'],
      ['e', id('00K', 1), id('00K', 901), 'OpportunityContactRole'],
      ['g', 'Order', id('801', 901)],
      'not a line the journal writes',
      ['x', '1.2', 'OpportunityLineItem', at('10:02:03'), ['Name'], [[id('00k', 1), 'f']], []],
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    expect(parts).toEqual([
      {
        part: 0,
        created: [{ objectApiName: 'Opportunity', ids: [id('006', 901)] }],
        linked: [],
        wrote: [],
        startedAt: at('10:00:00'),
        endedAt: at('10:00:05'),
      },
      {
        part: 1,
        created: [{ objectApiName: 'Quote', ids: [id('0Q0', 901)] }],
        // The standard price book, matched, names no object: not the run's to read.
        linked: [id('00K', 901)],
        wrote: [id('006', 901), id('801', 901)],
        startedAt: at('10:02:00'),
        // A part killed as it wrote: its last call.
        endedAt: at('10:02:03'),
      },
    ]);
  });

  it('counts to a part what a Bulk API job of it wrote that no row was matched to, once, and not what a row was matched to since', async () => {
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('500', 1), id('500', 901), 'Case'],
      ['n', 'Case', [id('500', 902), id('500', 903)]],
      ['n', 'Task', [id('00T', 901)]],
      { end: { status: 'cancelled', forgeId: 'run#0', at: at('10:00:05') } },
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['c', id('500', 3), id('500', 903), 'Case'],
      ['n', 'Case', [id('500', 902)]],
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    expect(parts.map((part) => part.created)).toEqual([
      [
        { objectApiName: 'Task', ids: [id('00T', 901)] },
        { objectApiName: 'Case', ids: [id('500', 901), id('500', 902)] },
      ],
      [{ objectApiName: 'Case', ids: [id('500', 903)] }],
    ]);
  });

  it('ends a part killed once its Bulk API job was closed no earlier than the job, read back since', async () => {
    // Killed as the org said the job closed; the job wrote its cases for 30
    // seconds more, and the resume kept when it ended, on the org's clock
    // and on this machine's, before its own part began.
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('16:05:15') } },
      { part: { n: 0, startedAt: at('16:05:15') } },
      ['c', id('001', 1), id('001', 901), 'Account'],
      ['x', '0.6', 'Case', at('16:07:00'), ['Status'], [[id('500', 1), 'f', '', 'k']], []],
      ['j', '0.6', '750000000000001AAA'],
      ['d', '0.6', '750000000000001AAA', '2026-11-13T16:07:33.000Z', at('16:07:31')],
      ['c', id('500', 1), id('500', 901), 'Case', 'found-owed'],
      ['a', '0.6'],
      { part: { n: 1, startedAt: at('16:20:00') } },
    ]);

    const [cut] = await runPartsOf(path, nodeRunJournal(dir));

    expect(cut).toMatchObject({
      part: 0,
      startedAt: at('16:05:15'),
      endedAt: at('16:07:31'),
      jobEndedAt: '2026-11-13T16:07:33.000Z',
    });
    // Ended with its last write, it ends no earlier than the job as the org
    // dated it: the platform makes records under the job's last batch after it.
    expect(machineSpanOf(cut)).toEqual({
      runRecordedAt: new Date(at('16:07:31')),
      runDurationMs: 136_000,
      endedByItsWrites: true,
      writtenUntil: new Date('2026-11-13T16:07:33.000Z'),
      runStoppedAt: new Date(at('16:07:00')),
      landedLate: ['Case'],
    });
  });

  it('ends a part killed as it published its articles at the last one it sent', async () => {
    // Ended at its last insert, its removal read the articles it had published
    // since as changed by someone, and left them online.
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['x', '0.1', 'Knowledge__kav', at('10:00:02'), ['Title'], [[id('ka0', 1), 'f']], []],
      ['c', id('ka0', 1), id('ka0', 901), 'Knowledge__kav'],
      ['c', id('ka0', 2), id('ka0', 902), 'Knowledge__kav'],
      ['a', '0.1'],
      ['v', 'Knowledge__kav', id('ka0', 901), at('10:00:04')],
      ['g', 'Knowledge__kav', id('ka0', 901)],
      ['v', 'Knowledge__kav', id('ka0', 902), at('10:09:00')],
      { part: { n: 1, startedAt: at('11:00:00') } },
    ]);

    const [cut] = await runPartsOf(path, nodeRunJournal(dir));

    expect(cut).toMatchObject({
      endedAt: at('10:09:00'),
      wrote: [id('ka0', 901), id('ka0', 902)],
    });
  });

  it('names the records of a call a part was killed during, found since, for its removal to read when it landed', async () => {
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), id('001', 901), 'Account'],
      ['x', '0.2', 'Case', at('10:00:03'), ['Status'], [[id('500', 1), 'f']], []],
      ['c', id('500', 1), id('500', 901), 'Case', 'found-owed'],
      ['c', id('500', 2), id('500', 902), 'Case', 'found'],
      ['a', '0.2'],
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['c', id('500', 3), id('500', 903), 'Case'],
      { end: { status: 'success', forgeId: 'run#1', at: at('10:02:05') } },
    ]);

    const [killed, resumed] = await runPartsOf(path, nodeRunJournal(dir));

    const foundSince = [{ objectApiName: 'Case', ids: [id('500', 901), id('500', 902)] }];
    expect(killed?.foundSince).toEqual(foundSince);
    // Its end stays its last line's: what someone changed before the call landed is theirs.
    expect(machineSpanOf(killed)).toEqual({
      runRecordedAt: new Date(at('10:00:03')),
      runDurationMs: 3_000,
      endedByItsWrites: true,
      foundSince,
    });
    expect(resumed).not.toHaveProperty('foundSince');
  });

  it('ends a part its window closed under at its last call, not when a window found it interrupted', async () => {
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['x', '0.1', 'Account', at('10:00:03'), ['Name'], [[id('001', 1), 'f']], []],
      ['c', id('001', 1), id('001', 901), 'Account'],
      ['a', '0.1'],
      { end: { status: 'interrupted', forgeId: 'run#0', at: at('11:30:00') } },
      { part: { n: 1, startedAt: at('11:31:00') } },
    ]);

    const [cut] = await runPartsOf(path, nodeRunJournal(dir));

    expect(cut).toMatchObject({ startedAt: at('10:00:00'), endedAt: at('10:00:03') });
  });

  it('takes a part that kept no time of its calls as over when it began, and none that says no time at all', async () => {
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), id('001', 901), 'Account'],
      { end: { status: 'interrupted', forgeId: 'run#0', at: at('11:30:00') } },
      { part: { n: 1 } },
      ['c', id('001', 2), id('001', 902), 'Account'],
    ]);

    const [cut, undated] = await runPartsOf(path, nodeRunJournal(dir));

    expect(machineSpanOf(cut)).toBeUndefined();
    expect(spanToTakeOf(cut)).toEqual({
      runRecordedAt: new Date(at('10:00:00')),
      runDurationMs: 0,
      endedByItsWrites: true,
    });
    expect(spanToTakeOf(undated)).toBeUndefined();
    // One that says when it ended is read so.
    const dated = { ...cut, endedAt: at('10:00:05') };
    expect(spanToTakeOf(dated)).toEqual(machineSpanOf(dated));
  });

  it('says of each part who last modified its records as it ended, for the removal of any to read', async () => {
    const lastModified = [
      {
        objectApiName: 'Account',
        records: 1,
        by: [{ userId: '005000000000002AAA', records: 1, soon: 0 }],
      },
    ];
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), id('001', 901), 'Account'],
      JSON.parse(lastModifiedLine(lastModified)),
      { end: { status: 'cancelled', forgeId: 'run#0', at: at('10:00:05') } },
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['c', id('003', 1), id('003', 901), 'Contact'],
      { end: { status: 'success', forgeId: 'run#1', at: at('10:02:05') } },
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    expect(parts.map((part) => part.lastModified)).toEqual([lastModified, undefined]);
    expect(machineSpanOf(parts[0])?.lastModified).toEqual(lastModified);
  });

  it('says of each part the records someone changed as it wrote, for the removal of any to read', async () => {
    const [account, contact] = [id('001', 901), id('003', 901)];
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), account, 'Account'],
      { end: { status: 'cancelled', forgeId: 'run#0', at: at('10:00:05') } },
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['c', id('003', 1), contact, 'Contact'],
      ['p', account, 'ParentId'],
      JSON.parse(changedAsItWroteLine([contact])),
      JSON.parse(changedAsItWroteLine([account])),
      { end: { status: 'success', forgeId: 'run#1', at: at('10:02:05') } },
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    expect(parts.map((part) => part.changedAsItWrote)).toEqual([undefined, [contact, account]]);
    expect(machineSpanOf(parts[0])?.changedAsItWrote).toBeUndefined();
    expect(machineSpanOf(parts[1])?.changedAsItWrote).toEqual([contact, account]);
    // To the removal of the first part alone, the second says it with what it wrote.
    expect(laterPartsOf(parts, 0).map(({ span }) => span.changedAsItWrote)).toEqual([
      [contact, account],
    ]);
  });

  it('says of each part how its writes found and left the records of the parts before it, or that it kept nothing of it', async () => {
    const user = '005000000000001AAA';
    const account = id('001', 901);
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), account, 'Account'],
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['m', user],
      ['m', '1', [[account, at('10:01:00'), user]], at('10:02:01')],
      ['l', '1', [[account, at('10:02:01')]]],
      { end: { status: 'cancelled', forgeId: 'run#1', at: at('10:02:05') } },
      { part: { n: 2, startedAt: at('10:04:00') } },
      ['m', user],
      ['x', '2.1', 'Case', at('10:04:01'), ['Status'], [[id('500', 1), 'f']], []],
      ['m', '1', [], at('10:04:40')],
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    const stamped = [{ id: account, from: at('10:01:00'), by: user, to: at('10:02:01') }];
    expect(parts.map((part) => part.stamped)).toEqual([undefined, stamped, []]);
    // Killed as it updated: that write may have landed since, but what it had
    // created before is read against its last call.
    expect(parts[2]).toMatchObject({ endedAt: at('10:04:01'), lastSentAt: at('10:04:40') });
    // A part that kept nothing to say is one all the same: it wrote under none of them.
    const later = laterPartsOf(parts, 0);
    expect(later.map((part) => part.stamped)).toEqual([stamped, []]);
    expect(later[1]).toMatchObject({
      span: { runRecordedAt: new Date(at('10:04:01')) },
      lastSentAt: new Date(at('10:04:40')),
    });
  });

  it('reads a part killed in its updates, having sent no call, for what these left, and not for what it linked to', async () => {
    const user = '005000000000001AAA';
    const account = id('001', 901);
    const path = journal([
      { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
      { part: { n: 0, startedAt: at('10:00:00') } },
      ['c', id('001', 1), account, 'Account'],
      { part: { n: 1, startedAt: at('10:02:00') } },
      ['m', user],
      ['e', id('00T', 1), id('00T', 901), 'Task'],
      ['m', '1', [[account, at('10:00:01'), user]], at('10:08:00')],
    ]);

    const parts = await runPartsOf(path, nodeRunJournal(dir));

    expect(machineSpanOf(parts[1])).toBeUndefined();
    expect(laterPartsOf(parts, 0)).toEqual([
      {
        span: { runRecordedAt: new Date(at('10:08:00')), runDurationMs: 0 },
        lastSentAt: new Date(at('10:08:00')),
        wrote: [],
        linked: [],
        stamped: [
          { id: account, from: at('10:00:01'), by: user, to: at('10:00:01'), unanswered: true },
        ],
      },
    ]);
  });

  it('reads no parts of a journal that is not there, or not a run', async () => {
    expect(await runPartsOf(join(dir, 'none.ndjson'), nodeRunJournal(dir))).toEqual([]);
    expect(await runPartsOf(journal([{ not: 'a run' }]), nodeRunJournal(dir))).toEqual([]);
  });
});

describe('what a removal of one part is handed of the others', () => {
  const part = (n: number, fields: Partial<RunPart> = {}): RunPart => ({
    part: n,
    created: [],
    linked: [],
    wrote: [],
    startedAt: at(`10:0${n * 2}:00`),
    endedAt: at(`10:0${n * 2}:05`),
    ...fields,
  });

  it('dates a part by its lines, on this machine clock, for its removal to end it with its last write as the org dated it', () => {
    expect(machineSpanOf(part(1))).toEqual({
      runRecordedAt: new Date(at('10:02:05')),
      runDurationMs: 5_000,
      endedByItsWrites: true,
    });
    expect(machineSpanOf(part(1, { endedAt: undefined }))).toBeUndefined();
  });

  it('names the later parts that wrote to or linked records, and none before', () => {
    const parts = [
      part(0, { wrote: [id('006', 1)] }),
      part(1, { wrote: [id('006', 2)], linked: [id('00K', 2)] }),
      part(2),
      part(3, { wrote: [id('006', 3)], endedAt: undefined }),
    ];

    expect(laterPartsOf(parts, 0)).toEqual([
      {
        span: { runRecordedAt: new Date(at('10:02:05')), runDurationMs: 5_000 },
        wrote: [id('006', 2)],
        linked: [id('00K', 2)],
      },
    ]);
    expect(laterPartsOf(parts, 1)).toEqual([]);
  });

  it('keeps of a plan what the run still has in the org, by either length of id', () => {
    const plan = [
      { objectApiName: 'Opportunity', ids: [id('006', 1), id('006', 2)] },
      { objectApiName: 'Account', ids: [id('001', 1)] },
    ];

    expect(stillLeft(plan, undefined)).toEqual(plan);
    expect(stillLeft(plan, [id('006', 2).slice(0, 15)])).toEqual([
      { objectApiName: 'Opportunity', ids: [id('006', 2)] },
    ]);
    expect(stillLeft(plan, [])).toEqual([]);
  });

  it('keeps of a plan a record the journal that says what is left does not name', () => {
    const plan = [{ objectApiName: 'Contact', ids: [id('003', 1), id('003', 2)] }];
    const named = [{ objectApiName: 'Contact', ids: [id('003', 1).slice(0, 15)] }];

    expect(stillLeft(plan, [], named)).toEqual([{ objectApiName: 'Contact', ids: [id('003', 2)] }]);
    expect(stillLeft(plan, [], plan)).toEqual([]);
  });

  it('lists every removal span once, in the order they ran', () => {
    const first = { first: at('11:00:00'), last: at('11:00:20'), userId: '005000000000001AAA' };
    const second = { first: at('12:00:00'), last: at('12:00:20'), userId: '005000000000001' };

    expect(
      spansOf([second], undefined, [first, { ...second, userId: '005000000000001AAA' }]),
    ).toEqual([first, second]);
  });
});

describe('what one removal takes of a run in parts', () => {
  const RUN_SPAN = { runStartedAt: new Date(at('10:00:01')), runEndedAt: new Date(at('10:04:03')) };
  const accounts = [{ objectApiName: 'Account', ids: [id('001', 1)] }];
  const quotes = [{ objectApiName: 'Quote', ids: [id('0Q0', 1)] }];
  const prices = [{ objectApiName: 'PricebookEntry', ids: [id('01u', 1)] }];
  const parts: RunPart[] = [accounts, quotes, prices].map((created, n) => ({
    part: n,
    created,
    linked: [],
    wrote: n === 1 ? [id('001', 1)] : [],
    startedAt: at(`10:0${n * 2}:00`),
    // The last part was killed before a line said when it wrote.
    ...(n < 2 ? { endedAt: at(`10:0${n * 2}:05`) } : {}),
  }));
  const stamps = { [id('001', 1)]: at('10:09:00') };
  const ran = (n: number) => ({
    runRecordedAt: new Date(at(`10:0${n * 2}:05`)),
    runDurationMs: 5_000,
    endedByItsWrites: true,
  });
  const resumed = {
    span: { runRecordedAt: new Date(at('10:02:05')), runDurationMs: 5_000 },
    wrote: [id('001', 1)],
    linked: [],
  };
  /** A part as every removal names it, with how many records it created. */
  const named = (part: number, created: ForgeRunObjectRecords[]) => ({
    part: String(part),
    created: created.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length })),
  });

  it('says what each part counted of who last modified its records, the one nothing is left of included', () => {
    const lastModified = [
      {
        objectApiName: 'Quote',
        records: quotes[0].ids.length,
        by: [{ userId: id('005', 7), records: 1, soon: 1 }],
      },
    ];
    const counted = parts.map((part) => (part.part === 1 ? { ...part, lastModified } : part));

    expect(countedByPartsOf({ parts: counted })).toEqual({
      countedByParts: {
        lastModified,
        created: [...prices, ...quotes, ...accounts].flatMap(({ ids }) => ids).length,
      },
    });
    // Of a run of one part, its own span says it.
    expect(countedByPartsOf({ parts: counted.slice(0, 1) })).toEqual({});
    expect(countedByPartsOf(undefined)).toEqual({});
  });

  it('is every part of the journal with records left, the last first, each over its own span', () => {
    const plan = [...prices, ...quotes, ...accounts];
    // It says when it began alone: what is dated later may be someone's change.
    const began = {
      runRecordedAt: new Date(at('10:04:00')),
      runDurationMs: 0,
      endedByItsWrites: true,
    };

    expect(
      partsTaken({ parts }, { plan, span: RUN_SPAN, ofItsSummary: false, stamps, created: plan }),
    ).toEqual({
      first: { plan: prices, span: began, ofPart: named(2, prices) },
      withParts: [
        { part: 1, taken: { plan: quotes, span: ran(1), ofPart: named(1, quotes) } },
        {
          part: 0,
          taken: {
            plan: accounts,
            span: ran(0),
            laterParts: [resumed],
            ofPart: named(0, accounts),
          },
        },
      ],
      alongside: [],
    });
    expect(
      partsTaken(
        { parts },
        { plan: accounts, span: RUN_SPAN, ofItsSummary: false, stamps, created: plan },
      ),
    ).toMatchObject({ first: { plan: accounts, span: ran(0) }, withParts: [] });
    // A part that says no time at all is read over the run's whole window.
    const unsaid = { ...parts[2], startedAt: undefined };
    expect(
      partsTaken(
        { parts: [parts[0], parts[1], unsaid] },
        { plan: prices, span: RUN_SPAN, ofItsSummary: false, stamps, created: plan },
      ),
    ).toMatchObject({ first: { plan: prices, span: RUN_SPAN }, withParts: [] });
  });

  it('is the part of the summary with what a removal of another left, the others beside it', () => {
    const run = {
      parts,
      part: 1,
      earlier: {
        removalStamps: stamps,
        removalSpans: [],
        removalLeft: [id('001', 1), id('0Q0', 1)],
        partsRemoved: [0],
      },
    };

    const ofQuotes = { span: RUN_SPAN, ofItsSummary: true, stamps, created: quotes };
    // Named by its place and all it created, whatever an earlier removal took of it.
    const first = { plan: quotes, span: RUN_SPAN, ofPart: named(1, quotes) };
    expect(partsTaken(run, { plan: quotes, ...ofQuotes })).toEqual({
      first,
      withParts: [
        {
          part: 0,
          taken: {
            plan: accounts,
            span: ran(0),
            laterParts: [resumed],
            ofPart: named(0, accounts),
          },
        },
      ],
      alongside: [],
    });
    expect(partsTaken(run, { plan: [], ...ofQuotes }).first).toEqual({ ...first, plan: [] });
    // Asked for no removal yet, the cut part is left where it is.
    expect(partsTaken({ parts, part: 1 }, { plan: quotes, ...ofQuotes })).toEqual({
      first,
      withParts: [],
      alongside: [{ plan: accounts, span: ran(0), removalStamps: stamps, laterParts: [resumed] }],
    });
  });

  it('is the plan alone of a run of one part, or whose journal is gone', () => {
    expect(
      partsTaken(undefined, {
        plan: [],
        span: RUN_SPAN,
        ofItsSummary: false,
        stamps,
        created: accounts,
      }),
    ).toEqual({
      first: { plan: [], span: RUN_SPAN, ofPart: named(0, accounts) },
      withParts: [],
      alongside: [],
    });
  });
});
