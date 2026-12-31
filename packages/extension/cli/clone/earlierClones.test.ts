import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeGraph } from '@sandforge/shared';
import type { PagedReads } from '../../src/core/common/soqlQueryHelper.js';
import {
  journalRemovalPlan,
  removalsPath,
  runKey,
} from '../../src/modules/forge/cloneRunRemovals.js';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { clonesBetween, SecondClone, type CloneAsked, type ClonePair } from './earlierClones.js';

const SOURCE = '00D000000000001AAA';
const OTHER_SOURCE = '00D000000000003AAA';
const TARGET = '00D000000000002AAA';
const ACCOUNT = '001000000000001AAA';
const COPY = '001000000009001AAA';

const PAIR: ClonePair = { source: 'SRC', sourceId: SOURCE, target: 'TGT', targetId: TARGET };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-earlier-clones-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Keep the journal of a clone of the account, as a run leaves it. */
async function keep(
  id: string,
  startedAt: string,
  {
    source = 'SRC',
    sourceId,
    target = TARGET,
    answered,
    lost,
  }: Partial<Record<'source' | 'sourceId' | 'target' | 'answered' | 'lost', string>> = {},
): Promise<void> {
  const journals = nodeRunJournal(dir);
  await journals.begin(id, target, new Date(startedAt), {
    sourceOrgId: source,
    ...(sourceId === undefined ? {} : { sourceSalesforceOrgId: sourceId }),
    ...(answered === undefined ? {} : { targetSalesforceOrgId: answered }),
    fingerprint: 'a'.repeat(64),
  });
  const store = journals.open(id);
  // A Bulk API job of it the clone never read back, or the account it created.
  if (lost !== undefined) {
    const at = new Date(startedAt);
    store.beginPart(at);
    const rows = [{ sourceId: lost, fingerprint: 'f' }];
    store.jobOpened(store.sent('Account', ['Name'], rows, at), '750000000000001AAA');
  } else store.setMapping('created', ACCOUNT, COPY, 'Account');
  store.close();
}

async function found(pair: ClonePair = PAIR): Promise<string[]> {
  const starts: string[] = [];
  for await (const { startedAt } of clonesBetween(dir, pair)) starts.push(startedAt);
  return starts;
}

describe('clonesBetween', () => {
  it('finds none where no clone kept a journal', async () => {
    expect(await found()).toEqual([]);
  });

  it('gives the clones into that target from that source, the newest first, and the line that deletes each', async () => {
    await keep('older', '2026-12-01T10:00:00.000Z');
    await keep('newer', '2026-12-02T10:00:00.000Z');
    await keep('elsewhere', '2026-12-03T10:00:00.000Z', { target: '00D000000000009AAA' });
    await keep('from-another', '2026-12-04T10:00:00.000Z', { source: 'DEV' });

    const clones = [];
    for await (const clone of clonesBetween(dir, PAIR)) clones.push(clone);

    expect(clones.map(({ startedAt }) => startedAt)).toEqual([
      '2026-12-02T10:00:00.000Z',
      '2026-12-01T10:00:00.000Z',
    ]);
    expect(clones[0]).toMatchObject({
      left: [{ objectApiName: 'Account', ids: [COPY] }],
      tables: [{ [ACCOUNT]: COPY }],
      takeBack: expect.stringMatching(
        /clone(?:\.ts)? --remove \S*newer\.ndjson\S* --target TGT --preview$/,
      ),
    });
  });

  it('knows a source by its Organization Id, whatever alias names it', async () => {
    await keep('same-org', '2026-12-01T10:00:00.000Z', { source: 'OLD-NAME', sourceId: SOURCE });
    // The alias now names another org than it did then.
    await keep('same-alias', '2026-12-02T10:00:00.000Z', { sourceId: OTHER_SOURCE });

    expect(await found()).toEqual(['2026-12-01T10:00:00.000Z']);
    expect(await found({ ...PAIR, sourceId: undefined })).toEqual(['2026-12-02T10:00:00.000Z']);
  });

  it('knows a target by the Id it answered with, not the one the panel registered it with', async () => {
    const REGISTERED = '00D000000000008AAA';
    const now = { target: REGISTERED, answered: TARGET };
    await keep('refreshed-since', '2026-12-01T10:00:00.000Z', now);
    // Of the org that sandbox was, which kept the Id for its name.
    const before = { target: TARGET, answered: REGISTERED };
    await keep('of-before', '2026-12-02T10:00:00.000Z', before);

    expect(await found()).toEqual(['2026-12-01T10:00:00.000Z']);
  });
});

