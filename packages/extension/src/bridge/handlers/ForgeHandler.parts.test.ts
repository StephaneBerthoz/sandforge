import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgeRemovalPlanCountsLeft,
  forgeRemovalPlanOf,
  forgeRunCountsLeft,
  type BaseMessage,
  type ForgeConfig,
  type ForgeExecutionResult,
  type ForgeGraph,
  type ForgeUndoObjectResult,
  type ForgeSweepListing,
  type ForgeUndoResult,
  type ForgeWrittenBetween,
} from '@sandforge/shared';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));
// The removal is the real one, run against an org in miniature: what the
// panel hands it of the run's other parts is what this file is about.
vi.mock('../../modules/forge/ForgeRunRemoval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/ForgeRunRemoval.js')>();
  return { ...actual, removalOrg: vi.fn() };
});

import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  foundBeforeLine,
  leftAfterLine,
  stampsKeptLine,
} from '../../modules/forge/changedAtResume.js';
import { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import { removalOrg, type RemovalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import {
  HISTORY_IDS_BOUND,
  nodeRunJournal,
  type ForgeRunJournal,
} from '../../modules/forge/ForgeRunJournal.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryChild,
  type MemoryOrgRequest,
  type MemoryRow,
} from '../../test/memoryRemovalOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { realColumns } from '../../test/realDescribes.js';

const TARGET_ORG = 'tgt-org';
/** A fake source id: the object's prefix, then a number. */
const SRC = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;
/** The record the run gave that source id in the target. */
const TGT = (prefix: string, n: number): string =>
  `${prefix}${String(n + 900).padStart(12, '0')}AAA`;

/** What the cut part wrote: the account, its contact, and the opportunity of both. */
const ACCOUNT = { source: SRC('001', 1), target: TGT('001', 1) };
const CONTACT = { source: SRC('003', 1), target: TGT('003', 1) };
const OPPORTUNITY = { source: SRC('006', 1), target: TGT('006', 1) };
/** What the resume wrote under the opportunity: the quote it syncs, and a product line. */
const QUOTE = { source: SRC('0Q0', 1), target: TGT('0Q0', 1) };
const LINE = { source: SRC('00k', 1), target: TGT('00k', 1) };
/** The product of the line, which the cut part wrote when told to. */
const PRODUCT = { source: SRC('01t', 1), target: TGT('01t', 1) };
/**
 * The quote line the platform copies from the resume's product line onto the
 * quote the opportunity syncs, paired with it: in no id map, it points at the
 * resume's quote and at the cut part's product.
 */
const QUOTE_LINE_COPY = TGT('0QL', 1);
/**
 * The contact role the platform wrote with the opportunity, for its contact,
 * as the cut part inserted it: the resume linked it and gave it the source's
 * fields it lacked.
 */
const ROLE = { source: SRC('00K', 1), target: TGT('00K', 1) };
/** The tracked change feed tracking writes on the opportunity as its amount changes. */
const FEED = (n: number): string => `0D5${String(n).padStart(12, '0')}AAA`;
/** A colleague, who writes in the target as someone other than the run's user. */
const COLLEAGUE = '005000000000077AAA';

const at = (time: string): string => `2026-10-01T${time}.000Z`;
/** When the cut part wrote, on the org's clock; the resume wrote two minutes later. */
const PART_0 = { first: at('10:00:01'), last: at('10:00:03') };

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 6,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

/**
 * The target as the gate's target answered: deleting a product line changes
 * its opportunity's amount, dated as modified by the user who deleted it, and
 * feed tracking records the change on it as created by that user; a feed item
 * keeps no `LastModifiedById`.
 */
const GATE_CHILDREN: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
  ],
  Contact: [
    { childSObject: 'OpportunityContactRole', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'ContactId' },
  ],
  Opportunity: [
    { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
    { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
    { childSObject: 'Quote', field: 'OpportunityId', cascadeDelete: true },
    { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
  ],
  Quote: [
    { childSObject: 'Opportunity', field: 'SyncedQuoteId' },
    { childSObject: 'QuoteLineItem', field: 'QuoteId', cascadeDelete: true },
  ],
  Product2: [
    { childSObject: 'OpportunityLineItem', field: 'Product2Id', restrictedDelete: true },
    { childSObject: 'QuoteLineItem', field: 'Product2Id', restrictedDelete: true },
  ],
};

class GateOrg extends MemoryRemovalOrg {
  private feeds = 0;

  constructor(
    now: () => number,
    private readonly childrenOf: Record<string, MemoryChild[]> = GATE_CHILDREN,
  ) {
    super(childrenOf, { now });
    this.missingFields.set('FeedItem', new Set(['LastModifiedById']));
  }

  /**
   * Described as the target describes them, as far as a sweep reads them:
   * deletable, with who created each record and when, who last changed it
   * and when, its name, and the lookups that tie it to what it hangs from.
   */
  override async describe(objectApiName: string): Promise<unknown> {
    const described = (await super.describe(objectApiName)) as Record<string, unknown>;
    const field = (name: string, type: string, more: Record<string, unknown> = {}) => ({
      name,
      label: name,
      type,
      ...more,
    });
    const lookups = Object.entries(this.childrenOf).flatMap(([parent, children]) =>
      children
        .filter((child) => child.childSObject === objectApiName)
        .map((child) => field(child.field, 'reference', { referenceTo: [parent] })),
    );
    return {
      ...described,
      deletable: true,
      fields: [
        field('Id', 'id'),
        // A case, a quote line or a contact role has no Name.
        ...realColumns(objectApiName, ['Name']).map((name) =>
          field(name, 'string', { nameField: true }),
        ),
        field('CreatedById', 'reference', { referenceTo: ['User'] }),
        field('CreatedDate', 'datetime'),
        ...(objectApiName === 'FeedItem'
          ? []
          : [field('LastModifiedById', 'reference', { referenceTo: ['User'] })]),
        field('LastModifiedDate', 'datetime'),
        ...lookups,
      ],
    };
  }

  protected override removed(objectApiName: string, row: MemoryRow): void {
    // Deleting a quote line of a synced quote deletes the line item it is paired with.
    if (objectApiName === 'QuoteLineItem' && typeof row.OpportunityLineItemId === 'string') {
      this.trash('OpportunityLineItem', row.OpportunityLineItemId);
    }
    if (objectApiName !== 'OpportunityLineItem') return;
    const opportunity = this.liveRow('Opportunity', String(row.OpportunityId));
    if (!opportunity) return;
    this.restamp(opportunity, MEMORY_ORG_USER);
    this.feeds++;
    this.add('FeedItem', {
      Id: FEED(this.feeds),
      ParentId: opportunity.Id,
      Type: 'TrackedChange',
      CreatedById: MEMORY_ORG_USER,
    });
  }
}

/**
 * The target as an org treats what an order or a contract past Draft locks:
 * its rows are not deleted on their own, nor an activated order itself; an
 * order set back to Draft goes, an activated contract as it stands, and each
 * takes its rows along.
 */
class LockingOrg extends GateOrg {
  constructor(now: () => number) {
    super(now, {
      Account: ['Order', 'Contract'].map((childSObject) => ({
        childSObject,
        field: 'AccountId',
        cascadeDelete: true,
      })),
      Order: [{ childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true }],
      Contract: [{ childSObject: 'ContractItemPrice', field: 'ContractId', cascadeDelete: true }],
    });
    for (const object of ['OrderStatus', 'ContractStatus']) {
      for (const status of ['Draft', 'Activated']) {
        this.add(object, { Id: `01s-${status}-${object}`, ApiName: status, StatusCode: status });
      }
    }
  }

  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
  ): Promise<unknown> {
    return records.map(({ Id, ...values }) => {
      this.edit(objectApiName, String(Id), values);
      return { id: Id, success: true, errors: [] };
    });
  }

  override async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    const locked = ids.filter((id) => {
      const row = this.liveRow(objectApiName, id);
      const under =
        objectApiName === 'OrderItem'
          ? this.liveRow('Order', String(row?.OrderId))
          : this.liveRow('Contract', String(row?.ContractId));
      return under?.Status === 'Activated';
    });
    for (const id of locked) this.refuse.set(id, 'the record it is under is activated');
    const answers = await super.destroy(objectApiName, ids);
    for (const id of locked) this.refuse.delete(id);
    return answers;
  }
}

