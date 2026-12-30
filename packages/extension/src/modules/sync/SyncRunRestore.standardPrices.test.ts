import { describe, expect, it, vi } from 'vitest';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { removeSyncRun } from './SyncRunRemoval.js';
import { restoreOverwrites, type BackupReader, type SyncRestoreInput } from './SyncRunRestore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The prices a run wrote over, given back to an org that holds one that uses
 * the standard price (`UseStandardPrice`) to that one's amount: at any other,
 * it refuses the record whole, as a real one did, "field integrity exception".
 */

type Row = Record<string, unknown> & { Id: string };

const BACKUP = 'sync-before-run-1';
const [STANDARD_BOOK, PARTNERS] = ['01s000000000001AAA', '01s000000000002AAA'];
const Product2Id = '01t000000000001AAA';
const [FOLLOWER, STANDARD] = ['01u000000000001AAA', '01u000000000002AAA'];

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

/** Each record of a call is held to what the org has as the call reaches it. */
class PricingOrg extends MemoryRestoreOrg {
  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    condition?: WriteCondition,
  ): Promise<unknown> {
    const prices = this.all('PricebookEntry');
    const amount = prices.find(({ Id }) => Id === STANDARD)?.UnitPrice;
    this.refuseUpdate.clear();
    for (const record of records) {
      const price = { ...prices.find(({ Id }) => Id === record.Id), ...record };
      if (price.UseStandardPrice === true && price.UnitPrice !== amount) {
        this.refuseUpdate.set(String(record.Id), {
          statusCode: 'FIELD_INTEGRITY_EXCEPTION',
          message: 'field integrity exception',
        });
      }
    }
    return super.update(objectApiName, records, condition);
  }
}

/** The org once a run ten minutes ago wrote both prices of a product at 12, one retired. */
function written(standardChanged?: { at: string; to: number }): PricingOrg {
  const org = new PricingOrg();
  const at = minutesAgo(10);
  org.changeSchema(
    'PricebookEntry',
    ['Id', 'Pricebook2Id', 'Product2Id', 'UnitPrice', 'UseStandardPrice', 'IsActive'].map(
      (name) => ({ name, label: name, type: 'string' }),
    ),
  );
  org.add('Pricebook2', { Id: STANDARD_BOOK, IsStandard: true }, minutesAgo(90));
  const price = { Product2Id, UnitPrice: 12, IsActive: true, UseStandardPrice: false };
  org.add(
    'PricebookEntry',
    { ...price, Id: STANDARD, Pricebook2Id: STANDARD_BOOK, UnitPrice: standardChanged?.to ?? 12 },
    standardChanged?.at ?? at,
  );
  org.add(
    'PricebookEntry',
    { ...price, Id: FOLLOWER, Pricebook2Id: PARTNERS, UseStandardPrice: true, IsActive: false },
    at,
  );
  return org;
}

/** What the run kept of both before it wrote: 77, and the one that uses the other active. */
const BEFORE: Row[] = [
  { Id: FOLLOWER, UnitPrice: 77, IsActive: true },
  { Id: STANDARD, UnitPrice: 77 },
];

const backupOf = (before: readonly Row[]): BackupReader => ({
  batches: async () => ({
    async *[Symbol.asyncIterator]() {
      yield [...before];
    },
  }),
});

function giveBack(org: PricingOrg, more: Partial<SyncRestoreInput> = {}, before = BEFORE) {
  return restoreOverwrites({
    org,
    plan: [{ objectApiName: 'PricebookEntry', backup: BACKUP, ids: before.map(({ Id }) => Id) }],
    backups: backupOf(before),
    lastWriteAt: minutesAgo(10),
    includeChanged: false,
    wholePlan: true,
    ...more,
  });
}

const held = (org: PricingOrg, id: string) =>
  org.all('PricebookEntry').find((row) => row.Id === id);

