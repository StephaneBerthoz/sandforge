import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import type { ForgeSweepResult, FrozenOthersUnderKept } from '@sandforge/shared';
import { EnvWorld } from './testing/envWorld.js';
import { freezeDataset, type FrozenFixture } from './testing/frozenDataset.js';

/*
 * `sandforge-frozen load --reload` over a contact someone made by hand under
 * an account of the load, in an org that writes a relation to its account
 * with each contact, whose configuration deactivates contacts: the command's
 * own `main`, its load, its removal and its sweep through the panel's handler
 * on the memory org. The records are read in the org, never in what the
 * command says of them.
 */

const T0 = Date.parse('2026-11-03T09:00:00.000Z');

let dir: string;
let config: string;
let journalBefore: string | undefined;
let world: EnvWorld;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-by-hand-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
  const datasetDir = await freezeDataset(join(dir, 'dataset'), {
    accounts: 2,
    perAccount: 1,
    mark: 'loaded',
  });
  config = join(dir, 'frozen.json');
  writeFileSync(
    config,
    JSON.stringify({
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir: join(dir, 'sas'),
      datasetDir,
      undeletableObjects: { Contact: 'IsActive__c' },
    }),
  );
  world = new EnvWorld({ scratch: true, relatesContacts: true });
});

afterEach(() => {
  if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** What the test reads of the report a load posted. */
interface LoadReport {
  purge: {
    deactivated?: Record<string, number>;
    keptUnderDeactivated?: Record<string, number>;
    othersUnderKept?: FrozenOthersUnderKept;
  };
  sweeps?: Array<{ result?: ForgeSweepResult }>;
}

/** Run the command, `seconds` after the one before, and read its answer. */
async function frozen(seconds: number, ...line: string[]) {
  vi.setSystemTime(Date.now() + seconds * 1000);
  const [step, ...flags] = line;
  const run = await world.runner(
    'sandforge-frozen',
    [step, '--config', config, '--target', 'TGT', ...flags, '--yes', '--json'],
    new AbortController().signal,
  );
  const answer = JSON.parse(run.stdout) as {
    refused?: { code: string; message: string };
    posted: Array<{ type: string; payload: { report?: LoadReport } }>;
  };
  const report = answer.posted.find(({ type }) => type === 'frozen:load:response')?.payload.report;
  return { code: run.code, said: run.stderr, refused: answer.refused, report };
}

/** The contact made by hand under the first account loaded, as the org holds it. */
function byHand(active: boolean): { account: string; held: () => unknown } {
  const account = String(world.records('Account')[0]?.['Id']);
  const id = world.makeContact({ LastName: 'By hand', AccountId: account, IsActive__c: active });
  return {
    account,
    held: () => world.records('Contact').find((contact) => contact['Id'] === id),
  };
}

const accounts = (): unknown[] => world.records('Account').map((account) => account['Id']);

/** Make a person account of the last one loaded, with its contact, as the org writes both; read that contact. */
function lastAsPerson(): () => unknown {
  const account = String(accounts().at(-1));
  world.org.edit('Account', account, { IsPersonAccount: true });
  const id = world.makeContact({ LastName: 'Of the account', AccountId: account });
  world.org.edit('Contact', id, { IsPersonAccount: true });
  return () => world.records('Contact').find((contact) => contact['Id'] === id)?.['IsActive__c'];
}

describe('load --reload over a contact made by hand under an account of the load', () => {
  it('goes on over an inactive one, made since: the account stays, the contact is left as it is and counted as someone’s', async () => {
    const loaded = await frozen(0, 'load');
    expect(loaded.code, loaded.said).toBe(0);
    const first = await frozen(600, 'load', '--reload');
    vi.setSystemTime(Date.now() + 600_000);
    const { account, held } = byHand(false);
    const before = held();

    const second = await frozen(600, 'load', '--reload');

    // Refused, it named the relation Salesforce wrote with the contact.
    expect(first.code, first.said).toBe(0);
    expect(second.code, second.said).toBe(0);
    expect(second.refused).toBeUndefined();
    // Of the contacts the first reload deactivated, none is someone's.
    expect(first.report?.purge.othersUnderKept).toBeUndefined();
    expect(second.report?.purge.othersUnderKept).toEqual({ someones: { Contact: 1 }, untold: {} });
    expect(accounts()).toContain(account);
    expect(held()).toEqual(before);
  });

  it('with --sweep, leaves and names an inactive one made within the minute of the load, which it counts as someone’s', async () => {
    const loaded = await frozen(0, 'load');
    vi.setSystemTime(Date.now() + 5_000);
    const { account, held } = byHand(false);
    const before = held();

    const reloaded = await frozen(600, 'load', '--reload', '--sweep');

    expect(loaded.code, loaded.said).toBe(0);
    expect(reloaded.code, reloaded.said).toBe(0);
    expect(reloaded.report?.purge.othersUnderKept?.someones).toEqual({ Contact: 1 });
    expect(reloaded.report?.sweeps?.map((sweep) => sweep.result?.leftInPlace)).toEqual([
      [{ objectApiName: 'Contact', count: 1 }],
    ]);
    expect(accounts()).toContain(account);
    expect(held()).toEqual(before);
  });

  it('refuses over an active one, naming the contact and never its relation; the first way out it names leaves that contact as it is', async () => {
    const loaded = await frozen(0, 'load');
    vi.setSystemTime(Date.now() + 600_000);
    const { account, held } = byHand(true);
    const before = held();

    const refused = await frozen(600, 'load', '--reload');

    expect(loaded.code, loaded.said).toBe(0);
    expect(refused.code).toBe(1);
    expect(refused.refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(refused.refused?.message).toMatch(/Contact/);
    expect(refused.refused?.message).not.toMatch(/AccountContactRelation/);
    expect(refused.said).toContain('refused (REPLACE_LEAVES_RECORDS): A removal of the loads');
    expect(refused.refused?.message).toMatch(
      /not told to include these:[\s\S]*Or, for Account, deactivate[\s\S]*told to include them/,
    );
    expect(held()).toEqual(before);

    const removed = await frozen(60, 'remove');
    const again = await frozen(60, 'load');
    const later = await frozen(60, 'load', '--reload');

    expect(removed.code, removed.said).toBe(3);
    expect(again.code, again.said).toBe(0);
    // What stayed is the first load's still: a reload meets it again.
    expect(later.refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(accounts()).toContain(account);
    expect(held()).toEqual(before);
  });

  it('goes on once that contact is deactivated, the other way out it names', async () => {
    await frozen(0, 'load');
    vi.setSystemTime(Date.now() + 600_000);
    const { held } = byHand(true);
    const id = String((held() as { Id: string }).Id);
    const refused = await frozen(600, 'load', '--reload');
    world.org.edit('Contact', id, { IsActive__c: false });

    const reloaded = await frozen(600, 'load', '--reload');

    expect(refused.refused?.message).toMatch(/deactivate/);
    expect(reloaded.code, reloaded.said).toBe(0);
    expect(held()).toMatchObject({ LastName: 'By hand', IsActive__c: false });
  });

  it('deletes that contact by the last way out alone, which says so', async () => {
    await frozen(0, 'load');
    vi.setSystemTime(Date.now() + 600_000);
    const { account, held } = byHand(true);
    const refused = await frozen(600, 'load', '--reload');

    const removed = await frozen(60, 'remove', '--include-changed');
    const again = await frozen(60, 'load');

    expect(refused.refused?.message).toMatch(
      /are deleted too when the removal is told to include them/,
    );
    expect(removed.code, removed.said).toBe(0);
    expect(again.code, again.said).toBe(0);
    expect(accounts()).not.toContain(account);
    expect(held()).toBeUndefined();
  });

  it('counts the contact of a person account it keeps as no one’s, active as it is, and goes on over it', async () => {
    await frozen(0, 'load');
    const [account] = accounts();
    world.org.edit('Account', String(account), { IsPersonAccount: true });
    const id = world.makeContact({
      LastName: 'Of the account',
      AccountId: String(account),
      IsActive__c: true,
    });
    world.org.edit('Contact', id, { IsPersonAccount: true });

    const reloaded = await frozen(600, 'load', '--reload');

    expect(reloaded.code, reloaded.said).toBe(0);
    expect(reloaded.report?.purge.keptUnderDeactivated).toEqual({ Account: 2 });
    expect(reloaded.report?.purge.othersUnderKept).toBeUndefined();
    expect(accounts()).toContain(account);
  });
});

describe('load --reload over what earlier reloads left deactivated', () => {
  it('goes on at each reload in an org whose duplicate rule reports the contact it writes with the one it deactivated', async () => {
    world = new EnvWorld({ scratch: true, relatesContacts: true, reportsAlikeContacts: true });
    await frozen(0, 'load');
    const first = await frozen(600, 'load', '--reload');
    const reported = world.records('DuplicateRecordItem').length;

    const second = await frozen(600, 'load', '--reload');
    const third = await frozen(600, 'load', '--reload');

    expect(first.code, first.said).toBe(0);
    // Two contacts, each reported with the one the reload wrote again.
    expect(reported).toBe(4);
    expect(second.refused).toBeUndefined();
    expect(second.code, second.said).toBe(0);
    expect(third.code, third.said).toBe(0);
    expect(world.records('DuplicateRecordSet')).toHaveLength(2);
    expect(world.records('Contact')).toHaveLength(8);
  });

  it('removes such a reload whole, the sets that report its contacts with it, and is no partial removal', async () => {
    world = new EnvWorld({ scratch: true, relatesContacts: true, reportsAlikeContacts: true });
    await frozen(0, 'load');
    await frozen(600, 'load', '--reload');

    const removed = await frozen(600, 'remove');

    expect(removed.said).not.toMatch(/DuplicateRecordItem/);
    expect(removed.code, removed.said).toBe(0);
    expect(world.records('DuplicateRecordSet')).toEqual([]);
    expect(world.records('Contact')).toHaveLength(2);
  });
});

describe('load --reload over the person accounts of the loads before', () => {
  /** Freeze one account, which the tests make a person's once loaded, as the dataset the command loads. */
  async function onePerson(fixture: Partial<FrozenFixture> = {}): Promise<void> {
    const sas = { ...JSON.parse(readFileSync(config, 'utf8')) } as Record<string, unknown>;
    const one = { accounts: 1, perAccount: 0, mark: 'person', ...fixture };
    const datasetDir = await freezeDataset(join(dir, `people-${one.mark}`), one);
    writeFileSync(config, JSON.stringify({ ...sas, datasetDir }));
  }

  beforeEach(() => onePerson());

  it('deactivates and counts the contact of the one it replaces, at each reload, and leaves the last load’s active', async () => {
    await frozen(0, 'load');
    const first = lastAsPerson();
    const reloaded = await frozen(600, 'load', '--reload');
    const second = lastAsPerson();
    const after = [first(), second()];

    const again = await frozen(600, 'load', '--reload');
    const third = lastAsPerson();

    expect(reloaded.code, reloaded.said).toBe(0);
    expect(reloaded.report?.purge.deactivated).toEqual({ Contact: 1 });
    expect(after).toEqual([false, true]);
    // The account it deactivated the contact of was modified with it: no change of anyone's.
    expect(again.refused).toBeUndefined();
    expect(again.code, again.said).toBe(0);
    expect(again.report?.purge.deactivated).toEqual({ Contact: 1 });
    expect(again.report?.purge.othersUnderKept).toBeUndefined();
    expect([first(), second(), third()]).toEqual([false, false, true]);
  });

  it('leaves each account to the removal of its load, which deletes it with its contact', async () => {
    await frozen(0, 'load');
    lastAsPerson();
    await frozen(600, 'load', '--reload');
    lastAsPerson();

    const last = await frozen(600, 'remove');
    const earlier = await frozen(600, 'remove');

    expect(last.code, last.said).toBe(0);
    expect(earlier.code, earlier.said).toBe(0);
    expect(accounts()).toEqual([]);
  });

  it('leaves the removal of its load each account the purge dated as it deleted what the account counts', async () => {
    // The opportunities go before the contact is deactivated: read there, the
    // account was one someone had changed since its load, and stayed.
    world = new EnvWorld({ scratch: true, relatesContacts: true, countsOpportunities: true });
    await onePerson({ opportunities: 1, mark: 'counted' });
    await frozen(0, 'load');
    lastAsPerson();
    const reloads = [];
    for (let n = 0; n < 2; n++) {
      reloads.push(await frozen(600, 'load', '--reload'));
      lastAsPerson();
    }

    const removals = [];
    for (let n = 0; n < 3; n++) removals.push(await frozen(600, 'remove'));

    expect(reloads.map(({ code, said }) => [code, said])).toEqual(
      reloads.map(({ said }) => [0, said]),
    );
    expect(removals.map(({ code, said }) => [code, said])).toEqual(
      removals.map(({ said }) => [0, said]),
    );
    expect(accounts()).toEqual([]);
    expect(world.records('Contact')).toEqual([]);
  });

  it('keeps the account and its contact when someone brought that contact back, and is refused over them', async () => {
    await frozen(0, 'load');
    const first = lastAsPerson();
    await frozen(600, 'load', '--reload');
    const [contact] = world.records('Contact');
    vi.setSystemTime(Date.now() + 600_000);
    world.org.edit('Contact', String(contact['Id']), { IsActive__c: true }, '005000000000077AAA');

    const refused = await frozen(600, 'load', '--reload');

    expect(refused.refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(first()).toBe(true);
  });
});
