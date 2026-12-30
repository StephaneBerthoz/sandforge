/**
 * An org in memory for the tests of an environment's steps, and a runner that
 * runs the scripts' own `main` in this process against it: what the seed
 * writes lands in the memory org, and its preview and its removal read and
 * delete there, so an apply, a plan and a destroy are held to what the script
 * itself prints, exits with and keeps — never to a stand-in of it.
 *
 * Given a source org (`EnvWorldOptions.source`), the world runs
 * `sandforge-clone`'s own `main` too, from that memory source org to the
 * memory target org: discovery and the reads of the clone go to the source,
 * its writes to the target, and its removal, its preview and its
 * verification read and delete there, as they do the seed's.
 *
 * The world runs `sandforge-frozen`'s own `main` too, its load, its dry run,
 * its verification, its removal and its preview reading and writing the
 * memory target through the panel's own handler, as the command line drives
 * it: a dataset frozen by the module's writer (`frozenDataset.ts`) goes in
 * record by record, its mapping and its counting contract kept in the sas
 * the environment names.
 *
 * It runs `sandforge-dataops`'s own `main` too, where a Frozen load runs: the
 * panel's DataOps handler counts, reads, takes its snapshot of and writes
 * over the memory org's records, its store a folder of the test's; the org
 * is typed through the extension's own `AuthProvider`, which the world
 * answers for as the memory org. Records a sandbox copied from production
 * holds, which a masking writes over, a test puts there with `copyIn`.
 *
 * A test file that uses it mocks, as the seed's own tests do, `../sfSession.js`
 * (`loadOrg`, `makeConn`), `../sandforge-clone.js` (`targetAutomationReader`)
 * and `../../src/modules/forge/ForgeRunRemoval.js` (`removalOrg`); the world
 * points each at itself. A file that runs the clone keeps the rest of
 * `../sfSession.js` (the clone counts its requests with `countRequests`) and
 * mocks `../../src/modules/forge/RunVerifier.js` (`verifiedOrg`) as well. A
 * file that runs a Frozen load mocks
 * `../../src/core/connection/ConnectionHelper.js` (`getJsforceConnection`),
 * which the handler reaches its target through.
 *
 * The seed's writes go through REST, a record at a time as its batches send
 * them, each added to the memory org dated by the org's clock to the second.
 * A relation drawing existing parents reads them from the memory org.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { EnvState, ForgeTargetAutomation, SeedTemplate } from '@sandforge/shared';
import { removalSubjectOf } from '../env/envApply.js';
import type { EnvFileResolved } from '../env/envFile.js';
import {
  dryRunLineOf,
  payloadOf,
  previewedRunsOf,
  previewLineOf,
  readDryRunOf,
  readPreviewOf,
} from '../env/envKinds.js';
import { liveResources, type EnvDryRun, type EnvRunPreview } from '../env/envPlan.js';
import type { EnvStore } from '../env/envState.js';
import { AuthProvider } from '../../src/core/connection/AuthProvider.js';
import { getJsforceConnection } from '../../src/core/connection/ConnectionHelper.js';
import { removalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import { verifiedOrg, type VerifiedOrg } from '../../src/modules/forge/RunVerifier.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  orgStamp,
  type MemoryChild,
  type MemoryOrgRequest,
  type MemoryRow,
} from '../../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../src/test/memoryRestoreOrg.js';
import { main as cloneMain, targetAutomationReader } from '../sandforge-clone.js';
import { main as dataopsMain } from '../sandforge-dataops.js';
import { main as frozenMain } from '../sandforge-frozen.js';
import { main as seedMain } from '../sandforge-seed.js';
import { GIVEN_BACK_VARIABLE, type CommandRun, type CommandRunner } from '../scriptRunner.js';
import { loadOrg, makeConn } from '../sfSession.js';
import { saidThrown } from '../saidLine.js';
import { noFieldClassified } from '../../src/test/noFieldClassified.js';

/** A field of a describe, as the scripts read one. */
interface WorldField {
  name: string;
  type: string;
  createable: boolean;
  nillable: boolean;
  /** Set for a field the org fills when a record comes without it, as it does a checkbox. */
  defaultedOnCreate?: true;
  length?: number;
  referenceTo?: string[];
  relationshipName?: string;
  picklistValues?: Array<{ value: string; label: string; active: boolean }>;
}

/** What an org says of every record of every object, and nobody writes: when it was created, and by whom. */
const SET_BY_THE_ORG: readonly WorldField[] = [
  { name: 'CreatedDate', type: 'datetime', createable: false, nillable: false },
  {
    name: 'CreatedById',
    type: 'reference',
    createable: false,
    nillable: false,
    length: 18,
    referenceTo: ['User'],
    relationshipName: 'CreatedBy',
  },
];

/** The objects the world's orgs describe, and the fields each takes. */
const OBJECTS: Readonly<Record<string, readonly WorldField[]>> = {
  Account: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ],
  Contact: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'LastName', type: 'string', createable: true, nillable: false, length: 80 },
    {
      name: 'AccountId',
      type: 'reference',
      createable: true,
      nillable: true,
      length: 18,
      referenceTo: ['Account'],
      relationshipName: 'Account',
    },
    // What a masking writes over: a contact's points of contact.
    { name: 'Email', type: 'email', createable: true, nillable: true, length: 80 },
    { name: 'Phone', type: 'phone', createable: true, nillable: true, length: 40 },
  ],
  Asset: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
    { name: 'RecordTypeId', type: 'reference', createable: true, nillable: true, length: 18 },
  ],
};

/** The record types an object has, as its describe lists them: Asset's two. */
const RECORD_TYPES: Readonly<Record<string, readonly unknown[]>> = {
  Asset: [
    { recordTypeId: '012000000000010AAA', developerName: 'Hardware', available: true },
    { recordTypeId: '012000000000011AAA', developerName: 'Software', available: true },
  ],
};