describe('restoreOverwrites — a price that uses the standard price', () => {
  it('is given its values back once that one has its own', async () => {
    const org = written();

    const { objects, left } = await giveBack(org);

    expect(objects).toMatchObject([{ planned: 2, restored: 2, refused: 0, reasons: [] }]);
    expect(left).toEqual([]);
    expect(org.updates.map(({ records }) => records)).toEqual([
      [{ Id: STANDARD, UnitPrice: 77 }],
      [{ Id: FOLLOWER, UnitPrice: 77, IsActive: true }],
    ]);
  });

  it('keeps the amount the org holds that one at where someone changed it since, its other values given back', async () => {
    const org = written({ at: minutesAgo(1), to: 12 });

    const { objects, left, without } = await giveBack(org);

    expect(objects).toMatchObject([
      { planned: 2, restored: 0, restoredWithout: 1, keptChanged: 1, refused: 0 },
    ]);
    expect(objects[0].reasons).toEqual([
      'PricebookEntry.UnitPrice: the value from before is no longer taken (it uses the standard ' +
        'price (UseStandardPrice), which the org holds at another amount, and Salesforce takes ' +
        'no other) — left as the run wrote it',
    ]);
    expect(objects[0].valuesRefused).toMatchObject([{ field: 'UnitPrice', ids: [FOLLOWER] }]);
    expect(left).toEqual([STANDARD]);
    expect([...(without?.keys() ?? [])]).toEqual([FOLLOWER.slice(0, 15)]);
    expect(org.updates.map(({ records }) => records)).toEqual([[{ Id: FOLLOWER, IsActive: true }]]);
    expect(held(org, FOLLOWER)).toMatchObject({ UnitPrice: 12, IsActive: true });
  });

  it('is sent nothing where the amount alone differed, and stays to give back', async () => {
    const org = written({ at: minutesAgo(1), to: 12 });

    const { objects, left } = await giveBack(org, {}, [{ Id: FOLLOWER, UnitPrice: 77 }]);

    expect(org.updates).toEqual([]);
    expect(objects).toMatchObject([{ planned: 1, restored: 0, refused: 1 }]);
    expect(left).toEqual([FOLLOWER]);
  });

  it('is given both back where the run had it use that one no more', async () => {
    const org = written({ at: minutesAgo(30), to: 77 });
    Object.assign(held(org, FOLLOWER) ?? {}, { UseStandardPrice: false });

    const { objects } = await giveBack(org, {}, [
      { Id: FOLLOWER, UnitPrice: 77, UseStandardPrice: true },
    ]);

    expect(objects).toMatchObject([{ restored: 1, refused: 0, reasons: [] }]);
    expect(held(org, FOLLOWER)).toMatchObject({ UnitPrice: 77, UseStandardPrice: true });
  });

  it('goes at its own amount, for the org to say, where the caller gives back a part at a time or the org will not say', async () => {
    const org = written({ at: minutesAgo(1), to: 12 });
    const ofAPart = await giveBack(org, { wholePlan: undefined });
    expect(ofAPart.objects).toMatchObject([{ refused: 1, keptChanged: 1 }]);

    org.refuseRead.set('Pricebook2', { errorCode: 'INSUFFICIENT_ACCESS', message: 'no' });
    const unread = await giveBack(org);

    expect(unread.objects).toMatchObject([
      { refused: 1, reasons: [expect.stringContaining('field integrity exception')] },
    ]);
    expect(org.updates.map(({ records }) => records)).toEqual([
      [{ Id: FOLLOWER, UnitPrice: 77, IsActive: true }],
      [{ Id: FOLLOWER, UnitPrice: 77, IsActive: true }],
    ]);
  });

  it('has its other values given back by the removal of a run, its amount named', async () => {
    const org = written({ at: minutesAgo(1), to: 12 });

    const { result } = await removeSyncRun({
      run: {
        runId: 'run-1',
        configId: 'cfg-1',
        configName: 'Prices',
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        startedAt: minutesAgo(11),
        lastWriteAt: minutesAgo(10),
        lastWrittenAt: minutesAgo(10),
        end: { at: minutesAgo(10), status: 'success' },
        runUserId: MEMORY_ORG_USER,
        created: [],
        overwritten: [
          { objectApiName: 'PricebookEntry', backup: BACKUP, ids: [FOLLOWER, STANDARD] },
        ],
      },
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store: { updateRemoval: async () => undefined },
      backups: backupOf(BEFORE),
    });

    expect(result.restored).toMatchObject([
      { restoredWithout: 1, keptChanged: 1, refused: 0, valuesRefused: [{ field: 'UnitPrice' }] },
    ]);
    expect(held(org, FOLLOWER)).toMatchObject({ UnitPrice: 12, IsActive: true });
  });
});
