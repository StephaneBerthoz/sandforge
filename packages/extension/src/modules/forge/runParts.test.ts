import { describe, expect, it } from 'vitest';

import { foundBeforeLine, leftAfterLine, stampsKeptLine } from './changedAtResume.js';
import { jobEndedLine } from './ForgeRunStore.js';
import { laterPartOf, laterPartsOf, machineSpanOf, runPartsSaid } from './runParts.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const at = (time: string): string => `2026-10-01T${time}.000Z`;
const USER = id('005', 1);

async function* linesOf(lines: readonly unknown[]): AsyncGenerator<string> {
  for (const line of lines) yield typeof line === 'string' ? line : JSON.stringify(line);
}

/** A run cut at 10:00:05 and taken up at 10:02:00 by a part killed in its updates. */
const JOURNAL = [
  { run: { journalId: 'run', targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
  { part: { n: 0, startedAt: at('10:00:00') } },
  ['e', id('001', 7), id('001', 907), 'Account'],
  ['x', '0.1', 'Opportunity', at('10:00:02'), ['Name'], [[id('006', 1), 'f']], []],
  ['c', id('006', 1), id('006', 901), 'Opportunity'],
  ['a', '0.1'],
  { end: { status: 'cancelled', forgeId: 'run#0', at: at('10:00:05') } },
  { part: { n: 1, startedAt: at('10:02:00') } },
  stampsKeptLine(USER),
  ['e', id('01s', 1), id('01s', 901), ''],
  ['e', id('00K', 1), id('00K', 901), 'OpportunityContactRole'],
  // Linked to, then written after all: the run's own.
  ['e', id('0Q0', 1), id('0Q0', 900), 'Quote'],
  ['x', '1.1', 'Quote', at('10:02:01'), ['Name'], [[id('0Q0', 1), 'f']], []],
  ['c', id('0Q0', 1), id('0Q0', 901), 'Quote'],
  ['a', '1.1'],
  foundBeforeLine(
    1,
    [{ id: id('006', 901), at: at('10:00:02'), by: USER }],
    new Date(at('10:02:06')),
  ),
  ['p', id('006', 901), 'SyncedQuoteId'],
  leftAfterLine(1, [{ id: id('006', 901), at: at('10:02:06') }]),
  '["e","cut as it was wri',
];

describe('runPartsSaid', () => {
  it('says of each part when it ran, what it linked to but for the first, and what it wrote to', async () => {
    const [first, second] = await runPartsSaid(linesOf(JOURNAL));

    expect(first).toEqual({
      part: 0,
      linked: [],
      wrote: [],
      startedAt: at('10:00:00'),
      endedAt: at('10:00:05'),
    });
    expect(second).toEqual({
      part: 1,
      linked: [id('00K', 901)],
      wrote: [id('006', 901)],
      stamped: [{ id: id('006', 901), from: at('10:00:02'), by: USER, to: at('10:02:06') }],
      startedAt: at('10:02:00'),
      endedAt: at('10:02:01'),
      lastSentAt: at('10:02:06'),
    });
  });

  it('ends a part killed as it published its articles at the last one it sent', async () => {
    const [cut] = await runPartsSaid(
      linesOf([
        { part: { n: 0, startedAt: at('10:00:00') } },
        ['x', '0.1', 'Knowledge__kav', at('10:00:02'), ['Title'], [[id('ka0', 1), 'f']], []],
        ['c', id('ka0', 1), id('ka0', 901), 'Knowledge__kav'],
        ['a', '0.1'],
        ['v', 'Knowledge__kav', id('ka0', 901), at('10:09:00')],
        { part: { n: 1, startedAt: at('11:00:00') } },
      ]),
    );

    expect(cut).toMatchObject({ endedAt: at('10:09:00'), wrote: [id('ka0', 901)] });
  });

  it('says what the Bulk API job a part was killed during wrote, for a removal of the part to read', async () => {
    const [part] = await runPartsSaid(
      linesOf([
        { part: { n: 0, startedAt: at('10:00:00') } },
        ['x', '0.1', 'Case', at('10:00:02'), ['Subject'], [[id('500', 1), 'f']], []],
        ['c', id('500', 1), id('500', 901), 'Case', 'found'],
        jobEndedLine('0.1', id('750', 1), at('10:08:00'), at('10:08:01')),
      ]),
    );

    expect(part).toMatchObject({
      stoppedAt: at('10:00:02'),
      jobEndedAt: at('10:08:00'),
      landedLate: ['Case'],
    });
    expect(part && machineSpanOf(part)).toMatchObject({
      runStoppedAt: new Date(at('10:00:02')),
      writtenUntil: new Date(at('10:08:00')),
      landedLate: ['Case'],
    });
  });

  it('reads no part of a journal that begins none', async () => {
    expect(await runPartsSaid(linesOf(JOURNAL.slice(0, 1)))).toEqual([]);
  });
});

describe('laterPartOf and laterPartsOf', () => {
  it('hands a removal of the first part what the second wrote to and linked to, with when it ran', async () => {
    const parts = await runPartsSaid(linesOf(JOURNAL));

    expect(laterPartsOf(parts, 0)).toEqual([
      {
        span: { runRecordedAt: new Date(at('10:02:01')), runDurationMs: 1_000 },
        lastSentAt: new Date(at('10:02:06')),
        wrote: [id('006', 901)],
        linked: [id('00K', 901)],
        stamped: parts[1]?.stamped,
      },
    ]);
    expect(laterPartsOf(parts, 1)).toEqual([]);
  });

  it('leaves out a part that wrote to nothing of the others, and one that says no end nor a write it kept the dates of', () => {
    expect(
      laterPartOf({ part: 1, linked: [], wrote: [], endedAt: at('10:02:01') }),
    ).toBeUndefined();
    expect(laterPartOf({ part: 1, linked: [], wrote: [id('006', 901)] })).toBeUndefined();
  });
});