/** Nothing the org runs as records go in or out. */
const QUIET: ForgeTargetAutomation = {
  objectsRead: [],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
};

/** The key prefix of each object's ids. */
const PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Asset: '02i',
  Case: '500',
  Opportunity: '006',
  OpportunityLineItem: '00k',
  Pricebook2: '01s',
  PricebookEntry: '01u',
  Product2: '01t',
  Follow_Up__c: 'a0F',
  AccountContactRelation: '07k',
  DuplicateRecordSet: '0GK',
  DuplicateRecordItem: '0GL',
};

/** The type a rule's field is described with; a text for what a rule draws as one. */
const RULE_TYPES: Readonly<Record<string, string>> = {
  picklist_random: 'picklist',
  random: 'double',
  reference: 'reference',
};

/**
 * The objects of a Seed template, as an org that takes it whole describes
 * them: beside the world's own fields, each field a rule or a relation of the
 * template fills, a picklist holding the values the template draws; and the
 * price books, which a template points at and never writes.
 */
function objectsOf(template: SeedTemplate): Record<string, WorldField[]> {
  const lookup = (name: string, object: string): WorldField => ({
    name,
    type: 'reference',
    createable: true,
    nillable: true,
    length: 18,
    referenceTo: [object],
    relationshipName: name.replace(/Id$/, ''),
  });
  const described: Record<string, WorldField[]> = {
    Pricebook2: [
      { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
      { name: 'Name', type: 'string', createable: true, nillable: false, length: 255 },
      { name: 'IsStandard', type: 'boolean', createable: false, nillable: false },
    ],
  };
  for (const { objectApiName, fieldRules } of template.objects) {
    const fields = new Map(
      (
        OBJECTS[objectApiName] ?? [
          { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
        ]
      ).map((field) => [field.name, field]),
    );
    for (const { fieldApiName: name, ruleType, config } of fieldRules) {
      if (fields.has(name)) continue;
      fields.set(
        name,
        ruleType === 'reference'
          ? lookup(name, config.referenceObject ?? '')
          : {
              name,
              type:
                typeof config.staticValue === 'boolean'
                  ? 'boolean'
                  : name === 'CloseDate'
                    ? 'date'
                    : (RULE_TYPES[ruleType] ?? 'string'),
              createable: true,
              nillable: true,
              length: 255,
              ...(config.picklistValues !== undefined
                ? {
                    picklistValues: config.picklistValues.map((value) => ({
                      value,
                      label: value,
                      active: true,
                    })),
                  }
                : {}),
            },
      );
    }
    for (const relation of template.relations ?? []) {
      if (relation.childObject !== objectApiName || fields.has(relation.lookupField)) continue;
      fields.set(relation.lookupField, lookup(relation.lookupField, relation.parentObject));
    }
    described[objectApiName] = [...fields.values()];
  }
  return described;
}

/** How the contacts of an account hang from it, as the org's describe of Account lists them. */
const CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
};

/** What the org's flow opens on each contact: an object of the org's own, with a lookup to the contact. */
const FOLLOW_UP = 'Follow_Up__c';

const FOLLOW_UP_FIELDS: readonly WorldField[] = [
  { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
  { name: 'Name', type: 'string', createable: true, nillable: true, length: 80 },
  {
    name: 'Contact__c',
    type: 'reference',
    createable: true,
    nillable: true,
    length: 18,
    referenceTo: ['Contact'],
    relationshipName: 'Contact__r',
  },
];

/** The same objects, with the lookup's: the contact's deletion empties it, and leaves the record. */
const CHILDREN_WITH_FOLLOW_UPS: Readonly<Record<string, readonly MemoryChild[]>> = {
  ...CHILDREN,
  Contact: [{ childSObject: FOLLOW_UP, field: 'Contact__c' }],
};

/** The relation of a contact to an account, in an org with Contacts to Multiple Accounts. */
const RELATION = 'AccountContactRelation';

/** The field of such an org's contacts a Frozen configuration may deactivate them by. */
const ACTIVE_FIELD: WorldField = {
  name: 'IsActive__c',
  type: 'boolean',
  createable: true,
  nillable: false,
  defaultedOnCreate: true,
};

/** What says of an account, and of the contact made with it, that they are a person's. */
const PERSON_FIELD: WorldField = {
  name: 'IsPersonAccount',
  type: 'boolean',
  createable: false,
  nillable: false,
};

const RELATION_FIELDS: readonly WorldField[] = [
  { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
  ...['Account', 'Contact'].map((object) => ({
    name: `${object}Id`,
    type: 'reference',
    createable: true,
    nillable: false,
    length: 18,
    referenceTo: [object],
    relationshipName: object,
  })),
  { name: 'IsDirect', type: 'boolean', createable: false, nillable: false },
];

/** The same objects, each relation deleted along with its account and with its contact. */
const CHILDREN_WITH_RELATIONS: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [
    ...(CHILDREN['Account'] ?? []),
    { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
  ],
  Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
};

/** An opportunity, in an org whose accounts count theirs. */
const OPPORTUNITY = 'Opportunity';

const OPPORTUNITY_FIELDS: readonly WorldField[] = [
  { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
  { name: 'Name', type: 'string', createable: true, nillable: false, length: 120 },
  { name: 'StageName', type: 'string', createable: true, nillable: false, length: 255 },
  { name: 'CloseDate', type: 'date', createable: true, nillable: false },
  {
    name: 'AccountId',
    type: 'reference',
    createable: true,
    nillable: true,
    length: 18,
    referenceTo: ['Account'],
    relationshipName: 'Account',
  },
];

/** Each opportunity deleted along with its account. */
const CHILDREN_WITH_OPPORTUNITIES: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [{ childSObject: OPPORTUNITY, field: 'AccountId', cascadeDelete: true }],
};

/** What an org's duplicate rule writes of contacts it finds alike: a set, and an item for each. */
const ALIKE_SET = 'DuplicateRecordSet';
const ALIKE_ITEM = 'DuplicateRecordItem';

const ALIKE_FIELDS: Readonly<Record<string, readonly WorldField[]>> = {
  [ALIKE_SET]: [{ name: 'Id', type: 'id', createable: false, nillable: false, length: 18 }],
  [ALIKE_ITEM]: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    ...[
      ['DuplicateRecordSetId', ALIKE_SET, 'DuplicateRecordSet'],
      ['RecordId', 'Contact', 'Record'],
    ].map(([name, object, relationshipName]) => ({
      name,
      type: 'reference',
      createable: true,
      nillable: false,
      length: 18,
      referenceTo: [object],
      relationshipName,
    })),
  ],
};

/** Each item deleted along with its set, and with the contact it names. */
const ALIKE_CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  [ALIKE_SET]: [{ childSObject: ALIKE_ITEM, field: 'DuplicateRecordSetId', cascadeDelete: true }],
  Contact: [{ childSObject: ALIKE_ITEM, field: 'RecordId', cascadeDelete: true }],
};

/** The org's Automated Process user, who writes them, a moment after the save. */
const AUTOMATED_USER = '005000000000009AAA';
const REPORTED_AFTER_MS = 2_000;

/** Two objects' child relationships as one, each object's of both. */
function bothChildren(
  one: Readonly<Record<string, readonly MemoryChild[]>>,
  other: Readonly<Record<string, readonly MemoryChild[]>>,
): Record<string, readonly MemoryChild[]> {
  return Object.fromEntries(
    [...new Set([...Object.keys(one), ...Object.keys(other)])].map((name) => [
      name,
      [...(one[name] ?? []), ...(other[name] ?? [])],
    ]),
  );
}

/**
 * The org to fill, whose describes say records may be deleted, but those of
 * an object a test puts in `undeletable`: a sweep reads no object they do not
 * say so of, and says so instead of taking what the org's automation made.
 */
class DeletingOrg extends MemoryRestoreOrg {
  /** Set for an org whose accounts count their opportunities: see {@link EnvWorldOptions.countsOpportunities}. */
  countsOpportunities = false;

  protected override removed(objectApiName: string, row: MemoryRow): void {
    super.removed(objectApiName, row);
    if (objectApiName === OPPORTUNITY) this.countAgain(row);
  }

  /** Count the opportunities of an account again, one of them written or deleted: the count dates the account. */
  countAgain(opportunity: Readonly<Record<string, unknown>>): void {
    const account = String(opportunity['AccountId']);
    if (this.countsOpportunities && this.liveRow('Account', account)) {
      this.edit('Account', account, {});
    }
  }

  override async describe(objectApiName: string): Promise<unknown> {
    return { deletable: true, ...((await super.describe(objectApiName)) as object) };
  }
}

/** The source org: its connection alone tells the fields of an object. */
class SourceOrg extends MemoryRemovalOrg {
  override async describe(objectApiName: string): Promise<unknown> {
    return { ...((await super.describe(objectApiName)) as object), fields: [] };
  }
}

/**
 * The org with its methods on the object itself, as `removalOrg` answers one:
 * a sweep run through a handler spreads it to add its counts (`sweepOrgOf`),
 * which leaves the methods of a class behind.
 */
function withOwnMethods<Org extends MemoryRemovalOrg>(org: Org): Org {
  const own = Object.create(org) as Org;
  for (
    let from: object = Object.getPrototypeOf(org) as object;
    from !== Object.prototype;
    from = Object.getPrototypeOf(from) as object
  ) {
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(from))) {
      if (typeof value !== 'function' || name === 'constructor' || Object.hasOwn(own, name)) {
        continue;
      }
      Object.defineProperty(own, name, {
        value: (value as (...given: unknown[]) => unknown).bind(org),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return own;
}

/** The source org a forge resource clones from. */
export interface EnvWorldSource {
  /** The sf CLI alias it is reached by. */
  alias: string;
  /** Its Organization Id. */
  organizationId?: string;
}

/** What the world's org is. */
export interface EnvWorldOptions {
  /** Its Organization Id. */
  organizationId?: string;
  /** What its Organization record says: a sandbox (scratch orgs say so too), or an edition. */
  sandbox?: boolean;
  edition?: string;
  /** Whether the sf CLI shows it as a scratch org. */
  scratch?: boolean;
  /** What its `/limits` say. */
  limits?: Record<string, unknown>;
  /** Called after each script ran: a test moves its fake clock on from it. */
  tick?: () => void;
  /** A source org the clone reads from: every other alias reaches the target. */
  source?: EnvWorldSource;
  /**
   * Set for an org with a flow that opens a follow-up on each contact a
   * script writes, as the user it writes as: what the org's automation made
   * for a run, which a removal leaves and a sweep takes.
   */
  opensFollowUps?: true;
  /**
   * Set for an org with Contacts to Multiple Accounts: it writes a direct
   * relation to its account with each contact, one made by hand too
   * ({@link EnvWorld.makeContact}). Its contacts have a checkbox, ticked
   * unless told, that says they are active. It has person accounts too.
   */
  relatesContacts?: true;
  /**
   * Set for an org whose duplicate rule on contacts alerts, as Salesforce's
   * own does: it reports a contact saved with the last name of another into a
   * set, by its Automated Process user, two seconds after the save.
   */
  reportsAlikeContacts?: true;
  /**
   * Set for an org whose accounts count their opportunities in a roll-up
   * summary: one written, or deleted, dates its account as the user who wrote
   * or deleted it, as an org was seen to in a removal.
   */
  countsOpportunities?: true;
  /** A Seed template the org takes whole: its objects described, and the standard price book held. */
  template?: SeedTemplate;
}

/** One script the runner ran, its line and how it ended. */
export interface EnvWorldCall {
  script: string;
  args: string[];
  code: number;
}

/** A Developer Edition's limits, as its `/limits` say them: 15 single emails a day. */
export const DEVELOPER_LIMITS: Readonly<Record<string, unknown>> = {
  DataStorageMB: { Max: 5, Remaining: 5 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  SingleEmail: { Max: 15, Remaining: 15 },
};

/** The Organization Id of the world's source org, unless it names another. */
const SOURCE_ORG_ID = '00D000000000008SRC';

/** `process.exit`, as a script calls it, stopped where it was called. */
class Exited extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

/** A page of a query, every record in it. */
const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });

/** The world: an org in memory, a connection to it, and the runner of the scripts against it. */
export class EnvWorld {
  readonly org: DeletingOrg;
  readonly organizationId: string;
  /** The org a forge resource clones from, when the world has one. */
  readonly source: MemoryRemovalOrg | undefined;
  readonly sourceOrganizationId: string;
  /** Every script the runner ran, in order. */
  readonly calls: EnvWorldCall[] = [];
  /** Called before each record a script writes is taken: a test stops a run from it. */
  onCreate?: (objectApiName: string, written: number) => void;
  /** Called before each record a script writes over is taken: a masking, a give-back. */
  onUpdate?: (objectApiName: string) => void;
  /** Why the org refuses a record a script sends, as a validation rule would; taken when undefined. */
  refuseCreate?: (objectApiName: string, record: Record<string, unknown>) => string | undefined;
  /** What the org runs as records go in or out, as the scripts read it. */
  automation: ForgeTargetAutomation = QUIET;
  private made = 0;
  private readonly options: EnvWorldOptions;
  private readonly objects: Readonly<Record<string, readonly WorldField[]>>;
  private readonly children: Readonly<Record<string, readonly MemoryChild[]>>;

  constructor(options: EnvWorldOptions = {}) {
    this.options = options;
    this.objects = {
      ...OBJECTS,
      ...(options.opensFollowUps ? { [FOLLOW_UP]: FOLLOW_UP_FIELDS } : {}),
      ...(options.relatesContacts
        ? {
            Account: [...(OBJECTS['Account'] ?? []), PERSON_FIELD],
            Contact: [...(OBJECTS['Contact'] ?? []), ACTIVE_FIELD, PERSON_FIELD],
            [RELATION]: RELATION_FIELDS,
          }
        : {}),
      ...(options.reportsAlikeContacts ? ALIKE_FIELDS : {}),
      ...(options.countsOpportunities ? { [OPPORTUNITY]: OPPORTUNITY_FIELDS } : {}),
      ...(options.template !== undefined ? objectsOf(options.template) : {}),
    };
    const children = options.opensFollowUps
      ? CHILDREN_WITH_FOLLOW_UPS
      : options.relatesContacts
        ? CHILDREN_WITH_RELATIONS
        : CHILDREN;
    this.children = [
      ...(options.reportsAlikeContacts ? [ALIKE_CHILDREN] : []),
      ...(options.countsOpportunities ? [CHILDREN_WITH_OPPORTUNITIES] : []),
    ].reduce(bothChildren, children);
    this.organizationId = options.organizationId ?? '00D000000000009AAA';
    this.sourceOrganizationId = options.source?.organizationId ?? SOURCE_ORG_ID;
    // Its updates made, as a rewind's give-back sends them (`envCheckpointWorld.ts`).
    this.org = new DeletingOrg(this.children);
    this.org.countsOpportunities = options.countsOpportunities === true;
    // Its fields described to a removal, its sweep and a verification as they
    // are to a write: a sweep reads who created a record, and when, by them.
    for (const name of Object.keys(this.objects)) {
      this.org.changeSchema(name, this.describeOf(name).fields as unknown[]);
    }
    this.source = options.source !== undefined ? new SourceOrg(CHILDREN) : undefined;
    if (options.template !== undefined) {
      this.copyIn('Pricebook2', [{ Name: 'Standard Price Book', IsStandard: true }]);
    }
    const conn = this.connection();
    const sourceConn = this.source !== undefined ? this.sourceConnection() : undefined;
    vi.mocked(makeConn).mockImplementation(
      (session) =>
        (sourceConn !== undefined && session.alias === options.source?.alias
          ? sourceConn
          : conn) as unknown as Connection,
    );
    vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
      alias,
      username: 'test-user@example.com',
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'token',
      ...(options.scratch === true && alias !== options.source?.alias
        ? { scratch: true as const }
        : {}),
    }));
    vi.mocked(removalOrg).mockReturnValue(withOwnMethods(this.org));
    vi.mocked(targetAutomationReader).mockReturnValue({
      read: async (): Promise<ForgeTargetAutomation> => this.automation,
    } as unknown as ReturnType<typeof targetAutomationReader>);
    // A file that runs a Frozen load reaches the target through the handler's
    // own helper, which it points at the memory org.
    if (vi.isMockFunction(getJsforceConnection)) {
      vi.mocked(getJsforceConnection).mockImplementation(async () => conn as unknown as Connection);
    }
    // A file that runs a masking types the org as the extension types one
    // it connects, through its Organization record: the memory org's.
    if (vi.isMockFunction(getJsforceConnection)) {
      vi.spyOn(AuthProvider.prototype, 'validateConnection').mockImplementation(async () => ({
        userId: MEMORY_ORG_USER,
        username: 'test-user@example.com',
        displayName: 'Test User',
        orgId: this.organizationId,
        orgName: 'Memory org',
        orgType: options.edition ?? 'Developer Edition',
        isSandbox: options.sandbox ?? true,
      }));
    }
    // A file that runs the clone reads its verification from the memory orgs,
    // the target's objects described with their fields: a seed's verification
    // reads the lookups it declared.
    if (vi.isMockFunction(verifiedOrg)) {
      vi.mocked(verifiedOrg).mockImplementation(
        (connection) =>
          (connection === (sourceConn as unknown)
            ? this.source
            : this.org) as unknown as VerifiedOrg,
      );
    }
  }

  /** The records of an object the org holds, as the scripts wrote them. */
  records(objectApiName: string): Array<Record<string, unknown>> {
    return this.org.all(objectApiName);
  }

  /**
   * Put records in the org to fill, a day before now, each its own Id, as a
   * sandbox copied from production holds them: what a mask resource masks.
   *
   * @returns Their ids, in the order given.
   */
  copyIn(
    objectApiName: string,
    rows: ReadonlyArray<Omit<MemoryRow, 'Id'>>,
    by = MEMORY_ORG_USER,
  ): string[] {
    const at = orgStamp(Date.now() - 86_400_000);
    return rows.map((row) => {
      const id = `${PREFIX[objectApiName] ?? '0xx'}${String(this.made++).padStart(12, '0')}CPY`;
      this.org.add(objectApiName, { ...row, Id: id, CreatedById: by, LastModifiedById: by }, at);
      return id;
    });
  }

  /**
   * A contact someone makes by hand under an account, now, as `by`: with its
   * relation to that account, in an org that writes one.
   *
   * @returns Its id.
   */
  makeContact(row: Omit<MemoryRow, 'Id'>, by = MEMORY_ORG_USER): string {
    const id = `${PREFIX['Contact']}${String(this.made++).padStart(12, '0')}AAA`;
    this.takeContact({ ...row, Id: id }, by);
    return id;
  }

  /** Put records in the source org, a day before now, each its own Id. */
  seedSource(objectApiName: string, rows: ReadonlyArray<Omit<MemoryRow, 'Id'> & { Id?: string }>) {
    if (this.source === undefined) throw new Error('The world has no source org');
    const at = orgStamp(Date.now() - 86_400_000);
    for (const row of rows) {
      const id =
        row.Id ?? `${PREFIX[objectApiName] ?? '0xx'}${String(this.made++).padStart(12, '0')}SRC`;
      this.source.add(objectApiName, { ...row, Id: id }, at);
    }
  }

  /** The runner of the scripts, in this process; a script the world does not run is refused. */
  readonly runner: CommandRunner = async (script, args, _signal, told) => {
    let run: CommandRun;
    // The variable the script finds, as the runner of its own process sets it.
    if (told?.givenBack !== undefined) process.env[GIVEN_BACK_VARIABLE] = told.givenBack;
    else delete process.env[GIVEN_BACK_VARIABLE];
    if (script === 'sandforge-seed') {
      // A verification pauses between its readings, which in memory agree at once.
      const seed = () => seedMain(['node', 'sandforge-seed.ts', ...args]);
      run = await runInProcess(() => (args.includes('--verify') ? withoutPauses(seed) : seed()));
    } else if (script === 'sandforge-clone' && this.source !== undefined) {
      run = await runInProcess(() =>
        withoutPauses(() => cloneMain(['node', 'sandforge-clone.ts', ...args])),
      );
    } else if (script === 'sandforge-frozen' && vi.isMockFunction(getJsforceConnection)) {
      run = await runInProcess(() =>
        withoutPauses(() => frozenMain(['node', 'sandforge-frozen.ts', ...args])),
      );
    } else if (script === 'sandforge-dataops' && vi.isMockFunction(getJsforceConnection)) {
      run = await runInProcess(() => dataopsMain(['node', 'sandforge-dataops.ts', ...args]));
    } else {
      throw new Error(
        `The world runs sandforge-seed${this.source !== undefined ? ', sandforge-clone' : ''}` +
          `${vi.isMockFunction(getJsforceConnection) ? ', sandforge-frozen, sandforge-dataops' : ''} ` +
          `alone, not ${script}`,
      );
    }
    delete process.env[GIVEN_BACK_VARIABLE];
    this.calls.push({ script, args: [...args], code: run.code });
    this.options.tick?.();
    return run;
  };

  private describeOf(objectApiName: string): Record<string, unknown> {
    const fields = this.objects[objectApiName];
    if (fields === undefined) throw new Error(`The world's org has no ${objectApiName}`);
    return {
      name: objectApiName,
      // Labelled, as an org describes every object and field: what a
      // verification's reading of a describe holds it to.
      label: objectApiName,
      keyPrefix: PREFIX[objectApiName] ?? null,
      createable: true,
      // What a masking asks before it writes over a record.
      updateable: true,
      recordTypeInfos: RECORD_TYPES[objectApiName] ?? [],
      childRelationships: (this.children[objectApiName] ?? []).map((child) => ({
        childSObject: child.childSObject,
        field: child.field,
        relationshipName: `${child.childSObject}s`,
        cascadeDelete: child.cascadeDelete ?? false,
      })),
      fields: [
        ...fields.filter(({ name }) => !SET_BY_THE_ORG.some((set) => set.name === name)),
        ...SET_BY_THE_ORG,
      ].map((field) => ({
        label: field.name,
        referenceTo: [],
        relationshipName: null,
        defaultedOnCreate: false,
        picklistValues: [],
        updateable: field.createable,
        // As an org describes its Id: no field-level security is set on it,
        // which is what a restore by Id reads before it writes.
        permissionable: field.type !== 'id',
        ...field,
      })),
    };
  }

  /** What the org's duplicate rule does as a contact is saved: see {@link EnvWorldOptions.reportsAlikeContacts}. */
  private reportAlike(contactId: string): void {
    const contacts = this.org.all('Contact');
    const name = contacts.find((contact) => contact['Id'] === contactId)?.['LastName'];
    const alike = contacts.filter((contact) => contact['LastName'] === name);
    if (alike.length < 2) return;
    const at = orgStamp(Date.now() + REPORTED_AFTER_MS);
    const users = { CreatedById: AUTOMATED_USER, LastModifiedById: AUTOMATED_USER };
    const written = (object: string): string =>
      `${PREFIX[object]}${String(this.made++).padStart(12, '0')}AAA`;
    const items = this.org.all(ALIKE_ITEM);
    const reported = new Map(items.map((item) => [item['RecordId'], item['DuplicateRecordSetId']]));
    let set = alike.map((contact) => reported.get(contact['Id'])).find((id) => id !== undefined);
    if (set === undefined) {
      set = written(ALIKE_SET);
      this.org.add(ALIKE_SET, { Id: String(set), ...users }, at);
    }
    for (const { Id: record } of alike) {
      if (reported.has(record)) continue;
      const row = { Id: written(ALIKE_ITEM), DuplicateRecordSetId: set, RecordId: record };
      this.org.add(ALIKE_ITEM, { ...row, ...users }, at);
    }
  }

  /** A contact as an org with Contacts to Multiple Accounts takes it: its relation written with it. */
  private takeContact(row: MemoryRow, by: string): void {
    const at = orgStamp(Date.now());
    const users = { CreatedById: by, LastModifiedById: by };
    const related = this.options.relatesContacts === true;
    this.org.add(
      'Contact',
      { ...(related ? { [ACTIVE_FIELD.name]: true } : {}), ...row, ...users },
      at,
    );
    if (this.options.reportsAlikeContacts) this.reportAlike(row.Id);
    if (!related || typeof row['AccountId'] !== 'string') return;
    this.org.add(
      RELATION,
      {
        Id: `${PREFIX[RELATION]}${String(this.made++).padStart(12, '0')}AAA`,
        AccountId: row['AccountId'],
        ContactId: row.Id,
        IsDirect: true,
        ...users,
      },
      at,
    );
  }

  /** A person account and its contact are one record: a change of the contact dates the account too. */
  private dateItsAccount(contactId: string): void {
    const contact = this.records('Contact').find(({ Id }) => Id === contactId);
    if (contact?.['IsPersonAccount'] !== true) return;
    this.org.edit('Account', String(contact['AccountId']), {});
  }

  /** What the org's flow does as a contact is written: a follow-up on it, by the user who wrote it. */
  private openFollowUp(contactId: string): void {
    this.org.add(
      FOLLOW_UP,
      {
        Id: `${PREFIX[FOLLOW_UP]}${String(this.made++).padStart(12, '0')}AAA`,
        Name: 'Welcome call',
        Contact__c: contactId,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      },
      orgStamp(Date.now()),
    );
  }

  private connection(): Record<string, unknown> {
    const sandbox = this.options.sandbox ?? true;
    return {
      version: '62.0',
      sobject: (objectApiName: string) => ({
        describe: async () => this.describeOf(objectApiName),
        create: async (records: Array<Record<string, unknown>>) =>
          records.map((record) => {
            this.onCreate?.(objectApiName, this.made);
            const refused = this.refuseCreate?.(objectApiName, record);
            if (refused !== undefined) {
              return {
                success: false,
                errors: [
                  { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: refused, fields: [] },
                ],
              };
            }
            const id = `${PREFIX[objectApiName] ?? '0xx'}${String(this.made++).padStart(12, '0')}AAA`;
            if (
              (this.options.relatesContacts || this.options.reportsAlikeContacts) &&
              objectApiName === 'Contact'
            ) {
              this.takeContact({ ...record, Id: id }, MEMORY_ORG_USER);
              return { success: true, id, errors: [] };
            }
            this.org.add(
              objectApiName,
              {
                ...record,
                Id: id,
                CreatedById: MEMORY_ORG_USER,
                LastModifiedById: MEMORY_ORG_USER,
              },
              orgStamp(Date.now()),
            );
            if (this.options.opensFollowUps && objectApiName === 'Contact') this.openFollowUp(id);
            if (objectApiName === OPPORTUNITY) this.org.countAgain(record);
            return { success: true, id, errors: [] };
          }),
        // What a Frozen reload's purge deletes, and what it sets again.
        destroy: async (ids: string | string[]) =>
          this.org.destroy(objectApiName, Array.isArray(ids) ? ids : [ids]),
        update: async (records: Array<Record<string, unknown>>) =>
          records.map((record) => {
            this.onUpdate?.(objectApiName);
            const { Id: id, ...values } = record;
            this.org.edit(objectApiName, String(id), values);
            if (objectApiName === 'Contact') this.dateItsAccount(String(id));
            return { success: true, id: String(id), errors: [] };
          }),
        // What a restore of a masking's snapshot sends: its values written
        // back by Id over the records the org holds. On another key, a Sync's
        // upsert, answered as the org answers one call of it.
        upsert: async (records: Array<Record<string, unknown>>, field: string) =>
          field !== 'Id'
            ? this.upsertOn(objectApiName, records, field)
            : records.map((record) => {
                this.onUpdate?.(objectApiName);
                const { [field]: id, ...values } = record;
                this.org.edit(objectApiName, String(id), values);
                return { success: true, id: String(id), errors: [], created: false };
              }),
      }),
      describe: async (objectApiName: string) => this.describeOf(objectApiName),
      describe$: async (objectApiName: string) => this.describeOf(objectApiName),
      describeGlobal: async () => ({
        sobjects: Object.keys(this.objects).map((name) => ({
          name,
          keyPrefix: PREFIX[name] ?? null,
          createable: true,
        })),
      }),
      query: async (soql: string) => {
        if (/FROM Organization/.test(soql)) {
          return page([
            {
              Id: this.organizationId,
              IsSandbox: sandbox,
              ...(this.options.edition !== undefined
                ? { OrganizationType: this.options.edition }
                : {}),
            },
          ]);
        }
        // What a script reads of the records the org holds: a relation's
        // existing parents, the dates of what a clone wrote, the counts a
        // Frozen verification reads.
        const read = /^SELECT (?:[\w, ]+|COUNT\(\)) FROM (\w+)\b/.exec(soql)?.[1] ?? '';
        if (this.objects[read] !== undefined) return this.org.query(soql);
        return page([]);
      },
      queryMore: async (url: string) => this.org.queryMore(url),
      tooling: {
        query: async (soql: string) => noFieldClassified(soql),
        queryMore: async () => page([]),
      },
      identity: async () => ({ user_id: MEMORY_ORG_USER }),
      // What a Frozen load asks of the user it writes as, and of the org's clock.
      soap: {
        getUserInfo: async () => ({ userId: MEMORY_ORG_USER }),
        getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
      },
      request: async (request: { url?: string; body?: string } | string) => {
        const url = typeof request === 'string' ? request : (request.url ?? '');
        if (url.endsWith('/limits')) return this.options.limits ?? DEVELOPER_LIMITS;
        if (url.endsWith('/tooling/composite') && typeof request !== 'string') {
          return compositeOfNothing(request.body);
        }
        // The reads a sweep groups: what the run's user created in the window.
        if (url.endsWith('/composite')) return this.org.request(request as MemoryOrgRequest);
        throw new Error(`The world's org answers no request to ${url}`);
      },
    };
  }

  /**
   * One upsert call on `field`, as the org answers it: a key two records of
   * the call carry refuses both (`DUPLICATE_VALUE: Duplicate external id
   * specified`, as two leads of one e-mail address were refused in a scratch
   * org); a key one record of the org holds updates that record; one none
   * holds creates a record, which a later call finds.
   */
  private upsertOn(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    field: string,
  ): unknown[] {
    const keyOf = (value: unknown): string | undefined =>
      typeof value === 'string' && value !== '' ? value.toLowerCase() : undefined;
    const inCall = new Map<string, number>();
    for (const record of records) {
      const key = keyOf(record[field]);
      if (key !== undefined) inCall.set(key, (inCall.get(key) ?? 0) + 1);
    }
    return records.map((record) => {
      const key = keyOf(record[field]);
      if (key !== undefined && (inCall.get(key) ?? 0) > 1) {
        return {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_VALUE',
              message: `Duplicate external id specified: ${String(record[field])}`,
              fields: [field],
            },
          ],
        };
      }
      const held = this.org.all(objectApiName).filter((row) => keyOf(row[field]) === key);
      if (key !== undefined && held.length > 1) {
        return {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_EXTERNAL_ID',
              message: `${field}: more than one record found for external id field`,
              fields: [field],
            },
          ],
        };
      }
      if (key !== undefined && held.length === 1) {
        this.onUpdate?.(objectApiName);
        const id = String(held[0]['Id']);
        this.org.edit(objectApiName, id, record);
        return { success: true, id, errors: [], created: false };
      }
      this.onCreate?.(objectApiName, this.made);
      const id = `${PREFIX[objectApiName] ?? '0xx'}${String(this.made++).padStart(12, '0')}AAA`;
      this.org.add(
        objectApiName,
        { ...record, Id: id, CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER },
        orgStamp(Date.now()),
      );
      return { success: true, id, errors: [], created: true };
    });
  }

  /** The source org's connection: what discovery and the clone's reads see. */
  private sourceConnection(): Record<string, unknown> {
    const source = this.source;
    if (source === undefined) throw new Error('The world has no source org');
    return {
      version: '62.0',
      sobject: (objectApiName: string) => ({
        describe: async () => this.describeOf(objectApiName),
      }),
      describe: async (objectApiName: string) => this.describeOf(objectApiName),
      describe$: async (objectApiName: string) => this.describeOf(objectApiName),
      describeGlobal: async () => ({
        sobjects: Object.keys(this.objects).map((name) => ({
          name,
          keyPrefix: PREFIX[name] ?? null,
          createable: true,
        })),
      }),
      query: async (soql: string) =>
        /FROM Organization/.test(soql)
          ? page([{ Id: this.sourceOrganizationId, IsSandbox: true }])
          : /FROM (RecordType|User|Group)\b/.test(soql)
            ? page([])
            : source.query(soql),
      queryMore: async (url: string) => source.queryMore(url),
      tooling: {
        query: async (soql: string) => noFieldClassified(soql),
        queryMore: async () => page([]),
      },
      request: async (request: { url?: string; body?: string } | string) => {
        const url = typeof request === 'string' ? request : (request.url ?? '');
        if (url.endsWith('/limits')) return DEVELOPER_LIMITS;
        if (url.endsWith('/tooling/composite') && typeof request !== 'string') {
          return compositeOfNothing(request.body);
        }
        throw new Error(`The world's source org answers no request to ${url}`);
      },
    };
  }
}

