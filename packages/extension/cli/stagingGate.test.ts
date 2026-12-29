import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';

import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import type { PromptStreams } from './prompt.js';
import {
  removalToDo,
  removalUnconfirmed,
  runStagingStop,
  stagingArgsOf,
  stagingStop,
  stagingUnconfirmed,
  withKeptMark,
  type StagingAsk,
  type StagingRunAsk,
} from './stagingGate.js';

const ORG_ID = '00D000000000001AAA';

let store: string;

beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'sandforge-staging-gate-'));
});

afterEach(() => rmSync(store, { recursive: true, force: true }));

const ask = (over: Partial<StagingAsk> = {}): StagingAsk => ({
  act: 'emptying',
  target: 'UAT',
  organizationId: ORG_ID,
  deletes: 1,
  store,
  ...over,
});

const mark = (): Promise<void> => keepStagingMark(ORG_ID, true, { root: store });

/** A terminal on which `typedIn` is typed, or a CI step's stdin when it is not given. */
function streams(typedIn?: string): { io: PromptStreams; asked: () => string } {
  const input = new PassThrough();
  Object.assign(input, { isTTY: typedIn !== undefined ? true : undefined });
  if (typedIn !== undefined) input.write(`${typedIn}\n`);
  const output = new PassThrough();
  let asked = '';
  output.on('data', (chunk) => {
    asked += String(chunk);
  });
  return { io: { input, output }, asked: () => asked };
}

describe('what a command line asks of a sandbox marked Staging', () => {
  it('refuses a delete there from the first record, and nothing where the sandbox is not marked', async () => {
    await expect(stagingUnconfirmed(ask())).resolves.toBeUndefined();

    await mark();

    await expect(stagingUnconfirmed(ask())).resolves.toEqual({
      code: 'STAGING_UNCONFIRMED',
      message:
        'UAT is a sandbox marked Staging, which may hold real data. SandForge asks before an ' +
        'emptying deletes records there. Emptying refused; give --accept-staging to empty the ' +
        'objects picked all the same. No record was written.',
    });
  });

  it('holds the panel’s bound: nothing to delete is let through up to 10,000 records written', async () => {
    await mark();

    await expect(stagingUnconfirmed(ask({ deletes: 0 }))).resolves.toBeUndefined();
    await expect(stagingUnconfirmed(ask({ deletes: 0, others: 10_000 }))).resolves.toBeUndefined();
    await expect(stagingUnconfirmed(ask({ deletes: 0, others: 10_001 }))).resolves.toMatchObject({
      code: 'STAGING_UNCONFIRMED',
    });
  });

  it('goes on once the line gives --accept-staging, asking nothing', async () => {
    await mark();
    const { io, asked } = streams('no');
    const accepted = ask(stagingArgsOf(['--remove', 'run.json', '--accept-staging']));

    await expect(stagingUnconfirmed(accepted)).resolves.toBeUndefined();
    await expect(
      stagingStop(accepted, 'delete what the run created', { streams: io }),
    ).resolves.toBeUndefined();
    expect(asked()).toBe('');
    expect(stagingArgsOf(['--remove', 'run.json'])).toEqual({});
  });

  it('asks at a terminal, the alias typed, and goes no further on anything else', async () => {
    await mark();
    const yes = streams('UAT');
    const no = streams('y');

    await expect(
      stagingStop(ask(), 'delete what the run created', { streams: yes.io }),
    ).resolves.toBeUndefined();
    await expect(
      stagingStop(ask(), 'delete what the run created', { streams: no.io }),
    ).resolves.toEqual({ code: 'DECLINED', message: 'Nothing was deleted.' });
    expect(yes.asked()).toBe(
      'UAT is a sandbox marked Staging, which may hold real data. Type UAT to delete what the ' +
        'run created: ',
    );
  });

  it('says of a removal what it deletes and what it gives back, and no delete of one that has none', () => {
    expect(removalToDo({ deletes: 3 })).toBe('delete what the run created');
    expect(removalToDo({ deletes: 3, others: 2 })).toBe(
      'delete what the run created and give back what it changed',
    );
    expect(removalToDo({ deletes: 0, others: 12_000 })).toBe('give back what the run changed');
  });

  it('refuses where no terminal is there to answer, and asks nothing of a command stopped before', async () => {
    await mark();
    const { io, asked } = streams();
    const stop = new AbortController();

    await expect(stagingStop(ask(), 'empty them', { streams: io })).resolves.toMatchObject({
      code: 'STAGING_UNCONFIRMED',
    });
    stop.abort();
    await expect(
      stagingStop(ask(), 'empty them', { streams: io, stopped: stop.signal }),
    ).resolves.toBeUndefined();
    expect(asked()).toBe('');
  });
});

