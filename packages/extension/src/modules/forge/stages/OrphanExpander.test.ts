import { describe, it, expect, vi } from 'vitest';
import { REFUSALS, REFUSED_VALUES, answersInTurn, ordersOf } from '../../../test/refusesInTurn.js';
import { OrphanExpander, type OrphanExpansionInput } from './OrphanExpander.js';
import { IdRemapper } from '../IdRemapper.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import type { FieldInfo, ForgeExecutorDeps, InsertResult } from '../ForgeExecutor.js';
import type { ForgeGraphNode } from '@sandforge/shared';
import { RowsLeftToThePlatform } from '../../../core/common/platformRecords.js';
import { describesNoField } from '../../../core/metadata/describesNoField.js';
import {
  RELAYED_DUPLICATE_NOTE,
  canonicalRecordId,
  toSaveOutcome,
  toSaveOutcomes,
} from '../../../core/common/existingRecordMatch.js';
import { writeAsTheOrg } from '../../../test/realDescribes.js';
import { ValidationRulesOrg, type OrgRule } from '../../../test/validationRulesOrg.js';
import { notLinkedNote, unnamedRefusalNote } from '../uniquePersonalFields.js';
import { matchedOnTheRunsOwnNote } from '../duplicateRuleMatch.js';
import { fictionalNumberNote } from '../fictionalNumberLink.js';
import type { RecordTypePicklists } from '../../../core/metadata/recordTypePicklists.js';
import { RecordTypeMapper } from '../../sync/RecordTypeMapper.js';
import { PicklistChangeTally, RecordTypePicklistReads } from './RecordTypePicklists.js';
import type { WrittenWithoutFields } from './BatchWriter.js';
import { ContactPointNeutralizer, FICTIONAL_NUMBERS } from './ContactPointNeutralizer.js';
import {
  CurrencyReplacementTally,
  orgCurrenciesOf,
} from '../../../core/common/recordCurrencies.js';
import { insertCallsIn } from '../insertCallJournal.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { callsInFlight, reconcileInFlight } from '../ForgeInFlight.js';
import { clockLine } from '../journalClock.js';

const ORPHAN_ID = '001AP00ORPHAN12'; // 15 alnum — passes SF_RECORD_ID_RE

/** What tells the ways out of an account a duplicate rule refused: the target requires its name alone. */
const RULED = { byRule: true, mayBeLeftOut: (field: string) => field !== 'Name' };

type ExpanderDeps = Pick<ForgeExecutorDeps, 'describeFields' | 'queryRecords' | 'insertRecords'>;

function makeNode(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}

const ASSET_FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  {
    name: 'AccountId',
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo: ['Account'],
    nillable: false,
  },
];

function makeDeps(overrides?: Partial<ExpanderDeps>): ExpanderDeps {
  return {
    describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false },
      {
        name: 'OwnerId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['User'],
      },
    ]),
    queryRecords: vi
      .fn<ExpanderDeps['queryRecords']>()
      .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme Insurance', OwnerId: '005USER' }]),
    insertRecords: vi
      .fn<ExpanderDeps['insertRecords']>()
      .mockResolvedValue([{ id: '001NEW', success: true, errors: [] }]),
    ...overrides,
  };
}

function makeInput(deps: ExpanderDeps, overrides?: Partial<OrphanExpansionInput>) {
  return {
    input: {
      node: makeNode('Asset'),
      fieldInfos: ASSET_FIELDS,
      records: [{ Id: '02iOLD1', AccountId: ORPHAN_ID }],
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      remapper: new IdRemapper(),
      scopeCache: new RecordScopeCache(),
      recordTypeMappings: undefined,
      recordTypeMapper: null,
      enabled: true,
      maxExpansions: 20,
      ...overrides,
    } satisfies OrphanExpansionInput,
    deps,
  };
}

