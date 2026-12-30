import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CALL_PRINTS, CallPrintsOfRun } from '../../core/common/callPrints.js';
import { SasPathGuard } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { sasFilesOf } from './sasOrgKey.js';

const guard = new SasPathGuard(path.join(os.tmpdir(), 'no-repository-here'));
/** The Id a sandbox was registered with, which the page names its files after, and the one it answers with since its refresh. */
const REGISTERED = '00D000000000001AAA';
const NOW = '00D000000000002AAA';

const PAGE_AT = '2026-11-12T09:00:00.000Z';
const COMMAND_AT = '2026-11-12T10:00:00.000Z';
const LATER = '2026-11-12T11:00:00.000Z';
/** The account each load created, under the one key of the dataset. */
const OF_THE_PAGE = '001000000000001AAA';
const OF_THE_COMMAND = '001000000000002AAA';
/** A process that is not running: the one whose load was killed. */
const GONE = 2_147_483_646;

describe('a sas whose loads into one org are in the files of two of its Ids', () => {
  let sas: string;
  beforeEach(() => {
    sas = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-sas-both-'));
  });
  afterEach(() => fs.rmSync(sas, { recursive: true, force: true }));

  const mappings = (): string[] =>
    fs
      .readdirSync(sas)
      .filter((name) => name.endsWith('.json'))
      .sort();
  const fileOf = (key: string): string => `referenceid-mapping.${key}.json`;

  /** A load of one account kept under `key` alone, as a version that read no other file wrote it. */
  async function loaded(
    key: string,
    account: string,
    at: string,
    organizationId = NOW,
  ): Promise<void> {
    await new SasReferenceIdMappingStore(sas, {
      guard,
      orgId: key,
      organizationId,
      now: () => new Date(at),
    }).persist(new Map([['Account-1', account]]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date(at),
      earlier: { settled: [] },
    });
  }

  /** The journal of a load kept under `key` whose process was killed during a call of contacts, once it had created `account`. */
  function killed(key: string, at: string, account?: string): void {
    const lines = [
      { journal: { startedAt: at, pid: GONE, organizationId: NOW } },
      ...(account ? [{ at, object: 'Account', created: [['Account-1', account]] }] : []),
      { at, object: 'Contact', sending: 150 },
    ];
    fs.writeFileSync(
      path.join(sas, `referenceid-mapping.${key}.load-${Date.parse(at)}.ndjson`),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  }

  /** The prints of the rows of that call, beside that journal. */
  function printed(key: string, at: string): void {
    fs.writeFileSync(
      path.join(sas, `referenceid-mapping.${key}.load-${Date.parse(at)}.prints.json`),
      new CallPrintsOfRun().sending('Contact', at, [{ LastName: 'Lovelace' }]) ?? '',
    );
  }
  const printsKept = (): string[] =>
    fs.readdirSync(sas).filter((name) => name.endsWith('.prints.json'));
  /** The calls a store holds prints of, by the load a removal may be asked of. */
  const printsOf = async (store: SasReferenceIdMappingStore): Promise<string[]> =>
    (await store.loadsToTakeBack()).flatMap((load) =>
      (load[CALL_PRINTS] ?? []).map(({ at }) => `${load.endedAt} ${at}`),
    );

  /** The store of the page, or of a command line, of the sas as it is. */
  const storeOf = (orgId: string, now = LATER): SasReferenceIdMappingStore =>
    new SasReferenceIdMappingStore(sas, {
      guard,
      ...sasFilesOf(sas, orgId, NOW, guard),
      toldAs: orgId,
      organizationId: NOW,
      now: () => new Date(now),
    });
  const endsOf = async (store: SasReferenceIdMappingStore): Promise<string[]> =>
    (await store.recordedLoads()).map(({ endedAt }) => endedAt);

  it.each([
    ['the page', REGISTERED],
    ['the command line', NOW],
  ])(
    'gives %s the loads of both, the last first, and writes nothing to read them',
    async (_, me) => {
      await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
      await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);
      const store = storeOf(me);

      expect(await endsOf(store)).toEqual([COMMAND_AT, PAGE_AT]);
      expect((await store.previousLoads()).map(({ mapping }) => [...mapping.values()])).toEqual([
        [OF_THE_COMMAND],
        [OF_THE_PAGE],
      ]);
      expect(await store.recorded()).toMatchObject({ orgId: me });
      expect(await store.isStale()).toBe(false);
      expect(mappings()).toEqual([fileOf(REGISTERED), fileOf(NOW)]);
    },
  );

  it('keeps what a removal of the one left, in one file, for either to take the other back', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);

    const took = await storeOf(REGISTERED).recordRemoval(COMMAND_AT, {
      gone: [OF_THE_COMMAND],
      stamps: {},
      mark: { removedAt: LATER, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 },
    });

    expect(took).toBe(true);
    expect(mappings()).toEqual([fileOf(REGISTERED)]);
    const [ofTheCommand, ofThePage] = await storeOf(NOW).recordedLoads();
    expect(ofTheCommand.removal).toMatchObject({ removedAt: LATER, deleted: 1 });
    expect([...ofThePage.mapping.values()]).toEqual([OF_THE_PAGE]);
  });

  it('is written in one file by the next load, with what a reload settled of either let go', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);

    await storeOf(NOW).persist(new Map([['Account-1', '001000000000003AAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date(LATER),
      earlier: { settled: [OF_THE_PAGE] },
    });

    expect(mappings()).toEqual([fileOf(NOW)]);
    expect(await endsOf(storeOf(REGISTERED))).toEqual([LATER, COMMAND_AT]);
  });

  it('leaves the other file to a load that says nothing of those before it', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);

    await storeOf(NOW).persist(new Map([['Account-1', '001000000000003AAA']]));

    expect(mappings()).toEqual([fileOf(REGISTERED), fileOf(NOW)]);
  });

  it('names the call a load of the other was killed during, and keeps what was found of it', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    killed(NOW, COMMAND_AT);

    const [open] = await storeOf(REGISTERED).stoppedCalls();
    expect(open).toMatchObject({ call: { objectApiName: 'Contact', rows: 150 } });

    await expect(
      storeOf(REGISTERED).settleCall(open.call, open.loadedAt, 'accepted', LATER),
    ).resolves.toBe(true);
    expect(await storeOf(REGISTERED).stoppedCalls()).toEqual([]);
    expect(await storeOf(NOW).stoppedCalls()).toEqual([]);
  });

  it('counts once a load both hold, as its own file says it', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    // The other file, whose loads were written in this one, could not go.
    await loaded(NOW, OF_THE_COMMAND, PAGE_AT);

    const loads = await storeOf(REGISTERED).recordedLoads();
    expect(loads.map(({ mapping }) => [...mapping.values()])).toEqual([[OF_THE_PAGE]]);
  });

  it('takes in nothing of the org a refresh replaced, and leaves its file', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT, REGISTERED);
    await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);

    expect(await endsOf(storeOf(REGISTERED))).toEqual([COMMAND_AT]);
    await storeOf(REGISTERED).recordStamps({ [OF_THE_COMMAND]: LATER });
    expect(mappings()).toEqual([fileOf(REGISTERED), fileOf(NOW)]);
  });

  it('gives the loads of the org there is now, beside a file of the one before and a journal of this one', async () => {
    // The page loaded before the refresh, and its next load was killed since.
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT, REGISTERED);
    killed(REGISTERED, LATER);
    await loaded(NOW, OF_THE_COMMAND, COMMAND_AT);

    expect(await endsOf(storeOf(REGISTERED))).toEqual([COMMAND_AT]);
    expect(await storeOf(REGISTERED).stoppedCalls()).toMatchObject([
      { call: { objectApiName: 'Contact' } },
    ]);
  });

  it.each([
    ['the page', REGISTERED],
    ['the command line', NOW],
  ])('gives %s the prints of a load of the other told by its call alone', async (_, me) => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    killed(NOW, COMMAND_AT);
    printed(NOW, COMMAND_AT);

    expect(await printsOf(storeOf(me))).toEqual([`${COMMAND_AT} ${COMMAND_AT}`]);
  });

  it('tells such a load by the Id its reader knows the org by, the only one of the sas too', async () => {
    killed(NOW, COMMAND_AT);

    for (const me of [REGISTERED, NOW]) {
      const store = storeOf(me);
      const told = { orgId: me, callsAlone: true };
      expect(await store.loadsToTakeBack()).toMatchObject([told]);
      expect((await store.loadsAndCutShort()).toTakeBack).toMatchObject([told]);
    }
  });

  it('keeps the prints of a load the other wrote, once both are in one file', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    killed(NOW, COMMAND_AT, OF_THE_COMMAND);
    printed(NOW, COMMAND_AT);
    const [open] = await storeOf(REGISTERED).stoppedCalls();
    expect(open.loadedAt).toBeDefined();
    expect(await printsOf(storeOf(REGISTERED))).toEqual([`${open.loadedAt} ${COMMAND_AT}`]);

    await expect(storeOf(REGISTERED).recordStamps({ [OF_THE_COMMAND]: LATER })).resolves.toBe(true);

    // The other's journal went, its load being in the one file there is now.
    expect(fs.readdirSync(sas).some((name) => name.endsWith('.ndjson'))).toBe(false);
    expect(mappings().filter((name) => !name.endsWith('.prints.json'))).toEqual([
      fileOf(REGISTERED),
    ]);
    for (const me of [REGISTERED, NOW]) {
      expect(await printsOf(storeOf(me))).toEqual([`${open.loadedAt} ${COMMAND_AT}`]);
    }

    // Settled, the call has no print left to be told by.
    await expect(
      storeOf(NOW).settleCall(open.call, open.loadedAt, 'accepted', LATER),
    ).resolves.toBe(true);
    expect(printsKept()).toEqual([]);
  });

  it('leaves no print of a call settled in the other’s journal, nor of a load the next one let go', async () => {
    await loaded(REGISTERED, OF_THE_PAGE, PAGE_AT);
    killed(NOW, COMMAND_AT);
    printed(NOW, COMMAND_AT);
    // One of a load gone since, whose process left it.
    printed(NOW, PAGE_AT);

    const [open] = await storeOf(REGISTERED).stoppedCalls();
    await storeOf(REGISTERED).settleCall(open.call, open.loadedAt, 'accepted', LATER);
    expect(printsKept()).toEqual([
      `referenceid-mapping.${NOW}.load-${Date.parse(PAGE_AT)}.prints.json`,
    ]);

    await storeOf(REGISTERED).persist(new Map([['Account-1', '001000000000003AAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date(LATER),
      earlier: { settled: [OF_THE_PAGE] },
    });
    expect(printsKept()).toEqual([]);
  });
});