describe('SecondClone', () => {
  const holding = (held: number) => {
    const query = vi.fn(async () => ({ totalSize: held, done: true, records: [] }));
    return { query, reads: { query, queryMore: vi.fn() } as unknown as PagedReads };
  };

  const second = (target: PagedReads, args: Partial<CloneAsked['args']> = {}): SecondClone =>
    new SecondClone({
      args: {
        source: 'SRC',
        target: 'TGT',
        json: true,
        yes: false,
        dryRun: false,
        rehearse: false,
        ...args,
      },
      journalDir: dir,
      sourceId: SOURCE,
      targetId: TARGET,
      wholeOrg: false,
      graph: { nodes: [{ objectApiName: 'Account', level: 0 }] } as unknown as ForgeGraph,
      config: {},
      upsertKeys: undefined,
      target,
    });

  const boundary = { objects: [{ objectApiName: 'Account', rows: [{ Id: ACCOUNT }] }] };
  const never = new AbortController().signal;

  it('refuses the clone after the refusals it has already, and gives what it found', async () => {
    await keep('before', '2026-12-01T10:00:00.000Z');
    const again = second(holding(1).reads);

    expect(await again.look(boundary)).toEqual([]);
    const refusals = await again.refusals([{ code: 'OTHER', message: 'x' }], never);

    expect(refusals.map(({ code }) => code)).toEqual(['OTHER', 'SECOND_COPY_UNCONFIRMED']);
    expect(again.json()).toMatchObject({
      earlierCopies: { objects: [{ objectApiName: 'Account', count: 1 }], asked: true },
    });
  });

  it('refuses the clone of a record the last one sent in a job it never read back, and lists it by its sweep', async () => {
    await keep('before', '2026-12-01T10:00:00.000Z', { lost: ACCOUNT });
    const target = holding(1);
    const again = second(target.reads);

    // Nothing was said of it: the journal names no record of that account.
    expect(await again.look(boundary)).toEqual([]);
    const [refusal] = await again.refusals([], never);

    expect(refusal?.code).toBe('SECOND_COPY_UNCONFIRMED');
    expect(refusal?.message).toContain(
      'got no answer for Account (1) it sent, which TGT may hold. This one inserts them again.',
    );
    expect(refusal?.message).toContain(
      '--target TGT --sweep-list lists them, and --sweep in place',
    );
    expect(again.json()).toMatchObject({
      earlierCopies: { objects: [], mayHold: [{ objectApiName: 'Account', count: 1 }] },
    });
    expect(target.query).not.toHaveBeenCalled();
  });

  it('refuses the clone of an opportunity an older clone copied, whatever the last one lost of its account', async () => {
    const [DEAL, DEAL_COPY] = ['006000000000001AAA', '006000000009001AAA'];
    await keep('older', '2026-12-01T10:00:00.000Z');
    const store = nodeRunJournal(dir).open('older');
    store.setMapping('created', DEAL, DEAL_COPY, 'Opportunity');
    store.close();
    // Another deal of the same account: its account alone was sent, in a job never read back.
    await keep('newer', '2026-12-02T10:00:00.000Z', { lost: ACCOUNT });
    const again = second(holding(1).reads, {
      tables: [{ objectApiName: 'Opportunity' }],
    });

    await again.look({
      objects: [
        { objectApiName: 'Account', rows: [{ Id: ACCOUNT }] },
        { objectApiName: 'Opportunity', rows: [{ Id: DEAL }] },
      ],
    });
    const [refusal] = await again.refusals([], never);

    // The last one alone was told, whose account is not asked for: the deal went in twice.
    expect(refusal?.code).toBe('SECOND_COPY_UNCONFIRMED');
    expect(refusal?.message).toContain(
      'started 2026-12-02 10:00 UTC, got no answer for Account (1)',
    );
    expect(refusal?.message).toContain(
      'An earlier one, started 2026-12-01 10:00 UTC, created some still in TGT: Account (1), Opportunity (1).',
    );
    expect(refusal?.message).toMatch(
      /for the one started 2026-12-02 10:00 UTC, \S.*newer\.ndjson\S* --target TGT --sweep-list lists them, .*; for the one started 2026-12-01 10:00 UTC, \S.*older\.ndjson\S* --target TGT --preview/,
    );
    expect(again.json()).toMatchObject({
      earlierCopies: { asked: true, olderRuns: [{ startedAt: '2026-12-01T10:00:00.000Z' }] },
    });
  });

  it('says nothing of such a job of other records, nor once a removal went through that clone', async () => {
    await keep('before', '2026-12-01T10:00:00.000Z', { lost: '001000000000005AAA' });
    const other = second(holding(1).reads);
    await other.look(boundary);
    expect(await other.refusals([], never)).toEqual([]);

    await keep('removed', '2026-12-02T10:00:00.000Z', { lost: ACCOUNT });
    const path = join(dir, 'forge-runs', 'removed.ndjson');
    const journal = await nodeRunJournal(dir, { readOnly: true }).readAt(path, 'all');
    if (!journal) throw new Error('the journal does not read');
    writeFileSync(
      removalsPath(path),
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(journalRemovalPlan(journal)),
        removalStamps: {},
        removalSpans: [],
      }),
    );
    const again = second(holding(1).reads);
    await again.look(boundary);
    expect(await again.refusals([], never)).toEqual([]);
  });

  it('refuses under --yes, which answers the question of the clone and not this one', async () => {
    await keep('before', '2026-12-01T10:00:00.000Z');
    const again = second(holding(1).reads, { json: false, yes: true });

    await again.look(boundary);

    expect(await again.refusals([], never)).toMatchObject([{ code: 'SECOND_COPY_UNCONFIRMED' }]);
  });

  it.each([
    ['a rehearsal, which keeps nothing', { rehearse: true }],
    ['a run taken up again, asked as it began', { resume: 'run.ndjson' }],
  ])('asks nothing of %s', async (_label, args) => {
    await keep('before', '2026-12-01T10:00:00.000Z');
    const target = holding(1);
    const again = second(target.reads, args);

    expect(await again.look(boundary)).toEqual([]);
    expect(await again.refusals([], never)).toEqual([]);
    expect(target.query).not.toHaveBeenCalled();
  });

  it('says that the journals could not be read, and stops nothing for it', async () => {
    // A file where their folder should be.
    writeFileSync(join(dir, 'forge-runs'), '');
    const again = second(holding(1).reads);

    expect(await again.look(boundary)).toEqual([
      expect.stringContaining('so whether one already copied these records is not known'),
    ]);
    expect(await again.refusals([], never)).toEqual([]);
  });
});