describe('OrphanExpander', () => {
  it('sends a parent its owner when both orgs take one, neither excluded nor renamed', async () => {
    const TARGET_USER = '005TGT000000001AAA';
    const fields = await makeDeps().describeFields('src', 'Account');
    const ownerOf = vi.fn(async () => ({ id: TARGET_USER, mapped: false }));
    const sentWith = async (more: Partial<OrphanExpansionInput>, ofTheTarget = fields) => {
      const deps = makeDeps({
        describeFields: vi
          .fn<ExpanderDeps['describeFields']>()
          .mockImplementation(async (org) => (org === 'src' ? fields : ofTheTarget)),
      });
      await new OrphanExpander(deps).expandForNode(makeInput(deps, { ownerOf, ...more }).input);
      return vi.mocked(deps.insertRecords).mock.calls[0][2];
    };

    expect(await sentWith({})).toEqual([{ Name: 'Acme Insurance', OwnerId: TARGET_USER }]);
    expect(ownerOf).toHaveBeenCalledWith(
      'Account',
      expect.objectContaining({ OwnerId: '005USER' }),
      expect.objectContaining({ name: 'OwnerId' }),
    );
    ownerOf.mockClear();
    const without = [{ Name: 'Acme Insurance' }];
    expect(await sentWith({ fieldExclusions: { Account: ['OwnerId'] } })).toEqual(without);
    expect(await sentWith({ fieldMappings: { Account: { OwnerId: 'Rep__c' } } })).toEqual(without);
    expect(
      await sentWith(
        {},
        fields.map((f) => (f.name === 'OwnerId' ? { ...f, createable: false } : f)),
      ),
    ).toEqual(without);
    expect(ownerOf).not.toHaveBeenCalled();
  });

  it('neither reads nor writes a parent whose object the source describes without a field, and says so', async () => {
    const fields = await makeDeps().describeFields('src', 'Account');
    const deps = makeDeps({
      describeFields: vi
        .fn<ExpanderDeps['describeFields']>()
        .mockImplementation(async (org) => (org === 'src' ? [] : fields)),
    });
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(makeInput(deps).input);

    expect(deps.queryRecords).not.toHaveBeenCalled();
    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(expander.buildErrorReport()).toMatchObject({
      failedCount: 1,
      samples: [
        {
          recordSummary: `Account/${ORPHAN_ID}`,
          messages: [describesNoField('Account', 'source org')],
        },
      ],
    });
  });

  it('writes a parent again without an owner the target holds inactive, unless the user mapped it', async () => {
    const OWNER = '005TGT000000001AAA';
    const inactive = toSaveOutcome(
      {
        success: false,
        errors: [
          {
            statusCode: 'INACTIVE_OWNER_OR_USER',
            message: `operation performed with inactive user [${OWNER.slice(0, 15)}] as owner of account`,
            fields: [],
          },
        ],
      },
      'Account',
    );
    const run = async (mapped: boolean) => {
      const deps = makeDeps({
        insertRecords: vi
          .fn<ExpanderDeps['insertRecords']>()
          .mockResolvedValueOnce([inactive])
          .mockResolvedValue([{ id: '001NEW', success: true, errors: [] }]),
      });
      const onWrittenWithoutFields = vi.fn();
      const ownerOf = async () => ({ id: OWNER, mapped });
      const { input } = makeInput(deps, { ownerOf, onWrittenWithoutFields });
      const expander = new OrphanExpander(deps);
      await expander.expandForNode(input);
      return { deps, input, expander, onWrittenWithoutFields };
    };

    const again = await run(false);
    expect(vi.mocked(again.deps.insertRecords).mock.calls.map(([, , [row]]) => row)).toEqual([
      { Name: 'Acme Insurance', OwnerId: OWNER },
      { Name: 'Acme Insurance' },
    ]);
    expect(again.input.remapper.get(ORPHAN_ID)).toBe('001NEW');
    expect(again.onWrittenWithoutFields).toHaveBeenCalledWith('Account', {
      rows: 1,
      fields: [expect.objectContaining({ field: 'OwnerId', refusedBy: 'inactive-owner' })],
    });

    const kept = await run(true);
    expect(kept.deps.insertRecords).toHaveBeenCalledTimes(1);
    expect(kept.expander.buildErrorReport()?.samples[0].messages[0]).toContain('inactive user');
  });

  it('fetches+inserts a missing required parent and registers the mapping', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    const [, objectName, payload] = vi.mocked(deps.insertRecords).mock.calls[0];
    expect(objectName).toBe('Account');
    // Minimal payload: Id not createable, OwnerId orphan-nullified (omitted).
    expect(payload[0]).toEqual({ Name: 'Acme Insurance' });
    expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
    // Parent registered in scope cache for multi-hop children.
    expect(input.scopeCache?.has('Account')).toBe(true);
    expect(expander.buildErrorReport()).toBeNull();
  });

  it('neutralizes the email addresses and phone numbers of the parent it copies, unless the run keeps them', async () => {
    const withContactPoints = (): ExpanderDeps =>
      makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false },
          { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
          {
            name: 'Billing_Email__c',
            queryable: true,
            createable: true,
            isReference: false,
            type: 'string',
            length: 255,
          },
        ]),
        queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([
          {
            Id: ORPHAN_ID,
            Name: 'Acme Insurance',
            Phone: '+33 1 23 45 67 89',
            Billing_Email__c: 'billing@acme.com',
          },
        ]),
      });

    const neutralized = withContactPoints();
    const contactPoints = new ContactPointNeutralizer('salt');
    await new OrphanExpander(neutralized).expandForNode(
      makeInput(neutralized, { contactPoints }).input,
    );
    const kept = withContactPoints();
    await new OrphanExpander(kept).expandForNode(makeInput(kept).input);

    expect(vi.mocked(neutralized.insertRecords).mock.calls[0][2]).toEqual([
      {
        Name: 'Acme Insurance',
        Phone: expect.stringMatching(/^\+33 6 39 98 \d{2} \d{2}$/),
        Billing_Email__c: 'billing@acme.com.invalid',
      },
    ]);
    expect(contactPoints.report().values).toBe(2);
    expect(vi.mocked(kept.insertRecords).mock.calls[0][2]).toEqual([
      { Name: 'Acme Insurance', Phone: '+33 1 23 45 67 89', Billing_Email__c: 'billing@acme.com' },
    ]);
  });

  it('gives two parents whose number is typed two ways two numbers in a field the target alone holds unique', async () => {
    const OTHER_ID = '001AP00ORPHAN34';
    const written = new Map([
      [ORPHAN_ID, '0171/3920012'],
      [OTHER_ID, '01713920012'],
    ]);
    const id: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
    const phone = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
      type: 'phone',
      length: 40,
      ...more,
    });
    let created = 0;
    const deps = makeDeps({
      describeFields: vi
        .fn<ExpanderDeps['describeFields']>()
        .mockImplementation(async (org) =>
          org === 'src' ? [id, phone('Phone')] : [id, phone('Direct_Line__c', { unique: true })],
        ),
      queryRecords: vi
        .fn<ExpanderDeps['queryRecords']>()
        .mockImplementation(async (_org, soql) =>
          [...written].flatMap(([Id, Phone]) => (soql.includes(Id) ? [{ Id, Phone }] : [])),
        ),
      insertRecords: vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockImplementation(async () => [
          { id: `001NEW${(created += 1)}`, success: true, errors: [] },
        ]),
    });
    const { input } = makeInput(deps, {
      records: [...written.keys()].map((AccountId, n) => ({ Id: `02iOLD${n}`, AccountId })),
      contactPoints: new ContactPointNeutralizer('salt'),
      fieldMappings: { Account: { Phone: 'Direct_Line__c' } },
    });

    await new OrphanExpander(deps).expandForNode(input);

    const sent = vi.mocked(deps.insertRecords).mock.calls.flatMap(([, , rows]) => rows);
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((row) => row['Direct_Line__c'])).size).toBe(2);
  });

  it('links the child to a parent the target already holds when it refuses the copy and names it', async () => {
    const deps: Pick<
      ForgeExecutorDeps,
      'describeFields' | 'queryRecords' | 'insertRecords' | 'describeObject'
    > = {
      ...makeDeps({
        insertRecords: vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([
          {
            id: '',
            success: false,
            errors: [
              'DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with id: 001Fk00000AbCdE',
            ],
          },
        ]),
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    };
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(input.remapper.get(ORPHAN_ID)).toBe('001Fk00000AbCdEIAV');
    expect(input.remapper.isExisting(ORPHAN_ID)).toBe(true);
    expect(expander.buildErrorReport()).toBeNull();
  });

  describe('a parent the run writes as a draft', () => {
    /** A contract the child cannot be written without, read activated from the source. */
    const CHILD_FIELDS: FieldInfo[] = [
      {
        name: 'ContractId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Contract'],
        nillable: false,
      },
    ];

    function contractDeps(insertRecords: ExpanderDeps['insertRecords']) {
      return {
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Status', queryable: true, createable: true, isReference: false },
          ]),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, Status: 'Activated' }]),
          insertRecords,
        }),
        describeObject: vi.fn(async () => ({ keyPrefix: '800', recordTypes: [] })),
      };
    }

    /** The run's own start as a draft: the status goes to Draft, and the one it had comes back. */
    const startAsDraft = async (
      _objectApiName: string,
      payload: Record<string, unknown>,
    ): Promise<string> => {
      const had = String(payload['Status']);
      payload['Status'] = 'Draft';
      return had;
    };

    it('writes it as a draft, and owes it the status it had once it is written', async () => {
      // Copied as read, an activated contract or order is refused by the
      // target — "choose Draft" — and the child that needed it with it.
      const deps = contractDeps(
        vi
          .fn<ExpanderDeps['insertRecords']>()
          .mockResolvedValue([{ id: '800NEW', success: true, errors: [] }]),
      );
      const oweStatus = vi.fn<(objectApiName: string, id: string, status: string) => void>();
      const { input } = makeInput(deps, {
        fieldInfos: CHILD_FIELDS,
        records: [{ Id: '02iOLD1', ContractId: ORPHAN_ID }],
        startAsDraft,
        oweStatus,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Status: 'Draft' }]);
      expect(input.remapper.get(ORPHAN_ID)).toBe('800NEW');
      expect(oweStatus).toHaveBeenCalledWith('Contract', '800NEW', 'Activated');
    });

    it('owes nothing to a parent the target already held, which the run never wrote', async () => {
      const deps = contractDeps(
        vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([
          {
            id: '',
            success: false,
            errors: [
              'DUPLICATE_VALUE: duplicate value found: ContractNumber duplicates value on record with id: 800Fk00000AbCdE',
            ],
          },
        ]),
      );
      const oweStatus = vi.fn<(objectApiName: string, id: string, status: string) => void>();
      const { input } = makeInput(deps, {
        fieldInfos: CHILD_FIELDS,
        records: [{ Id: '02iOLD1', ContractId: ORPHAN_ID }],
        startAsDraft,
        oweStatus,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(input.remapper.isExisting(ORPHAN_ID)).toBe(true);
      expect(oweStatus).not.toHaveBeenCalled();
    });
  });

  it('never links the child to the record a trigger of the target met itself', async () => {
    const refusal =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Account_After: execution of AfterInsert caused by: ' +
      'System.DmlException: Insert failed. First exception on row 0; first error: ' +
      'DUPLICATE_VALUE, duplicate value found: Key__c duplicates value on record with id: ' +
      '001Fk00000AbCdE: []';
    const deps = {
      ...makeDeps({
        insertRecords: vi
          .fn<ExpanderDeps['insertRecords']>()
          .mockResolvedValue([{ id: '', success: false, errors: [refusal] }]),
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    };
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
    expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
      refusal,
      RELAYED_DUPLICATE_NOTE,
    ]);
  });

  it('reports the expansion as failed when the refusal names a record of another object', async () => {
    const deps: Pick<
      ForgeExecutorDeps,
      'describeFields' | 'queryRecords' | 'insertRecords' | 'describeObject'
    > = {
      ...makeDeps({
        insertRecords: vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([
          {
            id: '',
            success: false,
            errors: [
              'DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with id: 003Fk00000MnOpQ',
            ],
          },
        ]),
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    };
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
    // The refusal is what the report says, as a row of the run's says it.
    expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
      'DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with id: 003Fk00000MnOpQ',
    ]);
  });

  describe('a lookup that can point at several objects', () => {
    /** A feed item's parent: it may not be left empty, and it can be one of several objects. */
    const FEED_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account', 'FeedItem', 'Opportunity', 'Quote'],
        nillable: false,
      },
    ];
    const QUOTE_ID = '0Q0AP00ORPHAN12';
    /** The source org's key prefixes. */
    const PREFIXES: Record<string, string> = {
      Account: '001',
      FeedItem: '0D5',
      Opportunity: '006',
      Quote: '0Q0',
    };
    /** The run telling the object of an id among the candidates, by its key prefix. */
    const objectOfById = () =>
      vi.fn(async (id: string, candidates: readonly string[]) =>
        candidates.find((object) => PREFIXES[object] === id.slice(0, 3)),
      );

    it('looks for the parent in the object its id belongs to, not in the first one the lookup names', async () => {
      // `ParentId` names its objects in alphabetical order: looked for among
      // the accounts, a quote was never found.
      const deps = makeDeps({
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ Id: QUOTE_ID, Name: 'Renewal' }]),
        insertRecords: vi
          .fn<ExpanderDeps['insertRecords']>()
          .mockResolvedValue([{ id: '0Q0NEW', success: true, errors: [] }]),
      });
      const objectOf = objectOfById();
      const { input } = makeInput(deps, {
        node: makeNode('FeedItem'),
        fieldInfos: FEED_FIELDS,
        records: [{ Id: '0D5OLD1', ParentId: QUOTE_ID }],
        objectOf,
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(objectOf).toHaveBeenCalledWith(QUOTE_ID, [
        'Account',
        'FeedItem',
        'Opportunity',
        'Quote',
      ]);
      expect(vi.mocked(deps.describeFields).mock.calls.map(([, object]) => object)).toEqual([
        'Quote',
        'Quote',
      ]);
      expect(vi.mocked(deps.queryRecords).mock.calls[0][1]).toBe(
        `SELECT Id, Name, OwnerId FROM Quote WHERE Id = '${QUOTE_ID}'`,
      );
      expect(vi.mocked(deps.insertRecords).mock.calls[0][1]).toBe('Quote');
      expect(input.remapper.get(QUOTE_ID)).toBe('0Q0NEW');
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('leaves the parent alone when the run cannot tell which object its id belongs to', async () => {
      // A feed item posted on a user: an object no copy writes, and none
      // of those the parent is looked for in.
      const deps = makeDeps();
      const { input } = makeInput(deps, {
        node: makeNode('FeedItem'),
        fieldInfos: FEED_FIELDS,
        records: [{ Id: '0D5OLD1', ParentId: '005AP00000USER1' }],
        objectOf: objectOfById(),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(deps.describeFields).not.toHaveBeenCalled();
      expect(deps.queryRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('leaves a parent of the node’s own object to the node', async () => {
      const deps = makeDeps();
      const { input } = makeInput(deps, {
        node: makeNode('FeedItem'),
        fieldInfos: FEED_FIELDS,
        records: [{ Id: '0D5OLD1', ParentId: '0D5AP00000POST1' }],
        objectOf: objectOfById(),
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(deps.describeFields).not.toHaveBeenCalled();
      expect(deps.insertRecords).not.toHaveBeenCalled();
    });
  });

  it('does nothing when disabled', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps, { enabled: false });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.queryRecords).not.toHaveBeenCalled();
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('does nothing when the budget is already exhausted', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps, { maxExpansions: 0 });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('respects the maxExpansions cap across eligible orphans', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps, {
      records: [
        { Id: '02iA', AccountId: '001AP00ORPHAN12' },
        { Id: '02iB', AccountId: '001AP00ORPHAN34' },
        { Id: '02iC', AccountId: '001AP00ORPHAN56' },
      ],
      maxExpansions: 2,
    });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).toHaveBeenCalledTimes(2);
  });

  it('says the parents past the cap, which it did not copy, of each node met after it too', async () => {
    // Twenty parents copied, the rest went unsaid: the rows that needed them
    // were refused, and nothing named the cap that left them without.
    const deps = makeDeps();
    const expander = new OrphanExpander(deps);
    const { input } = makeInput(deps, {
      records: [
        { Id: '02iA', AccountId: '001AP00ORPHAN12' },
        { Id: '02iB', AccountId: '001AP00ORPHAN34' },
        { Id: '02iC', AccountId: '001AP00ORPHAN56' },
      ],
      maxExpansions: 2,
    });
    await expander.expandForNode(input);
    // A node met once the cap is spent copies nothing, and its parents count.
    await expander.expandForNode({
      ...input,
      records: [{ Id: '02iD', AccountId: '001AP00ORPHAN78' }],
    });

    expect(deps.insertRecords).toHaveBeenCalledTimes(2);
    expect(expander.capReport()).toEqual({ cap: 2, notCopied: 2, objects: ['Account'] });
  });

  it('says no cap reached when every parent was copied', async () => {
    const deps = makeDeps();
    const expander = new OrphanExpander(deps);
    const { input } = makeInput(deps);

    await expander.expandForNode(input);

    expect(expander.capReport()).toBeNull();
  });

  it('skips nillable (non-required) references', async () => {
    const deps = makeDeps();
    const fields = ASSET_FIELDS.map((f) => ({ ...f, nillable: true }));
    const { input } = makeInput(deps, { fieldInfos: fields });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('refuses to expand excluded system objects (User)', async () => {
    const deps = makeDeps();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'OwnerId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['User'],
        nillable: false,
      },
    ];
    const { input } = makeInput(deps, {
      fieldInfos: fields,
      records: [{ Id: '02iOLD1', OwnerId: '005USER0000001' }],
    });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('skips self-references (same-object parents)', async () => {
    const deps = makeDeps();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Asset'],
        nillable: false,
      },
    ];
    const { input } = makeInput(deps, {
      fieldInfos: fields,
      records: [{ Id: '02iOLD1', ParentId: '02iPARENT000001' }],
    });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('skips orphans already present in the remapper', async () => {
    const deps = makeDeps();
    const remapper = new IdRemapper();
    remapper.add(ORPHAN_ID, '001ALREADY');
    const { input } = makeInput(deps, { remapper });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.queryRecords).not.toHaveBeenCalled();
  });

  it('negative-caches failed expansions and reports them once', async () => {
    const deps = makeDeps({
      insertRecords: vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValue([{ id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] }]),
    });
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);
    await expander.expandForNode(input); // same orphan again — must not retry

    expect(deps.queryRecords).toHaveBeenCalledTimes(1);
    const report = expander.buildErrorReport();
    expect(report).not.toBeNull();
    expect(report?.objectApiName).toBe('__expandOrphanParents__');
    expect(report?.failedCount).toBe(1);
    // Attempted once: the second node's ask, answered by the negative cache,
    // tried nothing.
    expect(report?.attemptedCount).toBe(1);
    expect(report?.samples[0].messages).toEqual(['REQUIRED_FIELD_MISSING']);
    // The object it is of, which the key of the report does not say.
    expect(report?.parentsNotCopied).toEqual([{ objectApiName: 'Account', count: 1 }]);
  });

  it('counts every parent it could not copy, its samples three of them', async () => {
    // Counted by its samples, a run that could copy none of five parents
    // reported three, which the results page said as the parents not copied.
    const orphans = ['01', '02', '03', '04', '05'].map((n) => `001AP00ORPHAN${n}`);
    const deps = makeDeps({
      queryRecords: vi.fn<ExpanderDeps['queryRecords']>(async (_org, soql) => {
        const id = orphans.find((orphan) => soql.includes(orphan));
        return id ? [{ Id: id, Name: `Parent ${id}` }] : [];
      }),
      insertRecords: vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValue([{ id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] }]),
    });
    const { input } = makeInput(deps, {
      records: orphans.map((orphan, i) => ({ Id: `02iOLD${String(i)}`, AccountId: orphan })),
    });
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(deps.insertRecords).toHaveBeenCalledTimes(5);
    const report = expander.buildErrorReport();
    expect(report?.failedCount).toBe(5);
    expect(report?.samples).toHaveLength(3);
  });

  it('counts as attempted the parents it copied and those it could not', async () => {
    // Counted by the copies alone, the errors panel read "1/2", one failed of
    // two tried, of three parents tried.
    const orphans = ['01', '02', '03'].map((n) => `001AP00ORPHAN${n}`);
    const deps = makeDeps({
      queryRecords: vi.fn<ExpanderDeps['queryRecords']>(async (_org, soql) => {
        const id = orphans.find((orphan) => soql.includes(orphan));
        return id ? [{ Id: id, Name: `Parent ${id}` }] : [];
      }),
      insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, _object, rows) =>
        rows.map((row) =>
          row.Name === `Parent ${orphans[2]}`
            ? { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] }
            : { id: `001NEW${String(row.Name).slice(-2)}`, success: true, errors: [] },
        ),
      ),
    });
    const { input } = makeInput(deps, {
      records: orphans.map((orphan, i) => ({ Id: `02iOLD${String(i)}`, AccountId: orphan })),
    });
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    const report = expander.buildErrorReport();
    expect(report?.failedCount).toBe(1);
    expect(report?.attemptedCount).toBe(3);
  });

  it('says the parent produced no new id when the target answers its insert with nothing', async () => {
    const deps = makeDeps({
      insertRecords: vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([]),
    });
    const { input } = makeInput(deps);
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
      'Orphan parent expansion produced no new id',
    ]);
  });

  it('captures invalid record IDs as error samples instead of throwing', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps, {
      records: [{ Id: '02iOLD1', AccountId: 'NOT-A-VALID-ID!' }],
    });
    const expander = new OrphanExpander(deps);
    await expander.expandForNode(input);

    expect(deps.queryRecords).not.toHaveBeenCalled();
    const report = expander.buildErrorReport();
    expect(report?.samples[0].messages[0]).toContain('Invalid Salesforce record ID');
  });

  it('refuses a malformed parent object name before any describe goes out', async () => {
    const deps = makeDeps();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'Weird__c',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Bad/../Name'],
        nillable: false,
      },
    ];
    const { input } = makeInput(deps, {
      fieldInfos: fields,
      records: [{ Id: '02iOLD1', Weird__c: ORPHAN_ID }],
    });
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(deps.describeFields).not.toHaveBeenCalled();
    expect(deps.queryRecords).not.toHaveBeenCalled();
    expect(deps.insertRecords).not.toHaveBeenCalled();
    const report = expander.buildErrorReport();
    expect(report?.samples).toHaveLength(1);
    expect(report?.samples[0].recordSummary).toBe(`Bad/../Name/${ORPHAN_ID}`);
  });

  it('does not expand a required reference to a job table discovery also excludes', async () => {
    const deps = makeDeps();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'AsyncApexJobId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['AsyncApexJob'],
        nillable: false,
      },
    ];
    const { input } = makeInput(deps, {
      fieldInfos: fields,
      records: [{ Id: '02iOLD1', AsyncApexJobId: '707AP00000JOB01' }],
    });

    await new OrphanExpander(deps).expandForNode(input);

    expect(deps.describeFields).not.toHaveBeenCalled();
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('does not expand a reference to an excluded object whatever the case its name is written in', async () => {
    // Salesforce reads an object's name whatever its case; the list was read
    // in the describe's case alone.
    const deps = makeDeps();
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'Job__c',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['asyncapexjob'],
        nillable: false,
      },
    ];
    const { input } = makeInput(deps, {
      fieldInfos: fields,
      records: [{ Id: '02iOLD1', Job__c: '707AP00000JOB01' }],
    });

    await new OrphanExpander(deps).expandForNode(input);

    expect(deps.describeFields).not.toHaveBeenCalled();
    expect(deps.insertRecords).not.toHaveBeenCalled();
  });

  it('copies a Person Account parent without its computed Name, keeping __pc fields', async () => {
    const deps = makeDeps({
      describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false },
        { name: 'LastName', queryable: true, createable: true, isReference: false },
        { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
        { name: 'Loyalty__pc', queryable: true, createable: true, isReference: false },
      ]),
      queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([
        {
          Id: ORPHAN_ID,
          Name: 'Jane Doe',
          LastName: 'Doe',
          // The SOAP-normalized form some jsforce paths return.
          IsPersonAccount: 1,
          Loyalty__pc: 'Gold',
        },
      ]),
    });
    const { input } = makeInput(deps);

    await new OrphanExpander(deps).expandForNode(input);

    const [, objectName, payload] = vi.mocked(deps.insertRecords).mock.calls[0];
    expect(objectName).toBe('Account');
    expect(payload[0]).toEqual({ LastName: 'Doe', Loyalty__pc: 'Gold' });
  });

  it("never sends a person account's contact on its own, and says why", async () => {
    // A contact role's contact, out of the clone's reach, is a person
    // account's. The platform writes it with its account; sent alone, with
    // its account's lookup left out as every parent's are, it would stand as
    // a contact of no account beside the platform's.
    const CONTACT_ID = '003AP00PERSON12';
    const deps = makeDeps({
      describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'LastName', queryable: true, createable: true, isReference: false },
        { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
      ]),
      queryRecords: vi
        .fn<ExpanderDeps['queryRecords']>()
        .mockResolvedValue([{ Id: CONTACT_ID, LastName: 'Doe', IsPersonAccount: true }]),
    });
    const { input } = makeInput(deps, {
      node: makeNode('CaseContactRole'),
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'ContactId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Contact'],
          nillable: false,
        },
      ],
      records: [{ Id: '03jOLD1', ContactId: CONTACT_ID }],
    });
    const expander = new OrphanExpander(deps);

    await expander.expandForNode(input);

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(input.remapper.get(CONTACT_ID)).toBeUndefined();
    expect(expander.buildErrorReport()?.samples).toEqual([
      {
        recordSummary: `Contact/${CONTACT_ID}`,
        messages: [
          "Not copied: a person account's contact is written by the platform with its account, never on its own",
        ],
      },
    ]);
  });

  it('drops __pc fields from a Business Account parent', async () => {
    const deps = makeDeps({
      describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false },
        { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
        { name: 'Loyalty__pc', queryable: true, createable: true, isReference: false },
      ]),
      queryRecords: vi
        .fn<ExpanderDeps['queryRecords']>()
        .mockResolvedValue([
          { Id: ORPHAN_ID, Name: 'Acme', IsPersonAccount: null, Loyalty__pc: 'Gold' },
        ]),
    });
    const { input } = makeInput(deps);

    await new OrphanExpander(deps).expandForNode(input);

    const [, , payload] = vi.mocked(deps.insertRecords).mock.calls[0];
    expect(payload[0]).toEqual({ Name: 'Acme' });
  });

  it("copies a parent without the fields the run leaves out for holding a file's content", async () => {
    const address = `/services/data/v66.0/sobjects/Account/${ORPHAN_ID}/Logo__c`;
    const deps = makeDeps({
      describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false },
        { name: 'Logo__c', queryable: true, createable: true, isReference: false, type: 'base64' },
      ]),
      queryRecords: vi
        .fn<ExpanderDeps['queryRecords']>()
        .mockImplementation(async (_org, soql) =>
          soql.includes('Logo__c')
            ? [{ Id: ORPHAN_ID, Name: 'Acme', Logo__c: address }]
            : [{ Id: ORPHAN_ID, Name: 'Acme' }],
        ),
    });
    const leftOut: string[] = [];
    const { input } = makeInput(deps, {
      withoutFileContent: (objectApiName, fields) => {
        leftOut.push(
          ...fields.filter((f) => f.type === 'base64').map((f) => `${objectApiName}.${f.name}`),
        );
        return fields.filter((f) => f.type !== 'base64');
      },
    });

    await new OrphanExpander(deps).expandForNode(input);

    const [, , payload] = vi.mocked(deps.insertRecords).mock.calls[0];
    expect(payload[0]).toEqual({ Name: 'Acme' });
    expect(vi.mocked(deps.queryRecords).mock.calls[0][1]).not.toContain('Logo__c');
    expect(leftOut).toEqual(['Account.Logo__c']);
  });

  describe('a parent the platform writes itself', () => {
    const CHANGE = '0D5AP0000CHANGE'; // 15 alnum — passes SF_RECORD_ID_RE
    const COMMENT_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'FeedItemId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['FeedItem'],
        nillable: false,
      },
    ];
    const feedItemDeps = (): ExpanderDeps =>
      makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Type', queryable: true, createable: true, isReference: false },
        ]),
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ Id: CHANGE, Type: 'TrackedChange' }]),
      });

    it('never sends a tracked change it reads, notes it, and reports nothing failed', async () => {
      // Sent, the platform refuses it: "Cannot directly insert FeedItem with
      // type TrackedChange".
      const deps = feedItemDeps();
      const leftToThePlatform = new RowsLeftToThePlatform();
      const { input } = makeInput(deps, {
        node: makeNode('FeedComment'),
        fieldInfos: COMMENT_FIELDS,
        records: [{ Id: '0D7AP0000COMMENT', FeedItemId: CHANGE }],
        leftToThePlatform,
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(leftToThePlatform.has(CHANGE)).toBe(true);
      expect(input.remapper.get(CHANGE)).toBeUndefined();
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('does not read again a parent already left to the platform', async () => {
      const deps = feedItemDeps();
      const leftToThePlatform = new RowsLeftToThePlatform();
      leftToThePlatform.keep('FeedItem', [{ Id: CHANGE, Type: 'TrackedChange' }]);
      const { input } = makeInput(deps, {
        node: makeNode('FeedComment'),
        fieldInfos: COMMENT_FIELDS,
        records: [{ Id: '0D7AP0000COMMENT', FeedItemId: CHANGE }],
        leftToThePlatform,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(deps.queryRecords).not.toHaveBeenCalled();
    });
  });

  it('sends a parent one of the two fields the platform takes one of, and an email without the copy of its sender', async () => {
    const parentSent = async (
      parent: string,
      record: Record<string, unknown>,
      fields: FieldInfo[],
    ): Promise<unknown> => {
      const deps = makeDeps({
        describeFields: vi
          .fn<ExpanderDeps['describeFields']>()
          .mockResolvedValue([
            { name: 'Id', queryable: true, createable: false, isReference: false },
            ...fields,
          ]),
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ Id: ORPHAN_ID, ...record }]),
      });
      const { input } = makeInput(deps, {
        node: makeNode('Note__c'),
        fieldInfos: [
          ASSET_FIELDS[0],
          { ...ASSET_FIELDS[1], name: 'Parent__c', referenceTo: [parent] },
        ],
        records: [{ Id: 'a01OLD1', Parent__c: ORPHAN_ID }],
      });
      await new OrphanExpander(deps).expandForNode(input);
      return vi.mocked(deps.insertRecords).mock.calls[0][2];
    };
    const taken = { queryable: true, createable: true, isReference: false };

    const SENDER = 'help@example.com';
    expect(
      await parentSent('EmailMessage', { FromAddress: SENDER, ValidatedFromAddress: SENDER }, [
        { name: 'FromAddress', type: 'email', ...taken },
        {
          name: 'ValidatedFromAddress',
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: [SENDER],
          ...taken,
        },
      ]),
    ).toEqual([{ FromAddress: SENDER }]);
    // Sent both, the platform refuses the line.
    expect(
      await parentSent('OpportunityLineItem', { Quantity: 2, UnitPrice: 5, TotalPrice: 10 }, [
        { name: 'Quantity', type: 'double', ...taken },
        { name: 'UnitPrice', type: 'currency', ...taken },
        { name: 'TotalPrice', type: 'currency', ...taken },
      ]),
    ).toEqual([{ Quantity: 2, UnitPrice: 5 }]);
  });

  it('sends an event of a series it brings along without the pattern, which would make the series', async () => {
    const VISIT = '00U000000000001AAA';
    const deps = makeDeps({
      describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
        { name: 'Recurrence2PatternText', queryable: true, createable: true, isReference: false },
      ]),
      queryRecords: vi
        .fn<ExpanderDeps['queryRecords']>()
        .mockResolvedValue([
          { Id: VISIT, Subject: 'Visit', Recurrence2PatternText: 'RRULE:FREQ=DAILY;COUNT=3' },
        ]),
    });
    const { input } = makeInput(deps, {
      node: makeNode('EventRelation'),
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'EventId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Event'],
          nillable: false,
        },
      ],
      records: [{ Id: '0RE000000000001AAA', EventId: VISIT }],
      leftToThePlatform: new RowsLeftToThePlatform(),
    });

    await new OrphanExpander(deps).expandForNode(input);

    expect(
      vi.mocked(deps.insertRecords).mock.calls.map(([, object, rows]) => [object, rows]),
    ).toEqual([['Event', [{ Subject: 'Visit' }]]]);
  });

  it('expands more than one wave of orphans (concurrency 4)', async () => {
    const deps = makeDeps();
    const { input } = makeInput(deps, {
      records: Array.from({ length: 6 }, (_, i) => ({
        Id: `02i${i}`,
        AccountId: `001AP00ORPHAN${i}${i}`,
      })),
    });
    await new OrphanExpander(deps).expandForNode(input);
    expect(deps.insertRecords).toHaveBeenCalledTimes(6);
  });

  describe("a parent goes in on the rules the run's own rows go in on", () => {
    /** The parent's record type in the source, and the one the mapping gives it in the target. */
    const SOURCE_RETAIL = '012AP0000000001AAA';
    const TARGET_RETAIL = '012AP0000000101AAA';
    const MAPPINGS = [
      { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
    ];
    const RULE = 'Enter the phone in international format';

    /** An account with a phone and a restricted picklist, described alike in both orgs. */
    const PARENT_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false },
      {
        name: 'Phone',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'phone',
        nillable: true,
      },
      {
        name: 'RecordTypeId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['RecordType'],
      },
      {
        name: 'Tier__c',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'picklist',
        restrictedPicklist: true,
        picklistValues: ['Gold', 'Silver', 'Bronze'],
        nillable: true,
      },
    ];
    const PARENT_ROW = {
      Id: ORPHAN_ID,
      Name: 'Acme',
      Phone: '555-0100',
      RecordTypeId: SOURCE_RETAIL,
      Tier__c: 'Gold',
    };
    /** What the target's record type Retail keeps of Tier__c: "Gold" is active, and not kept. */
    const RETAIL: RecordTypePicklists = new Map([
      ['Tier__c', { values: ['Silver', 'Bronze'], defaultValue: 'Silver' }],
    ]);

    const parentDeps = (
      insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValue([{ id: '001NEW', success: true, errors: [] }]),
      row: Record<string, unknown> = PARENT_ROW,
    ) =>
      makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(PARENT_FIELDS),
        queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([{ ...row }]),
        insertRecords,
      });

    /** The rule's refusal of the phone, as the writers read it from the platform. */
    const refusedOnThePhone = (): InsertResult =>
      toSaveOutcome(
        {
          success: false,
          errors: [
            { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: ['Phone'] },
          ],
        },
        'Account',
      );

    it("replaces a restricted value the parent's record type does not keep, and counts it in the run's tally", async () => {
      // Copied as read, the parent was refused — "bad value for restricted
      // picklist field" — and the row that needed it with it.
      const deps = parentDeps();
      const read = vi.fn(async (_object: string, _recordTypeId: string) => RETAIL);
      const picklistChanges = new PicklistChangeTally();
      const { input } = makeInput(deps, {
        recordTypeMappings: MAPPINGS,
        recordTypeMapper: new RecordTypeMapper(),
        recordTypePicklists: new RecordTypePicklistReads(read),
        picklistChanges,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', Phone: '555-0100', RecordTypeId: TARGET_RETAIL, Tier__c: 'Silver' },
      ]);
      expect(read.mock.calls).toEqual([['Account', TARGET_RETAIL]]);
      expect(picklistChanges.list()).toEqual([
        {
          objectApiName: 'Account',
          field: 'Tier__c',
          reason: 'record-type',
          values: ['Gold'],
          rows: 1,
          recordType: 'Retail',
          replacedBy: 'Silver',
          replacement: 'default',
        },
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
    });

    it('asks nothing more of a record type the run has read for its own rows', async () => {
      const deps = parentDeps();
      const read = vi.fn(async (_object: string, _recordTypeId: string) => RETAIL);
      const reads = new RecordTypePicklistReads(read);
      // The account node's rows, read before the parent was met.
      await reads.forRows({
        objectApiName: 'Account',
        rows: [{ ...PARENT_ROW, Id: '001AP00000OTHER' }],
        fields: new Map([['Tier__c', { multi: false, restricted: true, required: false }]]),
        written: () => true,
        recordTypeMappings: MAPPINGS,
      });
      const { input } = makeInput(deps, {
        recordTypeMappings: MAPPINGS,
        recordTypeMapper: new RecordTypeMapper(),
        recordTypePicklists: reads,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(read).toHaveBeenCalledTimes(1);
      expect(vi.mocked(deps.insertRecords).mock.calls[0][2][0]).toMatchObject({
        Tier__c: 'Silver',
      });
    });

    it("writes a parent in a currency the target does not hold active in its corporate currency, its amounts converted, and counts it in the run's tally", async () => {
      const currencyFields: FieldInfo[] = [
        {
          name: 'CurrencyIsoCode',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: ['USD', 'EUR'],
        },
        {
          name: 'AnnualRevenue',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'currency',
          precision: 18,
          scale: 0,
        },
      ];
      const deps = makeDeps({
        describeFields: vi
          .fn<ExpanderDeps['describeFields']>()
          .mockResolvedValue([...PARENT_FIELDS, ...currencyFields]),
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ ...PARENT_ROW, CurrencyIsoCode: 'GBP', AnnualRevenue: 790 }]),
      });
      const currencyChanges = new CurrencyReplacementTally();
      const { input } = makeInput(deps, {
        currencies: async () => ({
          source: orgCurrenciesOf([
            { IsoCode: 'USD', ConversionRate: 1, IsCorporate: true },
            { IsoCode: 'GBP', ConversionRate: 0.79 },
          ])!,
          target: orgCurrenciesOf([
            { IsoCode: 'USD', ConversionRate: 1, IsCorporate: true },
            { IsoCode: 'EUR', ConversionRate: 0.9 },
          ])!,
        }),
        currencyChanges,
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2][0]).toMatchObject({
        CurrencyIsoCode: 'USD',
        AnnualRevenue: 1000,
      });
      expect(currencyChanges.list()).toEqual([
        {
          objectApiName: 'Account',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'corporate',
          rows: 1,
          fields: ['AnnualRevenue'],
        },
      ]);
    });

    it('leaves out of a parent a restricted value the target does not hold', async () => {
      const deps = parentDeps(undefined, { ...PARENT_ROW, Tier__c: 'Platinum' });
      const picklistChanges = new PicklistChangeTally();
      const { input } = makeInput(deps, { picklistChanges });

      await new OrphanExpander(deps).expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', Phone: '555-0100', RecordTypeId: SOURCE_RETAIL },
      ]);
      expect(picklistChanges.list()).toEqual([
        {
          objectApiName: 'Account',
          field: 'Tier__c',
          reason: 'not-in-target',
          values: ['Platinum'],
          rows: 1,
        },
      ]);
    });

    it('copies it without the fields the user excluded, and a renamed one under the name the target has, as a row is', async () => {
      // Copied as read, a parent carried a field the user excluded from every
      // write, and a renamed one under a name the target may not have. The
      // field map answers for what the renamed one takes: not checked.
      const deps = makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
          ...PARENT_FIELDS,
          {
            name: 'Level__c',
            queryable: true,
            createable: true,
            isReference: false,
            type: 'picklist',
            restrictedPicklist: true,
            picklistValues: ['Bronze'],
          },
        ]),
        queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([{ ...PARENT_ROW }]),
      });
      const { input } = makeInput(deps, {
        fieldExclusions: { Account: ['Phone'] },
        fieldMappings: { Account: { Tier__c: 'Level__c' } },
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', RecordTypeId: SOURCE_RETAIL, Level__c: 'Gold' },
      ]);
    });

    it.each([
      ['holds a value', { Tier__c: 'Gold' }, {}, { Level__c: 'Gold' }],
      ['is empty', { Tier__c: null }, {}, { Level__c: 'Own' }],
      ['is empty, the name one an upsert may match by', { Tier__c: null }, { upserts: true }, {}],
      [
        'is read masked',
        { Tier__c: '****' },
        { maskedFieldsOf: async () => ['Tier__c'] },
        { Level__c: 'Own' },
      ],
    ])(
      'writes under a name the parent has already what a row would, where the field mapped there %s',
      async (_case, row, over, expected) => {
        // Read after the mapped field, the name's own value went over it.
        const deps = makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
            ...PARENT_FIELDS,
            {
              name: 'Level__c',
              queryable: true,
              createable: true,
              isReference: false,
              externalId: true,
            },
          ]),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', Level__c: 'Own', ...row }]),
        });
        const { input } = makeInput(deps, {
          fieldMappings: { Account: { Tier__c: 'Level__c' } },
          ...over,
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
          { Name: 'Acme', ...expected },
        ]);
      },
    );

    describe('its lookups', () => {
      const PARTNER = '001AP00PARTNER1';
      const STRANGER = '001AP00STRANGE1';
      const lookup = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
        name,
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
        nillable: true,
        ...more,
      });
      const linkedDeps = (
        insertRecords?: ReturnType<typeof vi.fn<ExpanderDeps['insertRecords']>>,
      ) =>
        makeDeps({
          describeFields: vi
            .fn<ExpanderDeps['describeFields']>()
            .mockResolvedValue([
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'Name', queryable: true, createable: true, isReference: false },
              lookup('ParentId'),
              lookup('Partner__c'),
              lookup('Computed__c', { createable: false }),
              lookup('OwnerId', { referenceTo: ['User'] }),
            ]),
          queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([
            {
              Id: ORPHAN_ID,
              Name: 'Acme',
              ParentId: STRANGER,
              Partner__c: PARTNER,
              Computed__c: PARTNER,
              OwnerId: '005USER',
            },
          ]),
          ...(insertRecords ? { insertRecords } : {}),
        });
      const holding = (): IdRemapper => {
        const remapper = new IdRemapper();
        remapper.add(PARTNER, '001TPARTNER');
        return remapper;
      };

      it('go with it at the records the run has in the target, and are left empty at any other', async () => {
        const deps = linkedDeps();
        const created: unknown[] = [];
        const { input } = makeInput(deps, {
          remapper: holding(),
          onCreated: (...told) => created.push(told),
        });

        await new OrphanExpander(deps).expandForNode(input);

        const sent = { Name: 'Acme', Partner__c: '001TPARTNER' };
        expect(vi.mocked(deps.insertRecords).mock.calls.map(([, , rows]) => rows)).toEqual([
          [sent],
        ]);
        expect(created).toEqual([['Account', expect.objectContaining({ Id: ORPHAN_ID }), sent]]);
      });

      it.each([
        ['excluded', { fieldExclusions: { Account: ['Partner__c'] } }, {}],
        [
          'renamed',
          { fieldMappings: { Account: { Partner__c: 'Reseller__c' } } },
          { Reseller__c: '001TPARTNER' },
        ],
      ] as const)('follow the user’s choices: %s', async (_, over, expected) => {
        const deps = linkedDeps();
        const { input } = makeInput(deps, { remapper: holding(), ...over });

        await new OrphanExpander(deps).expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
          { Name: 'Acme', ...expected },
        ]);
      });

      it('are left out of a second insert when the filter of one refused the parent, and it is counted', async () => {
        const refused = toSaveOutcome(
          {
            success: false,
            errors: [
              {
                statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
                message: 'Value does not exist or does not match filter criteria.',
                fields: ['Partner__c'],
              },
            ],
          },
          'Account',
        );
        const deps = linkedDeps(
          vi
            .fn<ExpanderDeps['insertRecords']>()
            .mockResolvedValueOnce([refused])
            .mockResolvedValueOnce([{ id: '001NEW', success: true, errors: [] }]),
        );
        const written: WrittenWithoutFields[] = [];
        const { input } = makeInput(deps, {
          remapper: holding(),
          onWrittenWithoutFields: (_object, without) => written.push(without),
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls.map(([, , rows]) => rows)).toEqual([
          [{ Name: 'Acme', Partner__c: '001TPARTNER' }],
          [{ Name: 'Acme' }],
        ]);
        expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
        expect(written.flatMap(({ fields }) => fields)).toMatchObject([
          { field: 'Partner__c', refusedBy: 'lookup-filter' },
        ]);
      });
    });

    it('reads the parent without the fields the user excluded, its lookups all the same', async () => {
      // Read and dropped before the write, an excluded field still left the
      // source with the parent it belonged to.
      const deps = parentDeps();
      const { input } = makeInput(deps, {
        fieldExclusions: { Account: ['Phone', 'RecordTypeId'] },
      });

      await new OrphanExpander(deps).expandForNode(input);

      const reads = vi
        .mocked(deps.queryRecords)
        .mock.calls.map(([, soql]) => soql)
        .filter((soql) => / FROM Account WHERE Id = /.test(soql));
      expect(reads).toHaveLength(1);
      expect(reads[0]).not.toMatch(/\bPhone\b/);
      expect(reads[0]).toMatch(/\bRecordTypeId\b/);
      expect(reads[0]).toMatch(/\bName\b/);
    });

    it("says once a record type whose values could not be read, and checks the parent's values against each field's", async () => {
      const deps = parentDeps();
      const notes: Array<[string, unknown]> = [];
      const { input } = makeInput(deps, {
        recordTypeMappings: MAPPINGS,
        recordTypeMapper: new RecordTypeMapper(),
        recordTypePicklists: new RecordTypePicklistReads(async () => {
          throw new Error('INVALID_TYPE: not supported by the UI API');
        }),
        onRecordTypeNote: (object, note) => notes.push([object, note]),
      });

      await new OrphanExpander(deps).expandForNode(input);

      expect(notes).toEqual([
        ['Account', { recordType: 'Retail', error: 'INVALID_TYPE: not supported by the UI API' }],
      ]);
      // Active in the target, "Gold" goes as read.
      expect(vi.mocked(deps.insertRecords).mock.calls[0][2][0]).toMatchObject({ Tier__c: 'Gold' });
    });

    it('writes a parent a validation rule refused on a field it named once more without it, and counts it', async () => {
      // Refused on its phone, the parent went down, and the row that needed
      // it with it.
      const insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValueOnce([refusedOnThePhone()])
        .mockResolvedValueOnce([{ id: '001NEW', success: true, errors: [] }]);
      const deps = parentDeps(insertRecords);
      const written: Array<[string, WrittenWithoutFields]> = [];
      const { input } = makeInput(deps, {
        onWrittenWithoutFields: (object, without) => written.push([object, without]),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(insertRecords.mock.calls.map(([, , rows]) => rows)).toEqual([
        [{ Name: 'Acme', Phone: '555-0100', RecordTypeId: SOURCE_RETAIL, Tier__c: 'Gold' }],
        [{ Name: 'Acme', RecordTypeId: SOURCE_RETAIL, Tier__c: 'Gold' }],
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
      expect(written).toEqual([
        [
          'Account',
          {
            rows: 1,
            fields: [
              {
                field: 'Phone',
                refusedBy: 'validation-rule',
                reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
                rows: 1,
              },
            ],
          },
        ],
      ]);
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('writes a parent a restricted picklist refused for its value once more without the field, and counts it', async () => {
      // Active in the target, "Gold" passes the check; the record type the
      // parent goes in with takes none of the field's values all the same.
      const insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValueOnce([
          toSaveOutcome(
            {
              success: false,
              errors: [
                {
                  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                  message: 'bad value for restricted picklist field: Gold',
                  fields: ['Tier__c'],
                },
              ],
            },
            'Account',
          ),
        ])
        .mockResolvedValueOnce([{ id: '001NEW', success: true, errors: [] }]);
      const deps = parentDeps(insertRecords);
      const written: Array<[string, WrittenWithoutFields]> = [];
      const { input } = makeInput(deps, {
        onWrittenWithoutFields: (object, without) => written.push([object, without]),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(insertRecords.mock.calls.map(([, , rows]) => rows)).toEqual([
        [{ Name: 'Acme', Phone: '555-0100', RecordTypeId: SOURCE_RETAIL, Tier__c: 'Gold' }],
        [{ Name: 'Acme', Phone: '555-0100', RecordTypeId: SOURCE_RETAIL }],
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
      expect(written).toEqual([
        [
          'Account',
          {
            rows: 1,
            fields: [
              {
                field: 'Tier__c',
                refusedBy: 'restricted-picklist',
                reason:
                  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold',
                rows: 1,
              },
            ],
          },
        ],
      ]);
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('writes a parent with the first value its record type takes in a field the target requires, its own refused', async () => {
      const refusedFor = (statusCode: string) =>
        toSaveOutcome(
          { success: false, errors: [{ statusCode, message: 'Not so', fields: ['Tier__c'] }] },
          'Account',
        );
      const insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValueOnce([refusedFor('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST')])
        .mockResolvedValueOnce([refusedFor('REQUIRED_FIELD_MISSING')])
        .mockResolvedValueOnce([{ id: '001NEW', success: true, errors: [] }]);
      const recordTypePicklists = vi.fn(
        async (): Promise<RecordTypePicklists> =>
          new Map([['Tier__c', { values: ['Gold', 'Silver'], defaultValue: null }]]),
      );
      const deps = { ...parentDeps(insertRecords), recordTypePicklists };
      const written: WrittenWithoutFields[] = [];
      const { input } = makeInput(deps, {
        onWrittenWithoutFields: (_object, without) => written.push(without),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(insertRecords.mock.calls.map(([, , rows]) => rows[0]['Tier__c'])).toEqual([
        'Gold',
        undefined,
        'Silver',
      ]);
      expect(recordTypePicklists.mock.calls).toEqual([['tgt', 'Account', SOURCE_RETAIL]]);
      expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
      expect(written).toEqual([
        {
          rows: 1,
          fields: [
            {
              field: 'Tier__c',
              refusedBy: 'restricted-picklist',
              reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Not so',
              rows: 1,
              replacedWith: 'Silver',
              firstOf: 'record-type',
            },
          ],
        },
      ]);
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('fails a parent whose list refuses the value given too, sent three times, with that refusal last', async () => {
      const refusedFor = (statusCode: string, message = 'Not so') =>
        toSaveOutcome(
          { success: false, errors: [{ statusCode, message, fields: ['Tier__c'] }] },
          'Account',
        );
      const LIST = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
      const insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValueOnce([refusedFor(LIST, 'bad value: Gold')])
        .mockResolvedValueOnce([refusedFor('REQUIRED_FIELD_MISSING')])
        .mockResolvedValueOnce([refusedFor(LIST, 'bad value: Silver')])
        // Sent without the field again, it would be refused for want of it, as before.
        .mockResolvedValue([refusedFor('REQUIRED_FIELD_MISSING')]);
      const deps = {
        ...parentDeps(insertRecords),
        recordTypePicklists: vi.fn(
          async (): Promise<RecordTypePicklists> =>
            new Map([['Tier__c', { values: ['Gold', 'Silver'], defaultValue: null }]]),
        ),
      };
      const onWrittenWithoutFields = vi.fn();
      const { input } = makeInput(deps, { onWrittenWithoutFields });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(insertRecords.mock.calls.map(([, , rows]) => rows[0]['Tier__c'])).toEqual([
        'Gold',
        undefined,
        'Silver',
      ]);
      expect(onWrittenWithoutFields).not.toHaveBeenCalled();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        `${LIST}: bad value: Silver [Tier__c]`,
        `Sent again without Tier__c after the first refusal: ${LIST}: bad value: Gold [Tier__c]`,
        'Sent again with Tier__c set to "Silver" after the second refusal: ' +
          'REQUIRED_FIELD_MISSING: Not so [Tier__c]',
      ]);
    });

    it('fails a parent refused again, never sent a third time, with both refusals', async () => {
      const insertRecords = vi
        .fn<ExpanderDeps['insertRecords']>()
        .mockResolvedValueOnce([refusedOnThePhone()])
        .mockResolvedValueOnce([
          { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Give a phone'] },
        ]);
      const deps = parentDeps(insertRecords);
      const onWrittenWithoutFields = vi.fn();
      const { input } = makeInput(deps, { onWrittenWithoutFields });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(insertRecords).toHaveBeenCalledTimes(2);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(onWrittenWithoutFields).not.toHaveBeenCalled();
      expect(expander.buildErrorReport()?.samples).toEqual([
        {
          recordSummary: `Account/${ORPHAN_ID}`,
          messages: [
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: Give a phone',
            `Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
          ],
        },
      ]);
    });

    it('writes a parent refused for several values, one a write, without each, whatever the order', async () => {
      const fields = Object.keys(REFUSED_VALUES).filter((name) => name !== 'Tier__c');
      const described: FieldInfo[] = [
        ...PARENT_FIELDS,
        ...fields.map((name) => ({
          name,
          queryable: true,
          createable: true,
          isReference: false,
          type: 'string',
          nillable: true,
        })),
      ];
      for (const [name, order] of ordersOf(['list', 'address', 'sender', 'price'])) {
        const answer = answersInTurn(
          order.map((each) => REFUSALS[each]),
          '001NEW',
        );
        const insertRecords = vi.fn<ExpanderDeps['insertRecords']>(async (_org, _object, rows) =>
          rows.map(answer),
        );
        const deps = makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(described),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ ...PARENT_ROW, ...REFUSED_VALUES }]),
          insertRecords,
        });
        const written: WrittenWithoutFields[] = [];
        const { input } = makeInput(deps, {
          onWrittenWithoutFields: (_object, without) => written.push(without),
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID), name).toBe('001NEW');
        expect(
          written[0]?.fields.map(({ field }) => field),
          name,
        ).toEqual(order.map((each) => REFUSALS[each].fields[0]));
      }
    });

    it('sends once a parent a validation rule refused without naming a field', async () => {
      const unnamed = toSaveOutcome(
        {
          success: false,
          errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: [] }],
        },
        'Account',
      );
      const insertRecords = vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([unnamed]);
      const deps = parentDeps(insertRecords);
      const expander = new OrphanExpander(deps);
      const { input } = makeInput(deps);

      await expander.expandForNode(input);

      expect(insertRecords).toHaveBeenCalledTimes(1);
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
      ]);
    });

    describe('refused by a validation rule on a number the run wrote unreachable', () => {
      const PLUS_ONE: OrgRule = {
        object: 'Account',
        name: 'Phone_Format',
        message: RULE,
        formula: 'NOT(CONTAINS(Phone, "(0)"))',
      };

      /** A target that refuses a parent `refuses` finds against its rule, naming `fields`. */
      const refusing = (
        refuses: (row: Record<string, unknown>) => boolean,
        fields: readonly string[] = [],
      ) =>
        vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
          toSaveOutcomes(
            rows.map((row) =>
              refuses(row)
                ? { success: false, errors: [ValidationRulesOrg.refusal(RULE, fields)] }
                : { id: '001NEW', success: true, errors: [] },
            ),
            object,
          ),
        );

      const expand = async (insertRecords: ReturnType<typeof refusing>) => {
        const contactPoints = new ContactPointNeutralizer('salt');
        const onWrittenWithoutFields = vi.fn();
        const org = new ValidationRulesOrg([PLUS_ONE]);
        const deps = {
          ...parentDeps(insertRecords),
          queryTooling: async (_org: string, soql: string) => org.tooling(soql),
        };
        const { input } = makeInput(deps, { contactPoints, onWrittenWithoutFields });
        const expander = new OrphanExpander(deps);
        await expander.expandForNode(input);
        const phones = insertRecords.mock.calls.map(([, , rows]) => String(rows[0]['Phone']));
        return { input, contactPoints, onWrittenWithoutFields, phones, expander };
      };

      it.each([
        ['naming the field', ['Phone']],
        ['at the top of the page', []],
      ])('goes in with the number in another layout, refused %s', async (_how, fields) => {
        const { input, contactPoints, onWrittenWithoutFields, phones } = await expand(
          refusing((row) => !String(row['Phone']).includes('(0)'), fields),
        );

        expect(phones).toHaveLength(2);
        expect(phones[1]).toMatch(/^\+33 \(0\)6 39 98/);
        expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
        expect(onWrittenWithoutFields).not.toHaveBeenCalled();
        expect(contactPoints.report().refusedForms).toEqual([
          {
            objectApiName: 'Account',
            field: 'Phone',
            kind: 'phone',
            otherForm: 1,
            withoutField: 0,
          },
        ]);
      });

      it('goes in without the number once each layout of it is refused, and counts it', async () => {
        const { input, contactPoints, onWrittenWithoutFields, phones } = await expand(
          refusing((row) => row['Phone'] !== undefined),
        );

        expect(phones).toHaveLength(4);
        expect(phones.at(-1)).toBe('undefined');
        expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
        expect(onWrittenWithoutFields).toHaveBeenCalledTimes(1);
        expect(contactPoints.report().refusedForms).toMatchObject([
          { otherForm: 0, withoutField: 1 },
        ]);
      });

      it('fails with what was tried when the target refuses it without the number too', async () => {
        const { input, expander } = await expand(refusing(() => true));

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages.at(-1)).toBe(
          'Validation rule Phone_Format of the target refused the row without naming a field. It ' +
            'reads Phone, which the run wrote unreachable: none of the other forms that reach no ' +
            'one was taken, nor the row without it.',
        );
      });
    });

    describe('refused by a blocking duplicate rule, a value of it replaced or kept as read', () => {
      /** The account of another person the rule matched. */
      const ANOTHERS = '001Fk00000AbCdE';
      const MASTER = '012000000000000AAA';
      const CURRENCY_FIELDS: FieldInfo[] = [
        {
          name: 'CurrencyIsoCode',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: ['USD', 'EUR'],
          defaultedOnCreate: true,
        },
        {
          name: 'AnnualRevenue',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'currency',
          precision: 18,
          scale: 0,
          nillable: true,
        },
      ];

      /**
       * A target whose blocking rule refuses an account `matches` says it
       * matches, as the REST API answers a duplicate rule: a call of records
       * hears the code alone, a record sent on its own the account of another
       * person it matched. Any other account is written.
       */
      const ruled = (matches: (row: Record<string, unknown>) => boolean) => {
        const answered = (row: Record<string, unknown>, matched: object) =>
          matches(row)
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'DUPLICATES_DETECTED',
                    message: 'Use one of these records?',
                    fields: [],
                    ...matched,
                  },
                ],
              }
            : { id: '001NEW', success: true, errors: [] };
        const named = {
          duplicateResult: {
            matchResults: [
              {
                entityType: 'Account',
                matchRecords: [{ record: { attributes: { type: 'Account' }, Id: ANOTHERS } }],
              },
            ],
          },
        };
        return {
          insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
            toSaveOutcomes(
              rows.map((row) => answered(row, {})),
              object,
            ),
          ),
          insertAlone: vi.fn(async (_org: string, object: string, row: Record<string, unknown>) =>
            toSaveOutcome(answered(row, named), object),
          ),
        };
      };

      /** The run's reads of what Retail keeps of Tier__c, and its mapping of record types. */
      const typed = () => ({
        recordTypeMappings: MAPPINGS,
        recordTypeMapper: new RecordTypeMapper(),
        recordTypePicklists: new RecordTypePicklistReads(async () => RETAIL),
      });

      it('fails a parent whose restricted value the run replaced by its record type’s default, which the rule matched', async () => {
        const deps = {
          ...parentDeps(),
          ...ruled((row) => row['Name'] === 'Acme' && row['Tier__c'] === 'Silver'),
        };
        const { input } = makeInput(deps, typed());
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
          { Name: 'Acme', Phone: '555-0100', RecordTypeId: TARGET_RETAIL, Tier__c: 'Silver' },
        ]);
        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
          'DUPLICATES_DETECTED: Use one of these records?',
          unnamedRefusalNote('Account', ['Tier__c'], RULED),
        ]);
      });

      it('fails a parent whose currency the run replaced and whose amount it converted, which the rule matched', async () => {
        const deps = {
          ...ruled((row) => row['Name'] === 'Acme' && row['CurrencyIsoCode'] === 'USD'),
          describeFields: vi
            .fn<ExpanderDeps['describeFields']>()
            .mockResolvedValue([...PARENT_FIELDS, ...CURRENCY_FIELDS]),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([
              { ...PARENT_ROW, Tier__c: 'Silver', CurrencyIsoCode: 'GBP', AnnualRevenue: 790 },
            ]),
        };
        const { input } = makeInput(deps, {
          currencies: async () => ({
            source: orgCurrenciesOf([
              { IsoCode: 'USD', ConversionRate: 1, IsCorporate: true },
              { IsoCode: 'GBP', ConversionRate: 0.79 },
            ])!,
            target: orgCurrenciesOf([
              { IsoCode: 'USD', ConversionRate: 1, IsCorporate: true },
              { IsoCode: 'EUR', ConversionRate: 0.9 },
            ])!,
          }),
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2][0]).toMatchObject({
          CurrencyIsoCode: 'USD',
          AnnualRevenue: 1000,
        });
        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
          unnamedRefusalNote('Account', ['CurrencyIsoCode', 'AnnualRevenue'], RULED),
        );
      });

      it.each([
        [
          'its value one its record type keeps, the record type mapped to the target’s',
          { Tier__c: 'Silver' },
        ],
        ['on the master record type, read by its id', { Tier__c: 'Silver', RecordTypeId: MASTER }],
        ['on the master record type, read empty', { Tier__c: 'Silver', RecordTypeId: null }],
      ])(
        'links as before a parent sent as read, %s, which a rule on its name matched',
        async (_case, read) => {
          // Sent without the master's id, which the target gives its own
          // default: the run wrote nothing of it, and it is linked.
          const deps = {
            ...parentDeps(undefined, { ...PARENT_ROW, ...read }),
            ...ruled((row) => row['Name'] === 'Acme'),
          };
          const { input } = makeInput(deps, typed());
          const expander = new OrphanExpander(deps);

          await expander.expandForNode(input);

          expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
          expect(expander.buildErrorReport()).toBeNull();
        },
      );
    });

    describe('a person account', () => {
      const PERSON = '001AP00PERSON12';
      const PERSON_CONTACT = '003AP00PERSON12';
      const PLATFORM_CONTACT = '003TG00PLATFORM';
      /** A case whose account and contact may not be left empty, both a person account's. */
      const CASE_FIELDS: FieldInfo[] = [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        ...(['Account', 'Contact'] as const).map((object): FieldInfo => ({
          name: `${object}Id`,
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: [object],
          nillable: false,
        })),
      ];
      const personDeps = (insertRecords?: ExpanderDeps['insertRecords']) => ({
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>(async (_org, object) => [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'LastName', queryable: true, createable: true, isReference: false },
            { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
            ...(object === 'Account'
              ? [
                  {
                    name: 'PersonContactId',
                    queryable: true,
                    createable: false,
                    updateable: false,
                    isReference: true,
                    referenceTo: ['Contact'],
                  },
                ]
              : []),
          ]),
          queryRecords: vi.fn<ExpanderDeps['queryRecords']>(async (_org, soql) =>
            soql.includes('FROM Account')
              ? [
                  {
                    Id: PERSON,
                    LastName: 'Doe',
                    IsPersonAccount: true,
                    PersonContactId: PERSON_CONTACT,
                  },
                ]
              : [{ Id: PERSON_CONTACT, LastName: 'Doe', IsPersonAccount: true }],
          ),
          ...(insertRecords ? { insertRecords } : {}),
        }),
        describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
      });
      /** The run's link: the contact the platform wrote with each account, mapped from the source's. */
      const linkingThrough = (remapper: IdRemapper) =>
        vi.fn(async (accounts: readonly Record<string, unknown>[]) => {
          for (const account of accounts) {
            remapper.addExisting(String(account['PersonContactId']), PLATFORM_CONTACT);
          }
        });

      it('links the contact the platform wrote with a person account it copied, before any contact is copied', async () => {
        // The case needs both. Copied side by side, the contact was refused as
        // a person account's — never copied on its own — and the case with it.
        const deps = personDeps();
        const remapper = new IdRemapper();
        const linkPersonContacts = linkingThrough(remapper);
        const { input } = makeInput(deps, {
          node: makeNode('Case'),
          fieldInfos: CASE_FIELDS,
          records: [{ Id: '500OLD1', AccountId: PERSON, ContactId: PERSON_CONTACT }],
          remapper,
          linkPersonContacts,
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls.map(([, object]) => object)).toEqual([
          'Account',
        ]);
        expect(linkPersonContacts).toHaveBeenCalledWith([
          { Id: PERSON, LastName: 'Doe', IsPersonAccount: true, PersonContactId: PERSON_CONTACT },
        ]);
        expect(remapper.get(PERSON)).toBe('001NEW');
        expect(remapper.get(PERSON_CONTACT)).toBe(PLATFORM_CONTACT);
        // The contact was never read: nothing was left to copy.
        expect(
          vi.mocked(deps.queryRecords).mock.calls.some(([, soql]) => soql.includes('FROM Contact')),
        ).toBe(false);
        expect(expander.buildErrorReport()).toBeNull();
      });

      it('links the contact of a person account the target already held, found by the refusal of its copy', async () => {
        const deps = personDeps(
          vi.fn<ExpanderDeps['insertRecords']>().mockResolvedValue([
            {
              id: '',
              success: false,
              errors: [
                'DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: 001Fk00000AbCdE',
              ],
            },
          ]),
        );
        const remapper = new IdRemapper();
        const linkPersonContacts = linkingThrough(remapper);
        const { input } = makeInput(deps, {
          records: [{ Id: '02iOLD1', AccountId: PERSON }],
          remapper,
          linkPersonContacts,
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(remapper.isExisting(PERSON)).toBe(true);
        expect(linkPersonContacts).toHaveBeenCalledTimes(1);
        expect(remapper.get(PERSON_CONTACT)).toBe(PLATFORM_CONTACT);
      });

      it('copies a person account as the business one a target without person accounts makes of it, by its name', async () => {
        // Its name left out as a person account's is, the target — which
        // computes none — refused it: REQUIRED_FIELD_MISSING, Name.
        const deps = makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false },
            { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
          ]),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: PERSON, Name: 'Jane Doe', IsPersonAccount: true }]),
        });
        const { input } = makeInput(deps, {
          records: [{ Id: '02iOLD1', AccountId: PERSON }],
          personAccountsInTarget: async () => false,
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Name: 'Jane Doe' }]);
      });

      it("copies a person account's contact as any contact in a target without person accounts", async () => {
        // The target writes no contact with an account there: refused as one
        // the platform writes, the contact never went in, nor the row needing it.
        const deps = personDeps(
          vi
            .fn<ExpanderDeps['insertRecords']>()
            .mockResolvedValue([{ id: '003NEW', success: true, errors: [] }]),
        );
        const { input } = makeInput(deps, {
          node: makeNode('CaseContactRole'),
          fieldInfos: [CASE_FIELDS[0], CASE_FIELDS[2]],
          records: [{ Id: '03jOLD1', ContactId: PERSON_CONTACT }],
          personAccountsInTarget: async () => false,
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls).toEqual([
          ['tgt', 'Contact', [{ LastName: 'Doe' }]],
        ]);
        expect(input.remapper.get(PERSON_CONTACT)).toBe('003NEW');
        expect(expander.buildErrorReport()).toBeNull();
      });

      it('copies a person account the target takes as a business one as such: its name kept, no field only a person account holds', async () => {
        // Its record type in the target a business account's, the target
        // refused it without its name, and with its person fields.
        const PERSON_TYPE = '012AP0000000001AAA';
        const read = {
          Id: PERSON,
          Name: 'Jane Doe',
          LastName: 'Doe',
          PersonEmail: 'person@example.com',
          Tier__pc: 'Gold',
          RecordTypeId: PERSON_TYPE,
          IsPersonAccount: true,
        };
        const deps = makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
            { name: 'Id', queryable: true, createable: false, isReference: false },
            ...['Name', 'LastName', 'PersonEmail', 'Tier__pc'].map((name): FieldInfo => ({
              name,
              queryable: true,
              createable: true,
              isReference: false,
            })),
            {
              name: 'RecordTypeId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['RecordType'],
            },
            { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
          ]),
          queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([{ ...read }]),
        });
        const businessAccountsAmong = vi.fn(
          async (rows: readonly Record<string, unknown>[], _recordTypeWritten: boolean) =>
            new Set(rows),
        );
        const { input } = makeInput(deps, {
          records: [{ Id: '02iOLD1', AccountId: PERSON }],
          personAccountsInTarget: async () => true,
          businessAccountsAmong,
        });

        await new OrphanExpander(deps).expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
          { Name: 'Jane Doe', RecordTypeId: PERSON_TYPE },
        ]);
        // Asked as the run asks of its own rows, written with their record type.
        expect(businessAccountsAmong).toHaveBeenCalledWith([read], true);
      });

      it("copies a person account's contact as a contact of its own when the target wrote none with its account", async () => {
        // Its account is in the target as a business one: refused as a contact
        // the platform writes, it never went in, nor the row needing it.
        const deps = personDeps(
          vi
            .fn<ExpanderDeps['insertRecords']>()
            .mockResolvedValue([{ id: '003NEW', success: true, errors: [] }]),
        );
        const { input } = makeInput(deps, {
          node: makeNode('CaseContactRole'),
          fieldInfos: [CASE_FIELDS[0], CASE_FIELDS[2]],
          records: [{ Id: '03jOLD1', ContactId: PERSON_CONTACT }],
          personAccountsInTarget: async () => true,
          contactOnItsOwn: (sourceId) => sourceId === PERSON_CONTACT,
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls).toEqual([
          ['tgt', 'Contact', [{ LastName: 'Doe' }]],
        ]);
        expect(input.remapper.get(PERSON_CONTACT)).toBe('003NEW');
        expect(expander.buildErrorReport()).toBeNull();
      });

      it('asks no contact of a business account it copied', async () => {
        const deps = makeDeps();
        const linkPersonContacts = vi.fn(async () => undefined);
        const { input } = makeInput(deps, { linkPersonContacts });

        await new OrphanExpander(deps).expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBe('001NEW');
        expect(linkPersonContacts).not.toHaveBeenCalled();
      });
    });
  });

  describe('a parent the target refuses as a duplicate of a record it holds', () => {
    /** A text of one character the target holds unique, as a real target and its source held one. */
    const UNIQUE = 'W_C__c';
    /** The account of another person the target holds under the value the run's pseudonym meets. */
    const ANOTHERS = '001Fk00000AbCdE';
    const RULE = 'Enter the phone in international format';
    const PARENT_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
      { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
      {
        name: UNIQUE,
        queryable: true,
        createable: true,
        isReference: false,
        type: 'string',
        length: 1,
        unique: true,
      },
    ];

    /**
     * The duplicate refusal of a unique index, in the language of the user the
     * run writes as: the words a real target refused a copy with, in English,
     * then with its user in French.
     */
    const duplicateOf = (language: 'en' | 'fr', holder: string): string =>
      language === 'en'
        ? `duplicate value found: ${UNIQUE} duplicates value on record with id: ${holder}`
        : `valeur en double trouvée : ${UNIQUE} duplique une valeur dans l'enregistrement ID : ${holder}`;

    /**
     * A target that refuses an account as the org does: a field its describe
     * lets no user set, by the catalogue of real describes; a phone a
     * validation rule refuses when `rule` is set; and a value of the unique
     * field one of its records holds, case aside, `DUPLICATE_VALUE` naming
     * that record. What it answers goes through `toSaveOutcomes`, as the
     * run's writers read the platform's answer.
     */
    function uniqueTarget(
      held: ReadonlyMap<string, string>,
      language: 'en' | 'fr',
      rule = false,
    ): ExpanderDeps['insertRecords'] {
      return vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
        toSaveOutcomes(
          rows.map((row) => {
            const refused = writeAsTheOrg(
              object,
              'create',
              row,
              { mode: 'refuse' },
              { fake: 'uniqueTarget' },
            );
            if (refused) return { success: false, errors: [refused] };
            if (rule && row['Phone'] !== undefined) {
              return {
                success: false,
                errors: [
                  {
                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                    message: RULE,
                    fields: ['Phone'],
                  },
                ],
              };
            }
            const value = row[UNIQUE];
            const holder = typeof value === 'string' ? held.get(value.toLowerCase()) : undefined;
            if (holder !== undefined) {
              return {
                success: false,
                errors: [
                  {
                    statusCode: 'DUPLICATE_VALUE',
                    message: duplicateOf(language, holder),
                    fields: [],
                  },
                ],
              };
            }
            return { id: '001AP0000000NEWAAA', success: true, errors: [] };
          }),
          object,
        ),
      );
    }

    /** The source holding the parent, its unique value `o`, and `target`. */
    const parentDeps = (
      insertRecords: ExpanderDeps['insertRecords'],
      read: Record<string, unknown> = { Id: ORPHAN_ID, Name: 'Acme', [UNIQUE]: 'o' },
    ) => ({
      ...makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(PARENT_FIELDS),
        queryRecords: vi.fn<ExpanderDeps['queryRecords']>().mockResolvedValue([{ ...read }]),
        insertRecords,
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    });

    /** An anonymization that gives the parent a name and the unique field `value`. */
    const anonymizedTo =
      (value: string) =>
      (_object: string, payload: Record<string, unknown>): Record<string, unknown> => ({
        ...payload,
        Name: 'Redacted Name',
        [UNIQUE]: value,
      });

    it.each(['en', 'fr'] as const)(
      'fails, never linked to it, a parent whose anonymized unique value the target holds under another person’s record (%s)',
      async (language) => {
        // Run a second time with a key of its own, a clone drew for a parent
        // a pseudonym the first had given another person: the refusal named
        // that person's copy, and the child was linked to it.
        const deps = parentDeps(uniqueTarget(new Map([['q', ANOTHERS]]), language));
        const { input } = makeInput(deps, { anonymize: anonymizedTo('q') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
          { Name: 'Redacted Name', [UNIQUE]: 'q' },
        ]);
        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(input.remapper.isExisting(ORPHAN_ID)).toBe(false);
        expect(input.scopeCache?.has('Account')).toBe(false);
        expect(expander.buildErrorReport()).toEqual({
          objectApiName: '__expandOrphanParents__',
          stage: 'insert',
          failedCount: 1,
          attemptedCount: 1,
          parentsNotCopied: [{ objectApiName: 'Account', count: 1 }],
          samples: [
            {
              recordSummary: `Account/${ORPHAN_ID}`,
              messages: [
                `DUPLICATE_VALUE: ${duplicateOf(language, ANOTHERS)}`,
                notLinkedNote(UNIQUE),
              ],
            },
          ],
        });
      },
    );

    it('fails a parent whose pseudonym fell on the value read, on a field the run writes itself', async () => {
      // One of 36 draws falls on the value read on a field of one character:
      // taken for a value written as read, the parent was linked to the copy
      // of another person the run before had given that value.
      const deps = parentDeps(uniqueTarget(new Map([['o', ANOTHERS]]), 'en'));
      const { input } = makeInput(deps, {
        anonymize: anonymizedTo('o'),
        writtenByTheRun: (object) => new Set(object === 'Account' ? [UNIQUE, 'Name'] : []),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        `DUPLICATE_VALUE: ${duplicateOf('en', ANOTHERS)}`,
        notLinkedNote(UNIQUE),
      ]);
    });

    it.each([
      [
        'a run that anonymizes another field of it',
        {
          anonymize: (_o: string, p: Record<string, unknown>) => ({ ...p, Name: 'Redacted Name' }),
          writtenByTheRun: () => new Set(['Name']),
        },
      ],
      ['a run that anonymizes nothing', {}],
    ] satisfies Array<[string, Partial<OrphanExpansionInput>]>)(
      'links as before a parent refused on a unique value written as read, in %s',
      async (_case, options) => {
        // The record the target holds under the value read is the copy of the
        // same parent: the child goes under it, and nothing is written to it.
        const deps = parentDeps(uniqueTarget(new Map([['o', ANOTHERS]]), 'fr'));
        const { input } = makeInput(deps, options);
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
        expect(input.remapper.isExisting(ORPHAN_ID)).toBe(true);
        expect(expander.buildErrorReport()).toBeNull();
      },
    );

    it('fails a parent sent again without a field a rule refused, then refused on its anonymized unique value', async () => {
      const deps = parentDeps(uniqueTarget(new Map([['q', ANOTHERS]]), 'en', true), {
        Id: ORPHAN_ID,
        Name: 'Acme',
        Phone: '555-0100',
        [UNIQUE]: 'o',
      });
      const { input } = makeInput(deps, { anonymize: anonymizedTo('q') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls.map(([, , rows]) => rows)).toEqual([
        [{ Name: 'Redacted Name', Phone: '555-0100', [UNIQUE]: 'q' }],
        [{ Name: 'Redacted Name', [UNIQUE]: 'q' }],
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        `DUPLICATE_VALUE: ${duplicateOf('en', ANOTHERS)}`,
        notLinkedNote(UNIQUE),
        `Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
      ]);
    });
  });

  describe('a parent the target refuses without naming a field it was sent with', () => {
    const UNIQUE = 'W_C__c';
    /** The account of another person the target holds. */
    const ANOTHERS = '001Fk00000AbCdE';
    const PARENT_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
      {
        name: UNIQUE,
        queryable: true,
        createable: true,
        isReference: false,
        type: 'string',
        length: 1,
        unique: true,
        nillable: true,
      },
    ];

    /**
     * A blocking duplicate rule's refusal, as the REST API answers it: the
     * record it matched in its `duplicateResult`, no field named.
     */
    const ruleRefusal = {
      success: false,
      errors: [
        {
          statusCode: 'DUPLICATES_DETECTED',
          message: 'Use one of these records?',
          fields: [],
          duplicateResult: {
            allowSave: false,
            duplicateRule: 'Account_Name_Rule',
            duplicateRuleEntityType: 'Account',
            errorMessage: 'Use one of these records?',
            matchResults: [
              {
                entityType: 'Account',
                errors: [],
                matchEngine: 'ExactMatchEngine',
                matchRecords: [
                  {
                    additionalInformation: [],
                    fieldDiffs: [],
                    matchConfidence: 100,
                    record: { attributes: { type: 'Account' }, Id: ANOTHERS },
                  },
                ],
                rule: 'Account_Name_Match',
                size: 1,
                success: true,
              },
            ],
          },
        },
      ],
    };

    /** A unique index's refusal, naming `field` in its message. */
    const uniqueRefusal = (field: string) => ({
      success: false,
      errors: [
        {
          statusCode: 'DUPLICATE_VALUE',
          message: `duplicate value found: ${field} duplicates value on record with id: ${ANOTHERS}`,
          fields: [],
        },
      ],
    });

    /** The source holding the parent, and a target that answers `answer` to its insert, as the run's writers read it. */
    const answering = (answer: unknown) => ({
      ...makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(PARENT_FIELDS),
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', [UNIQUE]: 'o' }]),
        insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
          toSaveOutcomes(
            rows.map(() => answer),
            object,
          ),
        ),
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    });

    /** An anonymization of the parent's name and unique field. */
    const anonymized = (_object: string, payload: Record<string, unknown>) => ({
      ...payload,
      Name: 'Redacted Name',
      [UNIQUE]: 'q',
    });

    it.each([
      ['a blocking duplicate rule', ruleRefusal, 'DUPLICATES_DETECTED: Use one of these records?'],
      [
        'a unique index naming a field the parent was not sent with',
        uniqueRefusal('Dedup_Key__c'),
        `DUPLICATE_VALUE: duplicate value found: Dedup_Key__c duplicates value on record with id: ${ANOTHERS}`,
      ],
      [
        'a unique index naming <unknown>',
        uniqueRefusal('<unknown>'),
        `DUPLICATE_VALUE: duplicate value found: <unknown> duplicates value on record with id: ${ANOTHERS}`,
      ],
    ])(
      'fails, never linked, a parent the run anonymized, refused by %s',
      async (_case, answer, refusal) => {
        const deps = answering(answer);
        const { input } = makeInput(deps, {
          anonymize: anonymized,
          writtenByTheRun: () => new Set(['Name', UNIQUE]),
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
          refusal,
          unnamedRefusalNote('Account', ['Name', UNIQUE], {
            ...RULED,
            byRule: answer === ruleRefusal,
          }),
        ]);
      },
    );

    it.each([
      [
        'empties',
        (_object: string, payload: Record<string, unknown>) => ({ ...payload, [UNIQUE]: null }),
      ],
      [
        'no longer sends',
        (_object: string, payload: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(payload).filter(([field]) => field !== UNIQUE)),
      ],
    ])(
      'fails a parent whose one value the run %s, refused by a rule that matches blank fields',
      async (_case, anonymize) => {
        // Its name as read, the parent holds nothing else of the run's own:
        // the rule matched the account of another person of that name, who
        // holds no value in the field either.
        const deps = answering(ruleRefusal);
        const { input } = makeInput(deps, { anonymize });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
          'DUPLICATES_DETECTED: Use one of these records?',
          unnamedRefusalNote('Account', [UNIQUE], RULED),
        ]);
      },
    );

    it('fails it without the fields the run writes, by the values it changed', async () => {
      const deps = answering(ruleRefusal);
      const { input } = makeInput(deps, { anonymize: anonymized });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
        unnamedRefusalNote('Account', ['Name', UNIQUE], RULED),
      );
    });

    it('links as before a parent the run sent as read, whatever the refusal names', async () => {
      // Nothing of it the run's own, the record the rule matched is its copy.
      const deps = answering(ruleRefusal);
      const { input } = makeInput(deps);
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
      expect(input.remapper.isExisting(ORPHAN_ID)).toBe(true);
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('reads the refusal against the parent as last sent, not as first sent', async () => {
      // Sent again without the phone a rule refused, the parent is refused as
      // a duplicate on a field it was no longer sent with — one the target's
      // automation fills, say. What the run wrote in the phone names nothing
      // of this refusal, and the refusal names no field the parent went with.
      const rule = 'Enter the phone in international format';
      const answers = [
        {
          success: false,
          errors: [
            { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: rule, fields: ['Phone'] },
          ],
        },
        {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_VALUE',
              message: `duplicate value found: Phone duplicates value on record with id: ${ANOTHERS}`,
              fields: [],
            },
          ],
        },
      ];
      const deps = {
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue([
            ...PARENT_FIELDS,
            {
              name: 'Phone',
              queryable: true,
              createable: true,
              isReference: false,
              type: 'phone',
              nillable: true,
            },
          ]),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', Phone: '555-0100' }]),
          insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
            toSaveOutcomes(
              rows.map(() => answers.shift()),
              object,
            ),
          ),
        }),
        describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
      };
      const { input } = makeInput(deps, {
        anonymize: (_object, payload) => ({
          ...payload,
          Name: 'Redacted Name',
          Phone: '******0100',
        }),
        writtenByTheRun: () => new Set(['Name', 'Phone']),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls.map(([, , rows]) => rows)).toEqual([
        [{ Name: 'Redacted Name', Phone: '******0100' }],
        [{ Name: 'Redacted Name' }],
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        `DUPLICATE_VALUE: duplicate value found: Phone duplicates value on record with id: ${ANOTHERS}`,
        unnamedRefusalNote('Account', ['Name', 'Phone'], { ...RULED, byRule: false }),
        `Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: ${rule} [Phone]`,
      ]);
    });
  });

  describe('a parent whose contact point the run drew, refused as a duplicate', () => {
    /** The account of another person the target holds, a clone before having drawn the same. */
    const ANOTHERS = '001Fk00000AbCdE';
    /** A text the target holds unique whose name gives it to a phone, and an email field it holds unique. */
    const MOBILE = 'Mobile_Number__c';
    const BILLING = 'Billing_Email__c';
    const PARENT_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
      {
        name: MOBILE,
        queryable: true,
        createable: true,
        isReference: false,
        type: 'string',
        length: 20,
        unique: true,
      },
      {
        name: BILLING,
        queryable: true,
        createable: true,
        isReference: false,
        type: 'email',
        length: 40,
        unique: true,
      },
    ];

    /**
     * A target that refuses, as the org does, a value of a unique field one of
     * its records holds — `holderOf` says which —, `DUPLICATE_VALUE` naming
     * that record in the words a real target refused a copy with; and a field
     * the catalogue of real describes says no user sets.
     */
    function heldTarget(holderOf: (field: string, value: string) => string | undefined) {
      return vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
        toSaveOutcomes(
          rows.map((row) => {
            const refused = writeAsTheOrg(
              object,
              'create',
              row,
              { mode: 'refuse' },
              { fake: 'heldTarget' },
            );
            if (refused) return { success: false, errors: [refused] };
            for (const field of [MOBILE, BILLING]) {
              const value = row[field];
              const holder = typeof value === 'string' ? holderOf(field, value) : undefined;
              if (holder === undefined) continue;
              return {
                success: false,
                errors: [
                  {
                    statusCode: 'DUPLICATE_VALUE',
                    message: `duplicate value found: ${field} duplicates value on record with id: ${holder}`,
                    fields: [],
                  },
                ],
              };
            }
            return { id: '001AP0000000NEWAAA', success: true, errors: [] };
          }),
          object,
        ),
      );
    }

    const pointDeps = (
      insertRecords: ExpanderDeps['insertRecords'],
      read: Record<string, unknown>,
    ) => ({
      ...makeDeps({
        describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(PARENT_FIELDS),
        queryRecords: vi
          .fn<ExpanderDeps['queryRecords']>()
          .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', ...read }]),
        insertRecords,
      }),
      describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
    });

    it('fails, never linked, a parent whose fictional number the target holds, no anonymization asked', async () => {
      // Run without anonymization, the clone neutralizes contact points by
      // default: the number of a text key became a fictional one, which a
      // clone before had given another person's account.
      const deps = pointDeps(
        heldTarget((field, value) =>
          field === MOBILE && /^063998\d{4}$/.test(value) ? ANOTHERS : undefined,
        ),
        { [MOBILE]: '0611111111' },
      );
      const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', [MOBILE]: expect.stringMatching(/^063998\d{4}$/) },
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        expect.stringMatching(new RegExp(`^DUPLICATE_VALUE: duplicate value found: ${MOBILE}`)),
        notLinkedNote(MOBILE, 'contact-point'),
      ]);
    });

    it('links a parent by a fictional number its source held only to the record of its own name', async () => {
      // Read from a sandbox a run before filled, the number goes in as read,
      // and another run may have given the same to another account.
      const held = heldTarget((field) => (field === MOBILE ? ANOTHERS : undefined));
      const expandInto = async (name: string, more: Partial<OrphanExpansionInput> = {}) => {
        const deps = pointDeps(held, { [MOBILE]: '0639981234' });
        const source = deps.queryRecords;
        const queryRecords: ExpanderDeps['queryRecords'] = async (org, soql) =>
          soql.startsWith('SELECT Id, Name FROM Account WHERE Id IN')
            ? [{ Id: canonicalRecordId(ANOTHERS), Name: name }]
            : source(org, soql);
        const { input } = makeInput(deps, {
          contactPoints: new ContactPointNeutralizer('salt'),
          ...more,
        });
        const expander = new OrphanExpander({ ...deps, queryRecords });
        await expander.expandForNode(input);
        return {
          linked: input.remapper.get(ORPHAN_ID),
          messages: expander.buildErrorReport()?.samples[0].messages ?? [],
        };
      };

      const anothers = await expandInto('Another account');
      const itsOwn = await expandInto('Acme');

      expect(anothers.linked).toBeUndefined();
      expect(anothers.messages[1]).toContain(fictionalNumberNote([MOBILE], 'other'));
      expect(itsOwn).toEqual({ linked: canonicalRecordId(ANOTHERS), messages: [] });

      // A run that anonymizes names the number's field among those it writes,
      // and keeps such a number: refused for the name it replaces, or linked
      // to a copy that carries the name read.
      const anonymizing: Partial<OrphanExpansionInput> = {
        anonymize: (_object, parent) => ({ ...parent, Name: 'Brookford' }),
        writtenByTheRun: () => new Set(['Name', MOBILE]),
      };
      const second = await expandInto('Larkford', anonymizing);
      const plain = await expandInto('Acme', anonymizing);

      expect(second.linked).toBeUndefined();
      expect(second.messages[1]).toContain(fictionalNumberNote([MOBILE], 'replaced'));
      expect(second.messages[1]).toContain('give it another number in the source');
      expect(second.messages[1]).toContain('delete what that clone created first');
      expect(plain.linked).toBe(canonicalRecordId(ANOTHERS));
    });

    it('fails a parent whose short address the target holds, the field too short for its own under .invalid', async () => {
      const deps = pointDeps(
        heldTarget((field, value) =>
          field === BILLING && value.endsWith('@example.invalid') ? ANOTHERS : undefined,
        ),
        { [BILLING]: 'accounts-payable@acme-industries.com' },
      );
      const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
        notLinkedNote(BILLING, 'contact-point'),
      );
    });

    it('links as before a parent whose address the target holds under .invalid, the same address as read', async () => {
      // `.invalid` after the address leaves two addresses two: the record
      // holding it is the copy a clone before wrote of this one, which a
      // second clone finds its parent by.
      const deps = pointDeps(
        heldTarget((field, value) =>
          field === BILLING && value === 'billing@acme.com.invalid' ? ANOTHERS : undefined,
        ),
        { [BILLING]: 'billing@acme.com' },
      );
      const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', [BILLING]: 'billing@acme.com.invalid' },
      ]);
      expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
      expect(expander.buildErrorReport()).toBeNull();
    });

    it('links as before a parent by the short address of its key, drawn from the address alone in every run', async () => {
      // An upsert's key too long for `.invalid` after it gets an address of
      // its own, unsalted: the run before gave the same account the same one,
      // and the record holding it is that copy.
      const KEY = 'Billing_Key__c';
      const fields: FieldInfo[] = [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
        {
          name: KEY,
          queryable: true,
          createable: true,
          isReference: false,
          type: 'email',
          length: 80,
          externalId: true,
          unique: true,
        },
      ];
      const address = `${'a'.repeat(60)}@example-company.com`;
      const before = { [KEY]: address };
      new ContactPointNeutralizer('the key of the run before', { upsertKeys: true }).forObject(
        'Account',
        fields,
      )?.(before);
      const deps = {
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(fields),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', [KEY]: address }]),
        }),
        insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
          toSaveOutcomes(
            rows.map((row) =>
              row[KEY] === before[KEY]
                ? {
                    success: false,
                    errors: [
                      {
                        statusCode: 'DUPLICATE_VALUE',
                        message: `duplicate value found: ${KEY} duplicates value on record with id: ${ANOTHERS}`,
                        fields: [],
                      },
                    ],
                  }
                : { id: '001AP0000000NEWAAA', success: true, errors: [] },
            ),
            object,
          ),
        ),
        describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
      };
      const { input } = makeInput(deps, {
        contactPoints: new ContactPointNeutralizer('the key of this run', { upsertKeys: true }),
      });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([
        { Name: 'Acme', [KEY]: before[KEY] },
      ]);
      expect(before[KEY]).toMatch(/^user-[0-9a-f]{16}@example\.invalid$/);
      expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
      expect(expander.buildErrorReport()).toBeNull();
    });

    describe('refused by a blocking rule that matched its name, its phone one the run drew', () => {
      const fields: FieldInfo[] = [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
        {
          name: 'Phone',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'phone',
          nillable: true,
        },
      ];
      /** The rule's refusal, naming the account's copy the target holds. */
      const ruleRefusal = {
        success: false,
        errors: [
          {
            statusCode: 'DUPLICATES_DETECTED',
            message: 'Use one of these records?',
            fields: [],
            duplicateResult: {
              matchResults: [
                {
                  entityType: 'Account',
                  matchRecords: [{ record: { attributes: { type: 'Account' }, Id: ANOTHERS } }],
                },
              ],
            },
          },
        ],
      };
      /**
       * The same refusal, saying the matching rule and the fields it compared
       * (`fieldDiffs`): `Same` each, or `Different` those `differs` names.
       */
      const ruleRefusalOn = (compared: string[], differs: string[] = []) => ({
        ...ruleRefusal,
        errors: [
          {
            ...ruleRefusal.errors[0],
            duplicateResult: {
              matchResults: [
                {
                  entityType: 'Account',
                  rule: 'Account_By_Name',
                  matchRecords: [
                    {
                      fieldDiffs: compared.map((name) => ({
                        name,
                        difference: differs.includes(name) ? 'Different' : 'Same',
                      })),
                      record: { attributes: { type: 'Account' }, Id: ANOTHERS, Name: 'Acme' },
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
      /** The refusal a call of records gives, which says nothing the rule matched. */
      const RULED_IN_A_CALL = {
        success: false,
        errors: [
          { statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] },
        ],
      };
      /**
       * A source that answers the fields a read selects, and a target whose
       * rule refuses every account, saying why to one sent on its own.
       */
      const ruled = (refusal: unknown = ruleRefusal) => ({
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>().mockResolvedValue(fields),
          queryRecords: vi.fn<ExpanderDeps['queryRecords']>(async (_org, soql) => {
            const read: Record<string, unknown> = {
              Id: ORPHAN_ID,
              Name: 'Acme',
              Phone: '01 23 45 67 89',
            };
            const selected = /^SELECT (.*) FROM /.exec(soql)?.[1].split(', ') ?? [];
            return [Object.fromEntries(selected.map((name) => [name, read[name]]))];
          }),
          insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
            toSaveOutcomes(
              rows.map(() => RULED_IN_A_CALL),
              object,
            ),
          ),
        }),
        insertAlone: vi.fn(async (_org: string, object: string) => toSaveOutcome(refusal, object)),
        describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
      });

      it('sends it on its own, as it was sent, for the rule to say what it matched', async () => {
        const deps = ruled(ruleRefusalOn(['Name']));
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });

        await new OrphanExpander(deps).expandForNode(input);

        expect(deps.insertRecords).toHaveBeenCalledTimes(1);
        expect(deps.insertAlone).toHaveBeenCalledTimes(1);
        expect(deps.insertAlone.mock.calls[0]).toEqual([
          vi.mocked(deps.insertRecords).mock.calls[0][0],
          'Account',
          vi.mocked(deps.insertRecords).mock.calls[0][2][0],
        ]);
      });

      it('fails it on the first refusal, naming no record, when nothing can send it on its own', async () => {
        const deps = { ...ruled(ruleRefusalOn(['Name'])), insertAlone: undefined };
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[0]).toBe(
          'DUPLICATES_DETECTED: Use one of these records?',
        );
      });

      it('links it when the rule says it compared the name alone, which the run wrote as read', async () => {
        // Refused for a number the rule never compared, the parent was lost
        // and the child that needed it with it.
        const deps = ruled(ruleRefusalOn(['Name']));
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
        expect(expander.buildErrorReport()).toBeNull();
      });

      it('links it when the rule found the phone the run drew different from the record it names', async () => {
        const deps = ruled(ruleRefusalOn(['Name', 'Phone'], ['Phone']));
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
        expect(expander.buildErrorReport()).toBeNull();
      });

      it('fails it when the rule says it compared the phone the run drew, naming the way out', async () => {
        const deps = ruled(ruleRefusalOn(['Name', 'Phone']));
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
          matchedOnTheRunsOwnNote('Account', ['Phone'], new Set(['Phone']), RULED.mayBeLeftOut),
        );
      });

      it('names a renamed field to leave out by its source name, which --exclude reads', async () => {
        // Under the target's name, the command refused it: the source has no such field.
        const deps = {
          ...ruled(ruleRefusalOn(['Name', 'Phone'])),
          describeFields: vi
            .fn<ExpanderDeps['describeFields']>()
            .mockImplementation(async (org) =>
              org === 'src'
                ? fields.map((f) => (f.name === 'Phone' ? { ...f, name: 'Line__c' } : f))
                : fields,
            ),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, Name: 'Acme', Line__c: '01 23 45 67 89' }]),
        };
        const { input } = makeInput(deps, {
          contactPoints: new ContactPointNeutralizer('salt'),
          fieldMappings: { Account: { Line__c: 'Phone' } },
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[1]).toContain(
          '(--exclude Account.Line__c)',
        );
      });

      it('names the parent’s own field of the target’s name too, which goes in place of the mapped one left out', async () => {
        const run = async (excluded: string[]) => {
          const deps = {
            ...ruled(ruleRefusalOn(['Name', 'Phone'])),
            describeFields: vi
              .fn<ExpanderDeps['describeFields']>()
              .mockImplementation(async (org) =>
                org === 'src'
                  ? fields.flatMap((f) => (f.name === 'Phone' ? [f, { ...f, name: 'Line__c' }] : f))
                  : fields,
              ),
            queryRecords: vi
              .fn<ExpanderDeps['queryRecords']>()
              .mockResolvedValue([
                { Id: ORPHAN_ID, Name: 'Acme', Line__c: '01 23 45 67 89', Phone: '01 98 76 54 32' },
              ]),
          };
          const { input } = makeInput(deps, {
            contactPoints: new ContactPointNeutralizer('salt'),
            fieldMappings: { Account: { Line__c: 'Phone' } },
            fieldExclusions: { Account: excluded },
          });
          const expander = new OrphanExpander(deps);
          await expander.expandForNode(input);
          const [, , [sent]] = vi.mocked(deps.insertRecords).mock.calls[0];
          return { sent, said: expander.buildErrorReport()?.samples[0].messages[1] ?? '' };
        };

        expect((await run([])).said).toContain(
          '(--exclude Account.Line__c --exclude Account.Phone)',
        );
        expect((await run(['Line__c'])).sent).toHaveProperty('Phone');
        expect((await run(['Line__c', 'Phone'])).sent).not.toHaveProperty('Phone');
      });

      it('counts the lookup it goes without, which the source holds, only when no value it holds may be what the rule matched', async () => {
        const GROUP: FieldInfo = {
          name: 'ParentId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
          type: 'reference',
        };
        const run = async (...compared: string[]) => {
          const deps = {
            ...ruled(ruleRefusalOn(compared)),
            describeFields: vi
              .fn<ExpanderDeps['describeFields']>()
              .mockResolvedValue([...fields, GROUP]),
            queryRecords: vi
              .fn<ExpanderDeps['queryRecords']>()
              .mockResolvedValue([
                { Id: ORPHAN_ID, Name: 'Acme', Phone: '01 23', ParentId: '001000000000GRPAAA' },
              ]),
          };
          const { input } = makeInput(deps);
          const expander = new OrphanExpander(deps);
          await expander.expandForNode(input);
          expect(vi.mocked(deps.insertRecords).mock.calls[0][2][0]).not.toHaveProperty('ParentId');
          return {
            id: input.remapper.get(ORPHAN_ID),
            said: expander.buildErrorReport()?.samples[0].messages[1],
          };
        };

        // A rule that matches blank fields finds an account that has no parent either.
        const blank = await run('ParentId');
        expect(blank.id).toBeUndefined();
        expect(blank.said).toBe(
          matchedOnTheRunsOwnNote(
            'Account',
            ['ParentId'],
            new Set(),
            RULED.mayBeLeftOut,
            undefined,
            { payload: {}, read: {} },
          ),
        );
        expect((await run('Name', 'ParentId')).id).toBe(canonicalRecordId(ANOTHERS));
      });

      it('fails it as a refusal that names no field when the rule compared one the account has not', async () => {
        // Empty in the parent sent and read, the field passed for one written as read.
        const deps = ruled(ruleRefusalOn(['Rating__c']));
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
          unnamedRefusalNote('Account', ['Phone'], { ...RULED, drawn: new Set(['Phone']) }),
        );
      });

      it('fails it by default, the refusal naming the field to leave out to have it linked', async () => {
        const deps = ruled();
        const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
        expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
          unnamedRefusalNote('Account', ['Phone'], { ...RULED, drawn: new Set(['Phone']) }),
        );
      });

      it('links it to the record the rule names once the phone is left out, as the refusal says', async () => {
        const deps = ruled();
        const { input } = makeInput(deps, {
          contactPoints: new ContactPointNeutralizer('salt'),
          fieldExclusions: { Account: ['Phone'] },
        });
        const expander = new OrphanExpander(deps);

        await expander.expandForNode(input);

        expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Name: 'Acme' }]);
        expect(input.remapper.get(ORPHAN_ID)).toBe(canonicalRecordId(ANOTHERS));
        expect(expander.buildErrorReport()).toBeNull();
      });
    });
  });

  describe('a parent a stage removed a value of, refused by a rule that matches blank fields', () => {
    /** The account of another person of the same name, who holds no value in the field. */
    const ANOTHERS = '001Fk00000AbCdE';

    /**
     * A source holding the parent as `read`, with `fields` in both orgs — the
     * target's own when given —, and a target whose blocking rule matches an
     * account of the same name when `field` is blank on both sides, as a rule
     * that matches blank fields does; any other account is written.
     */
    function blankRule(
      fields: FieldInfo[],
      read: Record<string, unknown>,
      field: string,
      targetFields: FieldInfo[] = fields,
    ) {
      return {
        ...makeDeps({
          describeFields: vi.fn<ExpanderDeps['describeFields']>(async (org) =>
            org === 'tgt' ? targetFields : fields,
          ),
          queryRecords: vi
            .fn<ExpanderDeps['queryRecords']>()
            .mockResolvedValue([{ Id: ORPHAN_ID, ...read }]),
          insertRecords: vi.fn<ExpanderDeps['insertRecords']>(async (_org, object, rows) =>
            toSaveOutcomes(
              rows.map((row) =>
                row['Name'] === 'Acme' && (row[field] === undefined || row[field] === null)
                  ? {
                      success: false,
                      errors: [
                        {
                          statusCode: 'DUPLICATES_DETECTED',
                          message: 'Use one of these records?',
                          fields: [],
                          duplicateResult: {
                            matchResults: [
                              {
                                entityType: 'Account',
                                matchRecords: [
                                  { record: { attributes: { type: 'Account' }, Id: ANOTHERS } },
                                ],
                              },
                            ],
                          },
                        },
                      ],
                    }
                  : { id: '001AP0000000NEWAAA', success: true, errors: [] },
              ),
              object,
            ),
          ),
        }),
        describeObject: vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] })),
      };
    }

    const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
      name,
      queryable: true,
      createable: name !== 'Id',
      isReference: false,
      type: 'string',
      nillable: name !== 'Id' && name !== 'Name',
      ...more,
    });

    /** A neutralizer whose fictional numbers a run before this parent took, all 10 000 of them. */
    function exhausted(): ContactPointNeutralizer {
      const points = new ContactPointNeutralizer('salt');
      for (let n = 0; n < FICTIONAL_NUMBERS; n += 1) {
        points.phone(`+33 1 ${String(n).padStart(8, '0')}`, 40);
      }
      return points;
    }

    it('fails a parent whose phone it left out, its fictional numbers all taken', async () => {
      // A clone of a whole org draws past 10 000 numbers: the one after goes
      // without its phone, and the rule took the blank for the account of
      // another person of the same name.
      const fields = [field('Id'), field('Name'), field('Phone', { type: 'phone', length: 40 })];
      const deps = blankRule(fields, { Name: 'Acme', Phone: '01 23 45 67 89' }, 'Phone');
      const points = exhausted();
      const { input } = makeInput(deps, { contactPoints: points });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      // Refused, it is no record that went without its number.
      expect(points.report().numbersExhausted).toBeUndefined();
      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Name: 'Acme' }]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages).toEqual([
        'DUPLICATES_DETECTED: Use one of these records?',
        unnamedRefusalNote('Account', ['Phone'], { ...RULED, drawn: new Set(['Phone']) }),
      ]);
    });

    it('fails a parent whose address it left out, no form of it that reaches no one fitting the field', async () => {
      const LOGIN = 'Login_Email__c';
      const fields = [field('Id'), field('Name'), field(LOGIN, { length: 20 })];
      const deps = blankRule(fields, { Name: 'Acme', [LOGIN]: 'jane.doe@acme.com' }, LOGIN);
      const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Name: 'Acme' }]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
        unnamedRefusalNote('Account', [LOGIN], { ...RULED, drawn: new Set([LOGIN]) }),
      );
    });

    it('fails a parent whose picklist value it left out, the target’s restricted list not holding it', async () => {
      const type = (values: string[]): FieldInfo =>
        field('Type', { type: 'picklist', restrictedPicklist: true, picklistValues: values });
      const deps = blankRule(
        [field('Id'), field('Name'), type(['Prospect', 'Legacy'])],
        { Name: 'Acme', Type: 'Legacy' },
        'Type',
        [field('Id'), field('Name'), type(['Prospect'])],
      );
      const { input } = makeInput(deps);
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(vi.mocked(deps.insertRecords).mock.calls[0][2]).toEqual([{ Name: 'Acme' }]);
      expect(input.remapper.get(ORPHAN_ID)).toBeUndefined();
      expect(expander.buildErrorReport()?.samples[0].messages[1]).toBe(
        unnamedRefusalNote('Account', ['Type'], RULED),
      );
    });

    it('writes as before a parent the stages leave whole, which the rule does not match', async () => {
      // A number left to draw, and the value in the target's list: the
      // parent holds both, and is written.
      const fields = [field('Id'), field('Name'), field('Phone', { type: 'phone', length: 40 })];
      const deps = blankRule(fields, { Name: 'Acme', Phone: '01 23 45 67 89' }, 'Phone');
      const { input } = makeInput(deps, { contactPoints: new ContactPointNeutralizer('salt') });
      const expander = new OrphanExpander(deps);

      await expander.expandForNode(input);

      expect(input.remapper.get(ORPHAN_ID)).toBe('001AP0000000NEWAAA');
      expect(expander.buildErrorReport()).toBeNull();
    });
  });

  describe("in a run's journal", () => {
    /** The parent's id in the target, as the org gives one. */
    const PARENT = '001000000000NEWAAA';
    const HEAD = `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-10-20T10:00:00.000Z' } })}\n`;

    /** A run's journal, its part begun, and the remapper the run writes through it. */
    function journal() {
      const file = memoryRunFile(HEAD);
      const store = ForgeRunStore.open(file);
      store.beginPart(new Date());
      return { file, store, remapper: new IdRemapper(store) };
    }

    /** The tags of the journal's lines past its head and its part, in order. */
    const tags = (text: string): string[] =>
      text
        .split('\n')
        .filter((line) => line.startsWith('["'))
        .map((line) => String((JSON.parse(line) as unknown[])[0]));

    it('keeps the insert of a parent before it goes, and closes it once the parent is registered', async () => {
      const { file, store, remapper } = journal();
      const deps = makeDeps({
        insertRecords: vi.fn(async () => {
          // The call is on disk before it goes.
          expect(tags(file.text())).toEqual(['x']);
          return [{ id: PARENT, success: true, errors: [] }];
        }),
      });
      const { input } = makeInput(deps, { remapper, calls: insertCallsIn(store) });

      await new OrphanExpander(deps).expandForNode(input);
      store.flush();

      expect(tags(file.text())).toEqual(['x', 'c', 'a']);
      expect(callsInFlight(file)).toBe(0);
    });

    it('closes at once the call of a parent the target refused, which wrote nothing', async () => {
      const { file, store, remapper } = journal();
      const deps = makeDeps({
        insertRecords: vi.fn(async () => [
          { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] },
        ]),
      });
      const { input } = makeInput(deps, { remapper, calls: insertCallsIn(store) });

      await new OrphanExpander(deps).expandForNode(input);
      store.flush();

      expect(tags(file.text())).toEqual(['x', 'a']);
      expect(callsInFlight(file)).toBe(0);
    });

    it('finds in the target a parent whose answer was lost, and a run taken up does not copy it again', async () => {
      const { file, store, remapper } = journal();
      // The org wrote the parent; the connection broke before its answer came.
      const deps = makeDeps({
        insertRecords: vi.fn(async () => {
          throw new Error('socket hang up');
        }),
      });
      const { input } = makeInput(deps, { remapper, calls: insertCallsIn(store) });
      await new OrphanExpander(deps).expandForNode(input);
      store.flush();
      expect(callsInFlight(file)).toBe(1);

      const CreatedDate = new Date().toISOString();
      file.append(`${clockLine({ at: CreatedDate, ahead: 0 })}\n`);
      const reconciled = await reconcileInFlight(file, {
        queryPages: (soql) =>
          (async function* page() {
            expect(soql).toContain('FROM Account WHERE CreatedById = ');
            yield [{ Id: PARENT, CreatedDate, Name: 'Acme Insurance' }];
          })(),
        userId: async () => '005000000000001AAA',
        fieldsOf: async () => [{ name: 'Name', type: 'string' }],
      });
      expect(reconciled.found).toEqual([{ objectApiName: 'Account', rows: 1 }]);

      const resumed = ForgeRunStore.open(file);
      resumed.beginPart(new Date());
      const again = makeDeps();
      const taken = makeInput(again, {
        remapper: new IdRemapper(resumed),
        calls: insertCallsIn(resumed),
      });
      await new OrphanExpander(again).expandForNode(taken.input);

      expect(again.insertRecords).not.toHaveBeenCalled();
      expect(taken.input.remapper.get(ORPHAN_ID)).toBe(PARENT);
    });
  });
});