/** A Tooling composite, each of its subrequests answered with no row. */
function compositeOfNothing(body: string | undefined): unknown {
  const parsed = JSON.parse(body ?? '{}') as {
    compositeRequest?: Array<{ referenceId: string }>;
  };
  return {
    compositeResponse: (parsed.compositeRequest ?? []).map((sub) => ({
      referenceId: sub.referenceId,
      httpStatusCode: 200,
      body: page([]),
    })),
  };
}

/** From this long, a timer bounds a read rather than waits: `TimeoutManager`'s. */
const BOUND_MS = 30_000;

/**
 * Run `work` with every pause of it answered at once: a verification reads
 * the target after two seconds, and again until two readings agree, which in
 * memory agree at once. A bound around a read stays a timer: answered at once,
 * it fires before the read it bounds, and an org that answers reads as one
 * that timed out.
 */
async function withoutPauses<T>(work: () => Promise<T>): Promise<T> {
  const timer = globalThis.setTimeout;
  const pause = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    handler: () => void,
    ms = 0,
  ) => {
    if (ms >= BOUND_MS) return timer(handler, ms);
    handler();
    return 0;
  }) as unknown as typeof setTimeout);
  try {
    return await work();
  } finally {
    pause.mockRestore();
  }
}

/** Where an environment's plan reads its runs and writes its dry runs' templates. */
export interface EnvPlanPlace {
  store: EnvStore;
  journalDir: string;
  /** A folder of the test's own, for the dry runs' templates. */
  dir: string;
  alias: string;
}