/** The run's user, as the target names who created and last modified a record. */
const byTheRun = (time: string): Record<string, string> => ({
  CreatedDate: time,
  LastModifiedDate: time,
  SystemModstamp: time,
  CreatedById: MEMORY_ORG_USER,
  LastModifiedById: MEMORY_ORG_USER,
});

/** `org` as an object whose methods are its own, bound to it: one spread keeps them. */
function withOwnMethods(org: MemoryRemovalOrg): Record<string, unknown> {
  const methods: Record<string, unknown> = {};
  for (let at = Object.getPrototypeOf(org); at && at !== Object.prototype;) {
    for (const name of Object.getOwnPropertyNames(at)) {
      const value: unknown = Reflect.get(org, name);
      if (name !== 'constructor' && !(name in methods) && typeof value === 'function') {
        methods[name] = (value as (...args: unknown[]) => unknown).bind(org);
      }
    }
    at = Object.getPrototypeOf(at);
  }
  return methods;
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('forge:undo of a run cut and taken up: its parts, removed from the panel in any order', () => {
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: ForgeHandler;
  let org: GateOrg;
  let clock: number;

  /** Move the clocks of this machine and of the org to `time`. */
  function setClock(time: string): void {
    clock = Date.parse(time);
    vi.setSystemTime(clock);
  }

  const history = (): ForgeExecutionResult[] =>
    store.get<ForgeExecutionResult[]>('forge:history') ?? [];

  /**
   * The run as the gate played it, kept in the history as the panel keeps a
   * part a cancel stopped and the part its resume wrote: the cut part wrote
   * the account, the contact and the opportunity, which owed its synced quote
   * to the second pass, and the platform wrote the contact role with the
   * opportunity. The resume wrote the quote, paid the opportunity its
   * `SyncedQuoteId`, linked the role and gave it the source's fields, then
   * wrote the product line.
   *
   * @param roleMadeAt - When the contact role was made: with the opportunity
   *   unless told.
   * @param resumedSoonerBy - How many seconds sooner than two minutes after
   *   the cut the resume wrote.
   * @param withProduct - Whether the cut part wrote the line's product, and
   *   the platform copied the line onto the quote as the resume wrote it.
   */
  function theRun(roleMadeAt = at('10:00:03'), resumedSoonerBy = 0, withProduct = false): void {
    const resumedAt = (time: string): string =>
      new Date(Date.parse(at(time)) - resumedSoonerBy * 1_000).toISOString();
    setClock(at('10:00:01'));
    org.add('Account', { Id: ACCOUNT.target, Name: 'A', ...byTheRun(at('10:00:01')) });
    org.add('Contact', {
      Id: CONTACT.target,
      AccountId: ACCOUNT.target,
      ...byTheRun(at('10:00:02')),
    });
    org.add('Opportunity', {
      Id: OPPORTUNITY.target,
      AccountId: ACCOUNT.target,
      ContactId: CONTACT.target,
      SyncedQuoteId: null,
      ...byTheRun(at('10:00:03')),
    });
    org.add('OpportunityContactRole', {
      Id: ROLE.target,
      OpportunityId: OPPORTUNITY.target,
      ContactId: CONTACT.target,
      ...byTheRun(roleMadeAt),
    });
    if (withProduct) org.add('Product2', { Id: PRODUCT.target, ...byTheRun(at('10:00:03')) });
    setClock(resumedAt('10:02:01'));
    org.add('Quote', {
      Id: QUOTE.target,
      OpportunityId: OPPORTUNITY.target,
      ...byTheRun(resumedAt('10:02:01')),
    });
    org.edit('Opportunity', OPPORTUNITY.target, { SyncedQuoteId: QUOTE.target });
    setClock(resumedAt('10:02:02'));
    org.edit('OpportunityContactRole', ROLE.target, { Role: 'Decision Maker' });
    setClock(resumedAt('10:02:03'));
    org.add('OpportunityLineItem', {
      Id: LINE.target,
      OpportunityId: OPPORTUNITY.target,
      ...(withProduct ? { Product2Id: PRODUCT.target } : {}),
      ...byTheRun(resumedAt('10:02:03')),
    });
    if (withProduct) {
      org.add('QuoteLineItem', {
        Id: QUOTE_LINE_COPY,
        QuoteId: QUOTE.target,
        Product2Id: PRODUCT.target,
        OpportunityLineItemId: LINE.target,
        ...byTheRun(resumedAt('10:02:03')),
      });
    }

    const products = withProduct ? [PRODUCT] : [];
    const table = Object.fromEntries(
      [ACCOUNT, CONTACT, OPPORTUNITY, QUOTE, LINE, ROLE, ...products].map((ids) => [
        ids.source,
        ids.target,
      ]),
    );
    const cut: ForgeExecutionResult = {
      forgeId: 'run-cut',
      status: 'partial',
      cancelled: true,
      graph: GRAPH,
      duration: 5_000,
      timestamp: at('10:00:05'),
      idRemapCount: 3,
      idRemapTable: {
        [ACCOUNT.source]: ACCOUNT.target,
        [CONTACT.source]: CONTACT.target,
        [OPPORTUNITY.source]: OPPORTUNITY.target,
        ...Object.fromEntries(products.map((ids) => [ids.source, ids.target])),
      },
      idRemapExisting: [],
      idRemapCreated: [
        { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
        { objectApiName: 'Contact', sourceIds: [CONTACT.source] },
        { objectApiName: 'Opportunity', sourceIds: [OPPORTUNITY.source] },
        ...products.map((ids) => ({ objectApiName: 'Product2', sourceIds: [ids.source] })),
      ],
      targetOrgId: TARGET_ORG,
      writtenBetween: PART_0,
      journalId: 'run-cut',
      journalPart: 0,
      runUserId: MEMORY_ORG_USER,
    };
    const resumed: ForgeExecutionResult = {
      forgeId: 'run-resumed',
      status: 'success',
      graph: GRAPH,
      duration: 6_000,
      timestamp: resumedAt('10:02:05'),
      idRemapCount: 6,
      idRemapTable: table,
      // What the cut part wrote, linked to as written before the run stopped,
      // and the role the platform wrote, linked to with its opportunity.
      idRemapExisting: [
        ACCOUNT.source,
        CONTACT.source,
        OPPORTUNITY.source,
        ROLE.source,
        ...products.map((ids) => ids.source),
      ],
      idRemapWithTheirRecord: [ROLE.source],
      idRemapCreated: [
        { objectApiName: 'Quote', sourceIds: [QUOTE.source] },
        { objectApiName: 'OpportunityLineItem', sourceIds: [LINE.source] },
      ],
      targetOrgId: TARGET_ORG,
      writtenBetween: { first: resumedAt('10:02:01'), last: resumedAt('10:02:03') },
      retryOf: 'run-cut',
      resumed: true,
      // The lookup the cut part's opportunity owed, filled in by the resume.
      wroteToEarlierParts: [OPPORTUNITY.target],
      runUserId: MEMORY_ORG_USER,
    };
    store.set('forge:history', [resumed, cut], 'forge');
  }

  /** Ask at `time` for the removal of the part `forgeId`, and say what refused it. */
  async function refused(forgeId: string, time: string): Promise<Array<string | undefined>> {
    setClock(time);
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('forge:undo', { forgeId }));
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: { message?: string } })
      .filter((m) => m.type === 'forge:undo:error')
      .map((m) => m.payload.message);
  }

  /** Remove the part `forgeId` at `time`, and say what the removal answered. */
  async function remove(forgeId: string, time: string): Promise<ForgeUndoResult | undefined> {
    expect(await refused(forgeId, time)).toEqual([]);
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: { result: ForgeUndoResult } })
      .find((m) => m.type === 'forge:undo:response')?.payload.result;
  }

  /** What is left of the run's records, and of what the org made of them, in the target. */
  function left(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const object of [
      'Account',
      'Contact',
      'Opportunity',
      'OpportunityContactRole',
      'Quote',
      'OpportunityLineItem',
      'FeedItem',
    ]) {
      const count = org.all(object).length;
      if (count > 0) counts[object] = count;
    }
    return counts;
  }

  const kept = (objects: readonly ForgeUndoObjectResult[] | undefined) =>
    (objects ?? [])
      .filter((o) => o.keptChanged + o.keptDependents + o.refused > 0)
      .map((o) => [o.objectApiName, o.keptChanged, o.keptDependents]);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    clock = Date.parse(at('10:00:00'));
    org = new GateOrg(() => clock);
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new ForgeHandler(deps);
    // The data API's composite, which a sweep counts through, answered by the
    // org in miniature; the Tooling API's, as an org with no automation.
    vi.mocked(getJsforceConnection).mockResolvedValue({
      version: '66.0',
      request: async (request: MemoryOrgRequest) =>
        request.url.includes('/tooling/') ? { compositeResponse: [] } : await org.request(request),
      query: async (soql: string) => await org.query(soql),
      soap: { getServerTimestamp: async () => ({ timestamp: await org.serverTime() }) },
    } as never);
    // The org with its methods its own, as a sweep copies them.
    vi.mocked(removalOrg).mockImplementation(() => withOwnMethods(org) as unknown as RemovalOrg);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('the resume first, then the cut part: nothing of the run is left, its contact role included', async () => {
    theRun();

    const resumed = await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    expect(resumed?.status).toBe('success');
    expect(kept(cut?.objects)).toEqual([]);
    expect(cut?.status).toBe('success');
    expect(left()).toEqual({});
  });

  it('the resume first: its result says how many records the cut part still holds, until that one is removed', async () => {
    theRun();

    const resumed = await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    expect(resumed?.status).toBe('success');
    expect(resumed?.otherPartsNotRemoved).toEqual([{ forgeId: 'run-cut', records: 3 }]);
    expect(resumed).not.toHaveProperty('otherPartsLeft');
    expect(cut).not.toHaveProperty('otherPartsNotRemoved');
  });

  it('refuses the removal of a resume that created nothing with what the part it took up still holds', async () => {
    theRun();
    org.trash('OpportunityLineItem', LINE.target);
    org.trash('Quote', QUOTE.target);
    // The changes the org tracked as they went, on the opportunity.
    for (const { Id } of org.all('FeedItem')) org.trash('FeedItem', String(Id));
    store.set(
      'forge:history',
      history().map((entry) =>
        entry.forgeId === 'run-resumed' ? { ...entry, idRemapCreated: [] } : entry,
      ),
      'forge',
    );

    expect(await refused('run-resumed', at('10:05:00'))).toEqual([
      'This run created no record to delete. It went in parts, one taking up or retrying another, ' +
        'and the others still hold 3 record(s) in the org: delete them from the part that wrote them, on ' +
        'its own line in the history.',
    ]);
    // Beside the words, how many: a page says it in its own language.
    const facts = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      ([m]) => (m as BaseMessage & { payload: { otherPartsHold?: number } }).payload.otherPartsHold,
    );
    expect(facts).toContain(3);
    await remove('run-cut', at('10:08:00'));
    expect(await refused('run-resumed', at('10:10:00'))).toEqual([
      'This run created no record to delete.',
    ]);
  });

  it("the cut part first, held by the resume's records, then the resume, then the cut part again: nothing is left", async () => {
    theRun();

    const cut = await remove('run-cut', at('10:05:00'));
    const resumed = await remove('run-resumed', at('10:08:00'));
    const again = await remove('run-cut', at('10:10:00'));

    // The opportunity holds the resume's quote and product line, the account
    // the opportunity: kept for records of the run that stay, not as changed.
    expect(cut?.status).toBe('partial');
    expect(kept(cut?.objects)).toEqual([
      ['Opportunity', 0, 1],
      ['Account', 0, 1],
    ]);
    expect(cut?.objects.find((o) => o.objectApiName === 'Opportunity')?.heldBy).toEqual([
      'OpportunityLineItem',
      'Quote',
    ]);
    expect(resumed?.status).toBe('success');
    expect(again?.status).toBe('success');
    expect(kept(again?.objects)).toEqual([]);
    expect(left()).toEqual({});
    // Neither part has a record left for the history to offer.
    expect(history().map((e) => [e.forgeId, e.undo?.kept])).toEqual([
      ['run-resumed', 0],
      ['run-cut', 0],
    ]);
  });

  it("the cut part first says the run that took it up holds what it kept; that run's removal says what the cut part's left", async () => {
    theRun();

    const cut = await remove('run-cut', at('10:05:00'));

    // The page's own advice was to include what changed, which takes what
    // others added since too: the resume's removal takes the holders without
    // it, and the cut part's, asked again, the rest.
    expect(cut?.heldByOtherParts).toEqual([
      { forgeId: 'run-resumed', objects: ['OpportunityLineItem', 'Quote'] },
    ]);
    expect(cut).not.toHaveProperty('otherPartsLeft');
    const resumed = await remove('run-resumed', at('10:08:00'));
    expect(resumed?.status).toBe('success');
    expect(resumed).not.toHaveProperty('heldByOtherParts');
    expect(resumed?.otherPartsLeft).toEqual([{ forgeId: 'run-cut', records: 2 }]);
  });

  it('the cut part, the resume having written under its opportunity within the minute: the resume’s records hold it as the run’s, never as what a sweep takes', async () => {
    // The gate's resume wrote 52 s after the cut part's opportunity; here 48.
    theRun(at('10:00:03'), 70);
    // A second contact role, made by hand as the run's user ten seconds
    // after the cut part's last write.
    setClock(at('10:00:13'));
    org.add('OpportunityContactRole', {
      Id: TGT('00K', 2),
      OpportunityId: OPPORTUNITY.target,
      ContactId: CONTACT.target,
      Role: 'Influencer',
      ...byTheRun(at('10:00:13')),
    });

    const cut = await remove('run-cut', at('10:05:00'));

    // Live, the cut part's removal read the resume's quote and line as made
    // for the run by the target's automation, which a sweep takes first,
    // while naming them the resume's: the page said both.
    const opportunity = cut?.objects.find((o) => o.objectApiName === 'Opportunity');
    expect(opportunity).toMatchObject({
      keptDependents: 1,
      heldBy: ['OpportunityContactRole', 'OpportunityLineItem', 'Quote'],
    });
    expect(opportunity).not.toHaveProperty('heldByAutomation');
    expect(opportunity).not.toHaveProperty('automationHolders');
    expect(cut?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      heldByAutomation: 1,
      heldByAutomationAfterRun: 1,
      automationHolders: ['OpportunityContactRole'],
    });
    expect(cut?.heldByOtherParts).toEqual([
      { forgeId: 'run-resumed', objects: ['OpportunityLineItem', 'Quote'] },
    ]);
  });

  /** What the sweep of the part `forgeId` lists at `time`: per object, found, made, late; and what it leaves. */
  async function sweepListOf(
    forgeId: string,
    time: string,
  ): Promise<{ found: unknown[]; otherParts: unknown }> {
    setClock(time);
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('forge:undo-sweep:request', { forgeId }));
    const listing = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: { listing: ForgeSweepListing } })
      .find((m) => m.type === 'forge:undo-sweep:response')?.payload.listing;
    return {
      found: (listing?.found ?? []).map((o) => [
        o.objectApiName,
        o.count,
        o.classes?.made,
        o.classes?.late,
      ]),
      otherParts: listing?.otherParts,
    };
  }

  for (const [when, sooner] of [
    ['within the minute', 70],
    ['two minutes later', 0],
  ] as const) {
    it(`the cut part’s sweep, the resume ${when}: leaves the quote line the platform copied under the resume’s quote, which points at the cut part’s product, to the resume’s`, async () => {
      theRun(at('10:00:03'), sooner, true);

      const cut = await sweepListOf('run-cut', at('10:05:00'));
      const resumed = await sweepListOf('run-resumed', at('10:05:30'));

      // The cut part's confirmation listed the copy as made for the run, or
      // made late: deleted, it took its line item along.
      expect(cut.found).toEqual([['OpportunityContactRole', 1, 1, 0]]);
      expect(cut.otherParts).toEqual([
        { part: 1, objects: [{ objectApiName: 'QuoteLineItem', count: 1 }] },
      ]);
      expect(resumed.found).toEqual([['QuoteLineItem', 1, 1, 0]]);
    });
  }

  it('the resume first, its quote synced with the cut part’s opportunity: its result counts the line the platform copied onto the quote, and its question reads what fires on quote lines', async () => {
    // Live, the resume's removal took the copies of its lines under its quote
    // without counting them: told against the resume's own records, which
    // hold no opportunity, they were no copies of the run's.
    theRun(at('10:00:03'), 0, true);
    const reader = {
      read: vi.fn(async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
      })),
    };
    handler.setForgeOrchestrator({ on: vi.fn() } as never, { targetAutomation: reader } as never);

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'run-resumed' }));
    const resumed = await remove('run-resumed', at('10:05:00'));

    // With the sets the target's duplicate rules made of the run's records,
    // which the removal of a run that kept its user takes.
    expect([...(reader.read.mock.calls[0]?.[1] ?? [])].sort()).toEqual([
      'DuplicateRecordSet',
      'OpportunityLineItem',
      'Quote',
      'QuoteLineItem',
    ]);
    expect(resumed?.objects.find((o) => o.objectApiName === 'QuoteLineItem')).toMatchObject({
      planned: 1,
      platformCopies: 1,
      deleted: 1,
    });
    expect(org.all('QuoteLineItem')).toEqual([]);
  });

  interface Beside {
    forgeId: string;
    under: Array<{ objectApiName: string; count: number; objects: string[] }>;
    unread: string[];
  }

  /** What the question of the removal of `forgeId` is answered of the run's other parts. */
  async function beside(forgeId: string, includeChanged?: true): Promise<Beside> {
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(
      buildMsg('forge:undo-beside:request', {
        forgeId,
        ...(includeChanged ? { includeChanged } : {}),
      }),
    );
    const [answer] = vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m as BaseMessage);
    expect(answer?.type).toBe('forge:undo-beside:response');
    return (answer as BaseMessage & { payload: Beside }).payload;
  }

  /** By object, how many go from under the other part's records changed since, and what these are. */
  const besideByObject = ({ under }: Beside) =>
    Object.fromEntries(under.map(({ objectApiName, ...taken }) => [objectApiName, taken]));
  /** The same, as the removal's result says it. */
  const tookBeside = (result: ForgeUndoResult | undefined) =>
    Object.fromEntries(
      (result?.objects ?? []).flatMap((o) =>
        o.takenUnderOtherParts ? [[o.objectApiName, o.takenUnderOtherParts]] : [],
      ),
    );

  it("counts, before the resume goes first, its records that go from under the cut part's opportunity a colleague changed since, as its result does", async () => {
    theRun();
    expect(await beside('run-resumed')).toEqual({ forgeId: 'run-resumed', under: [], unread: [] });
    setClock(at('10:04:00'));
    org.edit('Opportunity', OPPORTUNITY.target, { Name: 'Renewal' }, COLLEAGUE);
    const objects = ['Opportunity'];

    expect(await beside('run-resumed')).toEqual({
      forgeId: 'run-resumed',
      under: expect.arrayContaining([
        { objectApiName: 'Quote', count: 1, objects },
        { objectApiName: 'OpportunityLineItem', count: 1, objects },
      ]),
      unread: [],
    });
    expect(left()).toMatchObject({ Quote: 1, OpportunityLineItem: 1 });

    const resumed = await remove('run-resumed', at('10:05:00'));

    expect(resumed?.objects.map((o) => [o.objectApiName, o.takenUnderOtherParts])).toEqual(
      expect.arrayContaining([
        ['Quote', { count: 1, objects }],
        ['OpportunityLineItem', { count: 1, objects }],
      ]),
    );
  });

  // A colleague changed the resume's quote too, which its removal keeps: the
  // question said it would go.
  it('counts what the removal takes alone: a record of the part changed since stays, unless it takes those too', async () => {
    theRun();
    setClock(at('10:04:00'));
    org.edit('Opportunity', OPPORTUNITY.target, { Name: 'Renewal' }, COLLEAGUE);
    org.edit('Quote', QUOTE.target, { Name: 'Final' }, COLLEAGUE);
    const objects = ['Opportunity'];

    expect(besideByObject(await beside('run-resumed', true))).toEqual({
      Quote: { count: 1, objects },
      OpportunityLineItem: { count: 1, objects },
    });
    const asked = besideByObject(await beside('run-resumed'));
    expect(asked).toEqual({ OpportunityLineItem: { count: 1, objects } });

    const resumed = await remove('run-resumed', at('10:05:00'));

    expect(kept(resumed?.objects)).toEqual([['Quote', 1, 0]]);
    expect(tookBeside(resumed)).toEqual(asked);
  });

  it('counts a record of the part the target’s automation dated anew right after, which the removal takes', async () => {
    theRun();
    const integration = '005000000000088AAA';
    const [resumed, cut] = history();
    store.set(
      'forge:history',
      [
        {
          ...resumed,
          writtenBetween: {
            ...resumed.writtenBetween,
            // It reacted to nearly every record of the part as this one wrote.
            lastModified: [
              {
                objectApiName: 'Quote',
                records: 5,
                by: [{ userId: integration, records: 5, soon: 5 }],
              },
            ],
          },
        },
        cut,
      ],
      'forge',
    );
    setClock(at('10:02:06'));
    org.edit('Quote', QUOTE.target, { Name: 'Q-1' }, integration);
    setClock(at('10:04:00'));
    org.edit('Opportunity', OPPORTUNITY.target, { Name: 'Renewal' }, COLLEAGUE);
    const objects = ['Opportunity'];

    const asked = besideByObject(await beside('run-resumed'));

    expect(asked).toEqual({
      Quote: { count: 1, objects },
      OpportunityLineItem: { count: 1, objects },
    });
    expect(tookBeside(await remove('run-resumed', at('10:05:00')))).toEqual(asked);
  });

  it('counts what goes from under a record a colleague changed as the other part still wrote, the platform’s copies with it', async () => {
    theRun(at('10:00:03'), 0, true);
    setClock(at('10:00:03'));
    org.edit(
      'Product2',
      PRODUCT.target,
      { CreatedDate: at('10:00:00'), Description: 'Discontinued' },
      COLLEAGUE,
    );
    setClock(at('10:04:00'));

    const asked = besideByObject(await beside('run-resumed'));
    const resumed = await remove('run-resumed', at('10:05:00'));

    expect(tookBeside(resumed)).toEqual({
      OpportunityLineItem: { count: 1, objects: ['Product2'] },
      QuoteLineItem: { count: 1, objects: ['Product2'] },
    });
    expect(asked).toEqual(tookBeside(resumed));
  });

  // Dated anew by the target's automation once its part had ended, the
  // opportunity is no one's change: the cut part's removal takes it. Told of
  // no automation, the resume's removal took it for changed since, and kept
  // nowhere what its own deletes then left on it.
  it('takes the opportunity an automation dated anew right after its part, whichever part goes first', async () => {
    theRun();
    const integration = '005000000000088AAA';
    const [resumed, cut] = history();
    store.set(
      'forge:history',
      [
        { ...resumed, wroteToEarlierParts: [] },
        {
          ...cut,
          writtenBetween: {
            ...PART_0,
            lastModified: [
              {
                objectApiName: 'Opportunity',
                records: 5,
                by: [{ userId: integration, records: 5, soon: 5 }],
              },
            ],
          },
        },
      ],
      'forge',
    );
    setClock(at('10:00:07'));
    org.edit('Opportunity', OPPORTUNITY.target, { Name: 'O-1' }, integration);
    setClock(at('10:04:00'));

    expect(await beside('run-resumed')).toMatchObject({ under: [] });
    expect(tookBeside(await remove('run-resumed', at('10:05:00')))).toEqual({});
    const cutRemoved = await remove('run-cut', at('10:08:00'));

    expect(kept(cutRemoved?.objects)).toEqual([]);
    expect(left()).toEqual({});
  });

  it('reads none of the part’s own records while nothing goes from under a changed one', async () => {
    theRun();
    const read: string[] = [];
    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql) => {
      read.push(soql);
      return query(soql);
    });

    expect((await beside('run-resumed')).under).toEqual([]);
    // Of the account and the contact changed since, nothing of the resume hangs.
    setClock(at('10:04:00'));
    org.edit('Contact', CONTACT.target, { Title: 'Buyer' }, COLLEAGUE);
    expect((await beside('run-resumed')).under).toEqual([]);

    expect(read.some((soql) => soql.includes('FROM Opportunity WHERE Id IN'))).toBe(true);
    expect(
      read.filter((soql) => / FROM (Quote|OpportunityLineItem) WHERE Id IN /.test(soql)),
    ).toEqual([]);
  });

  it('answers a run of one part that nothing goes so, without a read of the org', async () => {
    theRun();
    store.set('forge:history', [history()[1]], 'forge');
    vi.mocked(getJsforceConnection).mockClear();

    expect(await beside('run-cut')).toEqual({ forgeId: 'run-cut', under: [], unread: [] });
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('says of which records it could not read a change, never that nothing goes from under them', async () => {
    theRun();
    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql) => {
      if (/ FROM Opportunity WHERE Id IN /.test(soql)) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    });

    expect(await beside('run-resumed')).toEqual({
      forgeId: 'run-resumed',
      under: [],
      unread: ['Opportunity'],
    });
  });

  it('says nothing of the other part when the resume goes first and the cut part takes the rest', async () => {
    theRun();

    const resumed = await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    for (const result of [resumed, cut]) {
      expect(result).not.toHaveProperty('heldByOtherParts');
      expect(result).not.toHaveProperty('otherPartsLeft');
    }
  });

  it('keeps a contact a colleague changed between the parts, and the account it holds', async () => {
    theRun();
    setClock(at('10:01:00'));
    org.edit('Contact', CONTACT.target, { Title: 'Buyer' }, COLLEAGUE);

    await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    expect(kept(cut?.objects)).toEqual([
      ['Contact', 1, 0],
      ['Account', 0, 1],
    ]);
    expect(cut).not.toHaveProperty('heldByOtherParts');
    expect(left()).toEqual({ Account: 1, Contact: 1 });
  });

  it('keeps a contact role made between the parts, as the run’s user even, which the resume linked to, and what it hangs from', async () => {
    theRun(at('10:01:00'));

    await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    expect(kept(cut?.objects)).toEqual([
      ['Opportunity', 0, 1],
      ['Contact', 0, 1],
      ['Account', 0, 1],
    ]);
    expect(left()).toMatchObject({ OpportunityContactRole: 1, Opportunity: 1 });
  });

  it('keeps the contact role the run’s user changed by hand between a run and its retry, which linked to it, and what it hangs from', async () => {
    theRun();
    const [second, cut] = history();
    // The retry found the opportunity as the run had left it, and filled in its lookup.
    const stampedAtResume = [
      { id: OPPORTUNITY.target, from: at('10:00:03'), by: MEMORY_ORG_USER, to: at('10:02:01') },
    ];
    store.set('forge:history', [{ ...second, resumed: undefined, stampedAtResume }, cut], 'forge');
    const role = org.all('OpportunityContactRole')[0];
    if (role) role.LastModifiedDate = at('10:01:00');

    await remove('run-resumed', at('10:05:00'));
    const first = await remove('run-cut', at('10:08:00'));

    expect(kept(first?.objects)).toEqual([
      ['Opportunity', 0, 1],
      ['Contact', 0, 1],
      ['Account', 0, 1],
    ]);
    expect(left()).toMatchObject({ OpportunityContactRole: 1, Opportunity: 1, Account: 1 });
  });

  it('keeps what a retry that noted no date wrote to: the run’s user may have changed it by hand before it', async () => {
    // Its entry says it filled in a lookup of the opportunity, and not how it found it.
    theRun();
    const [second, cut] = history();
    store.set('forge:history', [{ ...second, resumed: undefined }, cut], 'forge');

    await remove('run-resumed', at('10:05:00'));
    const first = await remove('run-cut', at('10:08:00'));

    expect(kept(first?.objects)).toContainEqual(['Opportunity', 1, 0]);
    expect(first?.status).toBe('partial');
    expect(left()).toMatchObject({ Opportunity: 1, Account: 1 });
  });

  it('keeps the contact role a colleague changed after the resume, and what it hangs from', async () => {
    theRun();
    setClock(at('10:03:00'));
    org.edit('OpportunityContactRole', ROLE.target, { Role: 'Economic Buyer' }, COLLEAGUE);

    await remove('run-resumed', at('10:05:00'));
    const cut = await remove('run-cut', at('10:08:00'));

    expect(kept(cut?.objects)).toEqual([
      ['Opportunity', 0, 1],
      ['Contact', 0, 1],
      ['Account', 0, 1],
    ]);
    expect(left()).toMatchObject({ OpportunityContactRole: 1, Opportunity: 1, Contact: 1 });
  });

  describe('the opportunity the resume wrote under, which its entry does not say it wrote to', () => {
    /** The run, whose resume dated the opportunity anew by its product line alone, having found it as `from` and `by` say. */
    function restampedRun(from: string, by: string): void {
      theRun();
      setClock(at('10:02:03'));
      org.edit('Opportunity', OPPORTUNITY.target, { Amount: 100 });
      const [resumed, cut] = history();
      const stamped = [{ id: OPPORTUNITY.target, from, by, to: at('10:02:03') }];
      const said = { wroteToEarlierParts: undefined, stampedAtResume: stamped };
      store.set('forge:history', [{ ...resumed, ...said }, cut], 'forge');
    }

    it('goes with the cut part, the resume having found nobody had changed it', async () => {
      restampedRun(at('10:00:03'), MEMORY_ORG_USER);

      await remove('run-resumed', at('10:05:00'));
      const cut = await remove('run-cut', at('10:08:00'));

      expect(cut?.status).toBe('success');
      expect(left()).toEqual({});
    });

    it('stays when the resume found a colleague had changed it before it wrote under it', async () => {
      restampedRun(at('10:01:00'), COLLEAGUE);

      await remove('run-resumed', at('10:05:00'));
      const cut = await remove('run-cut', at('10:08:00'));

      expect(kept(cut?.objects)).toContainEqual(['Opportunity', 1, 0]);
      expect(left()).toMatchObject({ Opportunity: 1, Account: 1 });
    });
  });

  /*
   * An activated order keeps its items: the org deletes one only with it, or
   * once it is a draft again. The cut part's removal kept the order for the
   * resume's items, the resume's kept the items for the cut part's order, and
   * each named the other: neither went, whichever was asked again.
   */
  describe.each([
    { parent: 'Order', prefix: '801', child: 'OrderItem', of: '802', lookup: 'OrderId' },
    {
      parent: 'Contract',
      prefix: '800',
      child: 'ContractItemPrice',
      of: '1WC',
      lookup: 'ContractId',
    },
  ])('an activated $parent the cut part wrote, its $child records the resume’s', (locked) => {
    const PARENT = { source: SRC(locked.prefix, 1), target: TGT(locked.prefix, 1) };
    const ROWS = [1, 2].map((n) => ({ source: SRC(locked.of, n), target: TGT(locked.of, n) }));
    const there = (): number[] =>
      ['Account', locked.parent, locked.child].map((object) => org.all(object).length);

    beforeEach(() => {
      org = new LockingOrg(() => clock);
      setClock(at('10:00:01'));
      org.add('Account', { Id: ACCOUNT.target, Name: 'A', ...byTheRun(at('10:00:01')) });
      org.add(locked.parent, {
        Id: PARENT.target,
        AccountId: ACCOUNT.target,
        Status: 'Draft',
        ...byTheRun(at('10:00:03')),
      });
      setClock(at('10:02:01'));
      for (const { target } of ROWS) {
        org.add(locked.child, {
          Id: target,
          [locked.lookup]: PARENT.target,
          ...byTheRun(at('10:02:01')),
        });
      }
      setClock(at('10:02:03'));
      org.edit(locked.parent, PARENT.target, { Status: 'Activated' });
      const written = [ACCOUNT, PARENT, ...ROWS];
      const tableOf = (ids: typeof written): Record<string, string> =>
        Object.fromEntries(ids.map(({ source, target }) => [source, target]));
      const cut: ForgeExecutionResult = {
        forgeId: 'run-cut',
        status: 'partial',
        cancelled: true,
        graph: GRAPH,
        duration: 5_000,
        timestamp: at('10:00:05'),
        idRemapCount: 2,
        idRemapTable: tableOf([ACCOUNT, PARENT]),
        idRemapExisting: [],
        idRemapCreated: [
          { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
          { objectApiName: locked.parent, sourceIds: [PARENT.source] },
        ],
        targetOrgId: TARGET_ORG,
        writtenBetween: PART_0,
        journalId: 'run-cut',
        journalPart: 0,
        runUserId: MEMORY_ORG_USER,
      };
      const resumed: ForgeExecutionResult = {
        forgeId: 'run-resumed',
        status: 'success',
        graph: GRAPH,
        duration: 6_000,
        timestamp: at('10:02:05'),
        idRemapCount: 4,
        idRemapTable: tableOf(written),
        idRemapExisting: [ACCOUNT.source, PARENT.source],
        idRemapCreated: [
          { objectApiName: locked.child, sourceIds: ROWS.map(({ source }) => source) },
        ],
        targetOrgId: TARGET_ORG,
        writtenBetween: { first: at('10:02:01'), last: at('10:02:03') },
        retryOf: 'run-cut',
        resumed: true,
        wroteToEarlierParts: [PARENT.target],
        runUserId: MEMORY_ORG_USER,
      };
      store.set('forge:history', [resumed, cut], 'forge');
    });

    /** What the history says is left of the resume, which its line, Reports and `audit --left` count. */
    const leftOfTheResume = () => forgeRunCountsLeft(history()[0]);

    it('goes with the cut part, the resume’s records under it with it, counted, and left to the resume’s removal no more', async () => {
      const cut = await remove('run-cut', at('10:05:00'));

      expect(cut?.status).toBe('success');
      expect(cut?.objects[0]).toMatchObject({
        objectApiName: locked.parent,
        deleted: 1,
        tookOfOtherParts: { count: 2, objects: [locked.child] },
      });
      expect(cut?.objects[0]).not.toHaveProperty('cameAlong');
      expect(there()).toEqual([0, 0, 0]);
      expect(leftOfTheResume()).toEqual([]);
      expect(history()[0]?.undo).toEqual({
        removedAt: at('10:05:00'),
        deleted: 2,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
      expect(await refused('run-resumed', at('10:08:00'))).toEqual([
        `The records this run created were already deleted, on ${at('10:05:00')}.`,
      ]);
    });

    it('locks the resume’s records under it, changed since too: none is counted to go from under it', async () => {
      setClock(at('10:04:00'));
      org.edit(locked.parent, PARENT.target, { Description: 'Call first' }, COLLEAGUE);

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo-beside:request', { forgeId: 'run-resumed' }));

      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0]?.[0]).toMatchObject({
        type: 'forge:undo-beside:response',
        payload: { under: [], unread: [] },
      });
    });

    it('goes so once the resume’s removal, asked first, kept its own for it', async () => {
      const resumed = await remove('run-resumed', at('10:05:00'));
      expect(kept(resumed?.objects)).toEqual([[locked.child, 0, 2]]);
      expect(resumed?.heldByOtherParts).toEqual([{ forgeId: 'run-cut', objects: [locked.parent] }]);

      const cut = await remove('run-cut', at('10:08:00'));

      expect(cut?.status).toBe('success');
      expect(cut).not.toHaveProperty('otherPartsLeft');
      expect(there()).toEqual([0, 0, 0]);
      expect(leftOfTheResume()).toEqual([]);
      expect(history()[0]?.undo).toMatchObject({ deleted: 2, kept: 0 });
    });

    /** The second part as a retry of the first, asked for once that one had ended, which kept how it found and left the record. */
    function asRetry(from = at('10:00:03'), by = MEMORY_ORG_USER): void {
      const [second, cut] = history();
      const stampedAtResume = [{ id: PARENT.target, from, by, to: at('10:02:03') }];
      const said = { resumed: undefined, wroteToEarlierParts: undefined, stampedAtResume };
      store.set('forge:history', [{ ...second, ...said }, cut], 'forge');
    }

    it.each([
      ['the run retried', ['run-cut']],
      ['the retry', ['run-resumed', 'run-cut']],
    ])('goes whole of a run a retry wrote under, %s removed first', async (_first, order) => {
      asRetry();

      let last: ForgeUndoResult | undefined;
      for (const [n, forgeId] of order.entries())
        last = await remove(forgeId, at(`10:0${5 + n}:00`));

      expect(last?.status).toBe('success');
      expect(there()).toEqual([0, 0, 0]);
      expect(leftOfTheResume()).toEqual([]);
    });

    it('stays, whichever part goes first, when the retry found a colleague had changed it since the run', async () => {
      asRetry(at('10:01:00'), COLLEAGUE);

      await remove('run-resumed', at('10:05:00'));
      const cut = await remove('run-cut', at('10:08:00'));

      expect(kept(cut?.objects)).toContainEqual([locked.parent, 1, 0]);
      expect(there()).toEqual([1, 1, 2]);
    });

    describe('the ids of the resume in its journal, which wrote a second account', () => {
      const OTHER = { source: SRC('001', 2), target: TGT('001', 2) };
      let dir: string;
      let journal: ForgeRunJournal;
      let plans: ForgeRemovalPlanStore;

      beforeEach(async () => {
        dir = mkdtempSync(path.join(tmpdir(), 'sandforge-parts-locked-'));
        journal = nodeRunJournal(dir);
        let kept = '';
        plans = new ForgeRemovalPlanStore({
          storagePath: dir,
          readFile: async () => kept,
          writeFile: async (_file, content) => void (kept = content),
          rename: async () => {},
          mkdir: async () => {},
          listFiles: async () => [],
        });
        handler.setForgeOrchestrator(
          { on: vi.fn() } as never,
          { runJournal: journal, removalPlans: plans } as never,
        );
        await journal.begin('run-cut', TARGET_ORG, new Date(), undefined, MEMORY_ORG_USER);
        const run = journal.open('run-cut');
        run.beginPart(new Date(at('10:00:00')));
        run.setMapping('created', ACCOUNT.source, ACCOUNT.target, 'Account');
        run.setMapping('created', PARENT.source, PARENT.target, locked.parent);
        run.beginPart(new Date(at('10:02:00')));
        for (const { source, target } of ROWS) {
          run.setMapping('created', source, target, locked.child);
        }
        run.setMapping('created', OTHER.source, OTHER.target, 'Account');
        run.gaveStatus(locked.parent, PARENT.target);
        run.close();
        await journal.stop('run-cut', 'success', 'run-resumed');
        org.add('Account', { Id: OTHER.target, Name: 'B', ...byTheRun(at('10:02:02')) });
        const [resumed, cut] = history();
        const inJournal: ForgeExecutionResult = {
          ...resumed,
          idRemapTable: {},
          idRemapExisting: [],
          idRemapCreated: [],
          idRemapByObject: [
            { objectApiName: 'Account', created: 1, linked: 0 },
            { objectApiName: locked.child, created: 2, linked: 0 },
          ],
          remapInJournal: true,
          createdCount: 3,
          journalId: 'run-cut',
          journalPart: 1,
        };
        store.set('forge:history', [inJournal, cut], 'forge');
        const plan = forgeRemovalPlanOf(inJournal);
        if (plan) await plans.put(plan);
      });

      afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
      });

      it('leaves that account alone to the resume’s removal, in the history and in the plan kept of it', async () => {
        const cut = await remove('run-cut', at('10:05:00'));

        expect(cut?.objects[0]?.tookOfOtherParts).toEqual({ count: 2, objects: [locked.child] });
        expect(there()).toEqual([1, 0, 0]);
        const account = [{ objectApiName: 'Account', count: 1 }];
        expect(leftOfTheResume()).toEqual(account);
        expect(history()[0]).not.toHaveProperty('undo');
        const plan = await plans.get('run-resumed');
        expect(plan && forgeRemovalPlanCountsLeft(plan)).toEqual(account);

        const resumed = await remove('run-resumed', at('10:08:00'));

        expect(resumed?.status).toBe('success');
        expect(resumed?.objects).toEqual([
          expect.objectContaining({ objectApiName: 'Account', planned: 1, deleted: 1 }),
        ]);
        expect(leftOfTheResume()).toEqual([]);
        expect(await plans.get('run-resumed')).toBeUndefined();
      });
    });

    it('stays, as it was, for one of them a colleague changed after the resume, until what changed is asked for too', async () => {
      setClock(at('10:04:00'));
      org.edit(locked.child, ROWS[0].target, { Description: 'Typed' }, COLLEAGUE);

      const cut = await remove('run-cut', at('10:05:00'));

      expect(cut?.objects[0]).toMatchObject({ keptDependents: 1, heldBy: [locked.child] });
      expect(cut?.objects[0]).not.toHaveProperty('tookOfOtherParts');
      expect(org.all(locked.parent)[0]?.['Status']).toBe('Activated');
      expect(there()).toEqual([1, 1, 2]);

      setClock(at('10:08:00'));
      await handler.handle(buildMsg('forge:undo', { forgeId: 'run-cut', includeChanged: true }));
      expect(there()).toEqual([0, 0, 0]);
    });

    /** The resume as its entry dates it when it activated the record last, at `last`. */
    function activatedLast(last: string, dates: Partial<ForgeWrittenBetween> = {}): void {
      setClock(last);
      org.edit(locked.parent, PARENT.target, { Status: 'Activated' });
      const [resumed, cut] = history();
      const writtenBetween = { first: at('10:02:01'), last, ...dates };
      store.set('forge:history', [{ ...resumed, writtenBetween }, cut], 'forge');
    }

    /** That the cut part's removal keeps the record for the resume's one changed under it, and takes neither. */
    async function staysWithAll(): Promise<void> {
      const cut = await remove('run-cut', at('10:05:00'));

      expect(cut?.objects[0]).toMatchObject({
        objectApiName: locked.parent,
        deleted: 0,
        keptDependents: 1,
        heldBy: [locked.child],
      });
      expect(cut?.objects[0]).not.toHaveProperty('tookOfOtherParts');
      expect(there()).toEqual([1, 1, 2]);
      expect(leftOfTheResume()).toEqual([{ objectApiName: locked.child, count: 2 }]);
    }

    it('stays for one of them a colleague changed while the resume was still writing', async () => {
      setClock(at('10:02:30'));
      org.edit(locked.child, ROWS[0].target, { Description: 'Typed' }, COLLEAGUE);
      activatedLast(at('10:02:40'));

      await staysWithAll();
    });

    it('stays for one of them changed by hand, as the run’s user even, once the resume was killed and before its last call landed', async () => {
      setClock(at('10:02:30'));
      org.edit(locked.child, ROWS[0].target, { Description: 'Typed' });
      activatedLast(at('10:02:40'), { stoppedAt: at('10:02:05') });

      await staysWithAll();
    });
  });

  describe('past the bound of ids the history keeps, which its journal keeps instead', () => {
    const JOURNAL = 'run-journal';
    const CONFIG: ForgeConfig = {
      inputMode: 'soql',
      soqlQuery: 'SELECT Id FROM Account',
      depth: 'direct',
      sourceOrgId: 'src-org',
      targetOrgId: TARGET_ORG,
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    };
    /** The contacts of the cut part, past the bound with nothing else. */
    const contact = (n: number) => ({ source: SRC('003', n), target: TGT('003', n) });
    const CONTACTS = Array.from({ length: HISTORY_IDS_BOUND + 1 }, (_, n) => contact(n + 1));
    let dir: string;
    let journal: ForgeRunJournal;

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'sandforge-parts-journal-'));
      journal = nodeRunJournal(dir);
      handler.setForgeOrchestrator({ on: vi.fn() } as never, { runJournal: journal } as never);
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    /**
     * The part a closed window stopped: the account, its contacts and the
     * opportunity, from 10:00:01 to 10:00:03, listed as interrupted by the
     * window opened after.
     */
    async function cutPart(): Promise<void> {
      setClock(at('10:00:00'));
      await journal.begin(
        JOURNAL,
        TARGET_ORG,
        new Date(),
        {
          sourceOrgId: 'src-org',
          fingerprint: 'a'.repeat(64),
          startedWith: { graph: GRAPH, config: CONFIG },
        },
        MEMORY_ORG_USER,
      );
      const store = journal.open(JOURNAL);
      store.beginPart(new Date());
      const wrote = (object: string, rows: ReadonlyArray<typeof ACCOUNT>, time: string): void => {
        store.answered(store.sent(object, [], [], new Date(at(time))));
        for (const { source, target } of rows) store.setMapping('created', source, target, object);
      };
      wrote('Account', [ACCOUNT], '10:00:01');
      org.add('Account', { Id: ACCOUNT.target, ...byTheRun(at('10:00:01')) });
      wrote('Contact', CONTACTS, '10:00:02');
      for (const { target } of CONTACTS) {
        org.add('Contact', {
          Id: target,
          AccountId: ACCOUNT.target,
          ...byTheRun(at('10:00:02')),
        });
      }
      wrote('Opportunity', [OPPORTUNITY], '10:00:03');
      org.add('Opportunity', {
        Id: OPPORTUNITY.target,
        AccountId: ACCOUNT.target,
        ContactId: null,
        SyncedQuoteId: null,
        ...byTheRun(at('10:00:03')),
      });
      store.close();
      setClock(at('10:00:30'));
      await handler.handle(buildMsg('forge:history:list'));
      expect(history()).toEqual([
        expect.objectContaining({ forgeId: JOURNAL, interrupted: true, remapInJournal: true }),
      ]);
    }

    /** The part that took it up, from 10:02:01 to 10:02:03: the quote its opportunity syncs, and its line. */
    async function resumedPart(): Promise<void> {
      setClock(at('10:02:00'));
      const run = journal.open(JOURNAL);
      run.beginPart(new Date());
      run.keepStamps(stampsKeptLine(MEMORY_ORG_USER));
      const stamp = (time: string) => ({
        id: OPPORTUNITY.target,
        at: at(time),
        by: MEMORY_ORG_USER,
      });
      run.keepStamps(foundBeforeLine(1, [stamp('10:00:03')], new Date(at('10:02:01'))));
      run.answered(run.sent('Quote', [], [], new Date(at('10:02:01'))));
      run.setMapping('created', QUOTE.source, QUOTE.target, 'Quote');
      setClock(at('10:02:01'));
      org.add('Quote', {
        Id: QUOTE.target,
        OpportunityId: OPPORTUNITY.target,
        ...byTheRun(at('10:02:01')),
      });
      run.keepStamps(leftAfterLine(1, []));
      run.keepStamps(foundBeforeLine(2, [stamp('10:00:03')], new Date(at('10:02:02'))));
      setClock(at('10:02:02'));
      org.edit('Opportunity', OPPORTUNITY.target, { SyncedQuoteId: QUOTE.target });
      run.patched(OPPORTUNITY.target, 'SyncedQuoteId');
      run.keepStamps(leftAfterLine(2, [stamp('10:02:02')]));
      run.close();
      await journal.stop(JOURNAL, 'success', 'run-resumed');
      const resumed: ForgeExecutionResult = {
        forgeId: 'run-resumed',
        status: 'success',
        graph: GRAPH,
        duration: 3_000,
        timestamp: at('10:02:03'),
        idRemapCount: CONTACTS.length + 3,
        idRemapTable: {},
        idRemapExisting: [],
        idRemapCreated: [],
        idRemapByObject: [{ objectApiName: 'Quote', created: 1, linked: 0 }],
        remapInJournal: true,
        createdCount: 1,
        targetOrgId: TARGET_ORG,
        writtenBetween: { first: at('10:02:01'), last: at('10:02:01') },
        retryOf: JOURNAL,
        resumed: true,
        journalId: JOURNAL,
        journalPart: 1,
        runUserId: MEMORY_ORG_USER,
      };
      store.set('forge:history', [resumed, ...history()], 'forge');
    }

    it('nothing of the run is left, its opportunity the resume wrote to included', async () => {
      await cutPart();
      await resumedPart();

      await remove('run-resumed', at('10:05:00'));
      const cut = await remove(JOURNAL, at('10:08:00'));

      expect(kept(cut?.objects)).toEqual([]);
      expect(left()).toEqual({});
    });

    /** A retry of that part, from 10:02:01 to 10:02:02, in a journal of its own that says what it filled in and, `dated`, how it found it. */
    async function retried(dated: boolean): Promise<void> {
      setClock(at('10:02:00'));
      await journal.begin('run-retry', TARGET_ORG, new Date(), undefined, MEMORY_ORG_USER);
      const run = journal.open('run-retry');
      run.beginPart(new Date());
      if (dated) run.keepStamps(stampsKeptLine(MEMORY_ORG_USER));
      run.answered(run.sent('Quote', [], [], new Date(at('10:02:01'))));
      run.setMapping('created', QUOTE.source, QUOTE.target, 'Quote');
      const found = org.all('Opportunity')[0]?.LastModifiedDate;
      const stamp = (time: unknown) => ({
        id: OPPORTUNITY.target,
        at: String(time),
        by: MEMORY_ORG_USER,
      });
      if (dated) run.keepStamps(foundBeforeLine(1, [stamp(found)], new Date(at('10:02:02'))));
      setClock(at('10:02:02'));
      org.add('Quote', {
        Id: QUOTE.target,
        OpportunityId: OPPORTUNITY.target,
        ...byTheRun(at('10:02:02')),
      });
      org.edit('Opportunity', OPPORTUNITY.target, { SyncedQuoteId: QUOTE.target });
      run.patched(OPPORTUNITY.target, 'SyncedQuoteId');
      if (dated) run.keepStamps(leftAfterLine(1, [stamp(at('10:02:02'))]));
      run.close();
      const retry: ForgeExecutionResult = {
        forgeId: 'run-retry',
        status: 'success',
        graph: GRAPH,
        duration: 3_000,
        timestamp: at('10:02:03'),
        idRemapCount: CONTACTS.length + 3,
        idRemapTable: {},
        idRemapExisting: [],
        idRemapCreated: [],
        idRemapByObject: [{ objectApiName: 'Quote', created: 1, linked: 0 }],
        remapInJournal: true,
        createdCount: 1,
        targetOrgId: TARGET_ORG,
        writtenBetween: { first: at('10:02:02'), last: at('10:02:02') },
        retryOf: JOURNAL,
        journalId: 'run-retry',
        journalPart: 0,
        runUserId: MEMORY_ORG_USER,
      };
      store.set('forge:history', [retry, ...history()], 'forge');
    }

    it.each([
      ['noted how it found it', true],
      ['is of a version that noted no date', false],
    ])(
      'keeps the opportunity the run’s own user changed by hand before a retry that %s filled in its lookup',
      async (_which, dated) => {
        await cutPart();
        setClock(at('10:01:00'));
        org.edit('Opportunity', OPPORTUNITY.target, { StageName: 'Typed' }, MEMORY_ORG_USER);
        await retried(dated);

        await remove('run-retry', at('10:05:00'));
        const cut = await remove(JOURNAL, at('10:08:00'));

        expect(kept(cut?.objects)).toEqual([
          ['Opportunity', 1, 0],
          ['Account', 0, 1],
        ]);
        expect(left()).toEqual({ Account: 1, Opportunity: 1 });
      },
    );

    it('nothing is left of a run and its retry, which found the opportunity as the run had left it', async () => {
      await cutPart();
      await retried(true);

      await remove('run-retry', at('10:05:00'));
      await remove(JOURNAL, at('10:08:00'));

      expect(left()).toEqual({});
    });

    it("keeps, and counts, a contact the run's own user changed by hand between the parts", async () => {
      await cutPart();
      setClock(at('10:01:00'));
      org.edit('Contact', CONTACTS[5].target, { Title: 'Buyer' }, MEMORY_ORG_USER);
      await resumedPart();

      await remove('run-resumed', at('10:05:00'));
      const cut = await remove(JOURNAL, at('10:08:00'));

      // Read until the last write of the whole run, the contact went, without a word.
      expect(kept(cut?.objects)).toEqual([
        ['Contact', 1, 0],
        ['Account', 0, 1],
      ]);
      expect(left()).toEqual({ Account: 1, Contact: 1 });
    });
  });
});