describe('a run that writes in a sandbox marked Staging', () => {
  const writing = (): StagingRunAsk => ({
    ...ask({ deletes: 0, others: 10_001 }),
    act: 'sync',
  });
  const REFUSED = { code: 'STAGING_UNCONFIRMED' };
  beforeEach(mark);

  it('is refused where nobody answers: with --json, on a dry run, without a terminal', async () => {
    const { io, asked } = streams('UAT');

    for (const at of [
      { json: true, streams: io },
      { json: false, dryRun: true, streams: io },
      { json: false, streams: streams().io },
    ]) {
      await expect(runStagingStop(writing(), at)).resolves.toMatchObject(REFUSED);
    }
    expect(asked()).toBe('');
    await expect(
      runStagingStop({ ...writing(), others: 10_000 }, { json: true }),
    ).resolves.toBeUndefined();
  });

  it('is asked about for deletions nobody counted, whatever it writes besides', async () => {
    await expect(
      runStagingStop({ ...writing(), others: 0, uncounted: true }, { json: true }),
    ).resolves.toMatchObject(REFUSED);
  });

  it('goes at a terminal once the alias is typed, and says nothing was written otherwise', async () => {
    const yes = streams('UAT');

    await expect(
      runStagingStop(writing(), { json: false, streams: yes.io }),
    ).resolves.toBeUndefined();
    expect(yes.asked()).toBe(
      'UAT is a sandbox marked Staging, which may hold real data. Type UAT to run the sync: ',
    );
    await expect(
      runStagingStop(writing(), { json: false, streams: streams('y').io }),
    ).resolves.toEqual({ code: 'DECLINED', message: 'Nothing was written.' });
  });

  it('refused already, is asked nothing at a terminal, and told this reason beside elsewhere', async () => {
    const { io, asked } = streams('UAT');

    await expect(
      runStagingStop(writing(), { json: false, refused: true, streams: io }),
    ).resolves.toBeUndefined();
    expect(asked()).toBe('');
    await expect(
      runStagingStop(writing(), { json: true, refused: true, streams: io }),
    ).resolves.toMatchObject(REFUSED);
  });

  it('goes no further once stopped while the question waited', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const stop = new AbortController();
    const asking = runStagingStop(writing(), {
      json: false,
      streams: { input, output: new PassThrough() },
      stopped: stop.signal,
    });
    setTimeout(() => stop.abort(), 5);

    await expect(asking).resolves.toEqual({
      code: 'RUN_CANCELLED',
      message: 'The run was stopped before its first write: nothing was written.',
    });
  });
});

describe('a removal in a sandbox marked Staging', () => {
  beforeEach(() => keepStagingMark(ORG_ID, true));
  afterEach(() => keepStagingMark(ORG_ID, false));

  const ids = (count: number): Array<{ ids: string[] }> => [
    { ids: Array.from({ length: count }, (_, i) => `003${i}`) },
  ];

  it('is asked about as soon as it has an object to delete records of', async () => {
    await expect(
      removalUnconfirmed({ target: 'UAT' }, { id: ORG_ID }, { delete: ['Contact'] }),
    ).resolves.toMatchObject({
      code: 'STAGING_UNCONFIRMED',
      message: expect.stringContaining('give --accept-staging to run the removal'),
    });
    await expect(
      removalUnconfirmed(
        { target: 'UAT', acceptStaging: true },
        { id: ORG_ID },
        { delete: ['Contact'] },
      ),
    ).resolves.toBeUndefined();
  });

  it('is let through without a word when it only gives values back, up to 10,000 records', async () => {
    const back = (count: number) =>
      removalUnconfirmed({ target: 'UAT' }, { id: ORG_ID }, {}, ids(count));

    await expect(back(10_000)).resolves.toBeUndefined();
    await expect(back(10_001)).resolves.toMatchObject({ code: 'STAGING_UNCONFIRMED' });
  });
});

describe('the mark on an org a host registers afresh', () => {
  const org = (orgType: SalesforceOrg['orgType']): SalesforceOrg =>
    ({ id: ORG_ID, orgId: ORG_ID, alias: 'UAT', orgType }) as SalesforceOrg;

  it('sets the one this machine keeps, and leaves an org it keeps none of as it was registered', async () => {
    const registry = { updateOrgMetadata: vi.fn() };
    const registered = org('Sandbox');

    await expect(withKeptMark(registry, registered, store)).resolves.toBe(registered);
    expect(registry.updateOrgMetadata).not.toHaveBeenCalled();

    await mark();
    await expect(withKeptMark(registry, registered, store)).resolves.toEqual({
      ...registered,
      staging: true,
    });
    expect(registry.updateOrgMetadata).toHaveBeenCalledWith({ ...registered, staging: true });
  });

  it('marks no org but a sandbox, as the editor marks none', async () => {
    await mark();
    const registry = { updateOrgMetadata: vi.fn() };
    const developer = org('Developer');

    await expect(withKeptMark(registry, developer, store)).resolves.toBe(developer);
    expect(registry.updateOrgMetadata).not.toHaveBeenCalled();
  });
});