/** Each named resource dry-run through its script, as the command line does. */
export async function dryRunsIn(
  world: EnvWorld,
  place: EnvPlanPlace,
  resolved: EnvFileResolved,
  names: readonly string[],
): Promise<Record<string, EnvDryRun>> {
  const out: Record<string, EnvDryRun> = {};
  for (const resource of resolved.resources) {
    if (!names.includes(resource.name)) continue;
    if (resource.kind === 'forge') {
      const read = resource.source.read;
      if (read === undefined || 'refusal' in read) continue;
    }
    const templateFile = join(place.dir, `${resource.name}.dry.json`);
    writeFileSync(
      templateFile,
      JSON.stringify(
        payloadOf(resource, { standIns: true, sasDir: join(place.dir, `${resource.name}.sas`) }),
      ),
    );
    const line = dryRunLineOf(resource, {
      target: place.alias,
      templateFile,
      runId: `env-${resolved.checked.file.name}-${resource.name}-dry`,
      store: join(place.dir, `${resource.name}.dataops`),
    });
    const ran = await world.runner(line.script, line.args, new AbortController().signal);
    try {
      out[resource.name] = { answer: readDryRunOf(resource.kind, ran.stdout) };
    } catch {
      out[resource.name] = {
        failed: `exit ${ran.code}: ${ran.stderr.trim().split('\n').at(-1) ?? ''}`,
      };
    }
  }
  return out;
}

/**
 * Each run of each resource the state holds, previewed through its script, as
 * the command line previews them: but those a removal took back whole.
 */
export async function previewsIn(
  world: EnvWorld,
  place: EnvPlanPlace,
  state: EnvState | undefined,
  switches: { includeChanged?: boolean; acceptAutomation?: boolean } = {},
): Promise<Record<string, EnvRunPreview[]>> {
  const out: Record<string, EnvRunPreview[]> = {};
  for (const [name, resource] of liveResources(state)) {
    const runs: EnvRunPreview[] = [];
    for (const run of previewedRunsOf(resource.kind, resource.runs)) {
      const subject = removalSubjectOf(
        run,
        { organizationId: state?.org.organizationId ?? '', env: state?.env ?? '' },
        place,
      );
      if (subject === undefined) {
        runs.push({ n: run.n, nothing: true });
        continue;
      }
      const line = previewLineOf(resource.kind, {
        target: place.alias,
        subject,
        includeChanged: switches.includeChanged === true,
        acceptAutomation: switches.acceptAutomation === true,
      });
      const ran = await world.runner(line.script, line.args, new AbortController().signal);
      runs.push({ n: run.n, preview: readPreviewOf(resource.kind, ran.stdout) });
    }
    out[name] = runs;
  }
  return out;
}

/* eslint-disable no-console -- the clone says its lines through the console: run in this process, they are its stdout and stderr */
/**
 * Run a script's `main` in this process, as a process of its own would run:
 * what it writes to stdout and stderr kept, `process.exit` taken for its exit
 * code, and the exit code it set given back to whoever ran it.
 *
 * @param main - Given `aside`, which runs what the script waits on its caller
 *   for as its caller runs it: that one's lines and exit code its own.
 */
export async function runInProcess(
  main: (aside: <T>(work: () => Promise<T>) => Promise<T>) => Promise<void>,
): Promise<CommandRun> {
  const out: string[] = [];
  const err: string[] = [];
  const now = () => ({
    stdout: process.stdout.write,
    stderr: process.stderr.write,
    exit: process.exit,
    exitCode: process.exitCode,
    log: console.log,
    error: console.error,
  });
  const put = (streams: ReturnType<typeof now>): void => {
    process.stdout.write = streams.stdout;
    process.stderr.write = streams.stderr;
    process.exit = streams.exit;
    process.exitCode = streams.exitCode;
    console.log = streams.log;
    console.error = streams.error;
  };
  let saved = now();
  put({
    stdout: ((chunk: string | Uint8Array) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write,
    stderr: ((chunk: string | Uint8Array) => {
      err.push(String(chunk));
      return true;
    }) as typeof process.stderr.write,
    exit: ((exited?: number) => {
      throw new Exited(exited ?? 0);
    }) as typeof process.exit,
    exitCode: undefined,
    // The clone prints its lines through the console, as a script of its own
    // writes them to its stdout and stderr.
    log: (...line: unknown[]) => {
      out.push(`${line.map(String).join(' ')}\n`);
    },
    error: (...line: unknown[]) => {
      err.push(`${line.map(String).join(' ')}\n`);
    },
  });
  const aside = async <T>(work: () => Promise<T>): Promise<T> => {
    const mine = now();
    put(saved);
    try {
      return await work();
    } finally {
      saved = now();
      put(mine);
    }
  };
  let code: number;
  try {
    await main(aside);
    code = Number(process.exitCode ?? 0);
  } catch (error: unknown) {
    if (error instanceof Exited) {
      code = error.code;
    } else {
      // What the script's own last line does with an error it did not catch.
      err.push(`${saidThrown(error)}\n`);
      code = 1;
    }
  } finally {
    put(saved);
  }
  return { code, stdout: out.join(''), stderr: err.join('') };
}
/* eslint-enable no-console */
