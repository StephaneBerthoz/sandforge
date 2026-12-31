/**
 * SchemaScanner — Scans source and target org schemas for the Autopilot module.
 * Lists the objects a run may copy, without describing or counting any;
 * discovers the selected objects and the parents their records reference, as
 * far as the bounds go, verifies target org compatibility, and counts the
 * records a run copies: every record of a selected object, to the first
 * `maxRecordsPerObject` by Id of a larger one ({@link FORGE_QUERY_MAX_RECORDS}
 * unless said), and of every other
 * object only those the selection references.
 */

import type {
  ApiName,
  AutopilotCurrencyPlan,
  AutopilotLeftOutReason,
  AutopilotLookupLeftEmpty,
  AutopilotObjectListing,
  AutopilotPlanScope,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_OBJECT,
  STANDARD_PRICEBOOK_SOQL,
  isRequiredLookup,
  isSettableField,
} from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { excludedByDescribe, isNeverCopied } from '../forge/excludedObjects.js';
import {
  DEFAULT_MAX_NODES,
  FULL_DEPTH,
  REQUIRED_PARENT_CEILING_FACTOR,
} from '../forge/GraphDiscoveryService.js';
import { FORGE_QUERY_MAX_RECORDS, queryAllPages } from '../forge/queryAllPages.js';
import { CURRENCY_FIELD, readRunCurrencies } from '../../core/common/recordCurrencies.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { ACCOUNT, CONTACT, fieldsThatTellRowsNotSent } from '../../core/common/platformRecords.js';
import { logger } from '../../logger.js';

/** Abstraction over Salesforce describe API for testability. */
export interface AutopilotConnection {
  /** Describe a single object by API name. */
  describe(objectName: string): Promise<ObjectDescribeResult>;
  /** Describe all objects available in the org. */
  describeGlobal(): Promise<GlobalDescribeResult>;
  /** Execute a SOQL query: its first page. */
  query(soql: string): Promise<QueryResult>;
  /**
   * The next page of a query, by the locator its last page gave. A jsforce
   * connection has it; without it, a read stops at its first page.
   */
  queryMore?(nextRecordsUrl: string): Promise<QueryResult>;
  /**
   * The org's Tooling API, when the connection has one — a jsforce
   * connection does. The objects it serves are metadata, deployed rather
   * than copied as data.
   */
  tooling?: ToolingDescribe;
}

/** What the scan asks of the Tooling API: which objects it serves. */
export interface ToolingDescribe {
  describeGlobal(): Promise<{ sobjects: ReadonlyArray<{ name: string }> }>;
}

/** Subset of Salesforce global describe result. */
export interface GlobalDescribeResult {
  sobjects: GlobalSObjectDescribe[];
}

/** Metadata for a single SObject from global describe. */
export interface GlobalSObjectDescribe {
  name: string;
  label: string;
  custom: boolean;
  /** The three characters every id of the object begins with. */
  keyPrefix?: string | null;
  queryable: boolean;
  createable: boolean;
  deletable: boolean;
  updateable: boolean;
}

/** Full describe result for a single object. */
export interface ObjectDescribeResult {
  name: string;
  label: string;
  custom: boolean;
  keyPrefix: string | null;
  fields: FieldDescribeResult[];
  recordTypeInfos: RecordTypeInfo[];
}

/** Describe metadata for a single field. */
export interface FieldDescribeResult {
  name: string;
  label: string;
  type: string;
  nillable: boolean;
  createable: boolean;
  updateable: boolean;
  unique: boolean;
  externalId: boolean;
  referenceTo: string[];
  relationshipName: string | null;
  /** The compound the field is a part of, which tells the part of an address. */
  compoundFieldName?: string | null;
  length?: number;
  precision?: number;
  scale?: number;
  digits?: number;
  defaultValue: unknown;
  picklistValues?: Array<{ value: string; active: boolean; label: string }>;
}

/** Record type information. */
export interface RecordTypeInfo {
  recordTypeId: string;
  name: string;
  active: boolean;
  defaultRecordTypeMapping: boolean;
}

/** SOQL query result. */
export interface QueryResult {
  totalSize: number;
  done: boolean;
  records: Record<string, unknown>[];
  /** The locator of the next page, while there is one. */
  nextRecordsUrl?: string;
}

/** Result of scanning both source and target orgs. */
export interface SchemaScanResult {
  /** Describe results for all selected objects + auto-discovered dependencies. */
  objectDescribes: Map<ApiName, ObjectDescribeResult>;
  /** Objects that were auto-discovered as dependencies. */
  autoDiscoveredObjects: ApiName[];
  /** Objects that exist in source but not in target. */
  missingInTarget: ApiName[];
  /**
   * Records per object a run copies: a selected object's table, and of every
   * other object the records the selection references.
   */
  recordCounts: Map<ApiName, number>;
  /** Total objects scanned. */
  totalObjectsScanned: number;
  /**
   * Of the objects that were not selected, the ids of the records the
   * selection references: a run reads those, by id, and no other record of
   * the object. On a plan fitted to the target's storage, the selected
   * objects too, by the ids the fit kept.
   */
  parentIds: Map<ApiName, string[]>;
  /** What the plan copies and what it leaves out: see `AutopilotPlanScope`. */
  scope: AutopilotPlanScope;
  /**
   * Of the accounts and the contacts the plan copies, how many are person
   * accounts or their contacts, in an org that has them: a person account
   * takes 4 KB of the target's storage, its contact none of its own (see
   * `countedStorageBytes`). An object it could not count is absent, and is
   * sized as any record.
   */
  personAccounts: Map<ApiName, number>;
  /**
   * The requests the scan sent the source: its describes, its counts, the
   * reads of the selected objects' lookups and of the parents by id. They are
   * spent before any gate, which judges the run's own reads; absent from a
   * result no scan made.
   */
  sourceRequests?: number;
  /**
   * Of the records read by id, the lookups that name a record of a selected
   * object cut to its first records by Id ({@link AutopilotPlanScope.cutShort}),
   * a record those first records may not hold: what
   * {@link SchemaScanner.lookupsPastTheCut} counts them against. Absent when
   * none does.
   */
  namingCutShort?: FitParentNaming[];
  /**
   * On a plan fitted to the target's storage, the relations of emails it
   * keeps, as the fit read them: those its run leaves out are told from them
   * (`planEmailRelations.ts`). Absent of any other plan.
   */
  emailRelationsKept?: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

/**
 * Lookups of the records a run copies that name a record past the first
 * records by Id it copies of a selected object cut short: the run writes each
 * such record with that lookup empty, and says it `PARENT_OUTSIDE_RUN`.
 */
export interface LookupPastTheCut {
  /** The object holding the lookup. */
  objectApiName: ApiName;
  field: string;
  /** The selected object cut short whose record it names. */
  target: ApiName;
  /** Records the run copies whose lookup names a record of `target` past those it copies. */
  records: number;
}

/** What {@link SchemaScanner.lookupsPastTheCut} found, and what it could not read. */
export interface LookupsPastTheCut {
  lookups: LookupPastTheCut[];
  /**
   * The same of the lookups a record cannot be written without: the target
   * refuses each such record.
   */
  required: LookupPastTheCut[];
  /**
   * The objects whose read failed, or stopped short of the records the run
   * copies: of the lookups that depend on it, nothing is told — which is not
   * that none is left empty. `untold` says which: the object's own lookups
   * (`ownLookups`), those at its records (`lookupsAtIt`), or both, when one
   * read was for both.
   */
  unread: Array<{
    objectApiName: ApiName;
    why: string;
    untold: 'ownLookups' | 'lookupsAtIt' | 'both';
  }>;
  /** The requests the reads sent the source. */
  requests: number;
}

/**
 * The source connection a scan reads through, each request it sends counted:
 * what the scan takes of the source's day.
 */
function requestsCounted(conn: AutopilotConnection): {
  conn: AutopilotConnection;
  requests: () => number;
} {
  let requests = 0;
  const counted =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      requests++;
      return call(...args);
    };
  const { queryMore, tooling } = conn;
  return {
    conn: {
      describe: counted((name: string) => conn.describe(name)),
      describeGlobal: counted(() => conn.describeGlobal()),
      query: counted((soql: string) => conn.query(soql)),
      ...(queryMore ? { queryMore: counted((url: string) => queryMore.call(conn, url)) } : {}),
      ...(tooling ? { tooling: { describeGlobal: counted(() => tooling.describeGlobal()) } } : {}),
    },
    requests: () => requests,
  };
}

/** How far a scan walks from the selected objects, and what it says as it goes. */
export interface ScanOptions {
  /**
   * Lookups followed from a selected object, at most: {@link DEFAULT_SCAN_DEPTH}
   * unless said. A lookup a record cannot be written without is followed
   * past it.
   */
  maxDepth?: number;
  /**
   * Objects a plan holds, the selected ones included: {@link DEFAULT_SCAN_OBJECTS}
   * unless said. Each parent a record cannot be written without raises it by
   * one, to twice it.
   */
  maxObjects?: number;
  /**
   * Records of a selected object a run copies at most, the first by Id:
   * {@link FORGE_QUERY_MAX_RECORDS} unless said — `sandforge.forge.maxRecordsPerObject`
   * in the panel, `--max-records-per-object` on the command line. Fixed at
   * 50 000, a table of millions was copied to its first 50 000 with no way to
   * take more.
   */
  maxRecordsPerObject?: number;
  /** Told what the scan is doing, for whoever waits on it. */
  onProgress?: (line: string) => void;
}

/** How many levels of lookups a scan follows unless told: Forge's full depth. */
export const DEFAULT_SCAN_DEPTH = FULL_DEPTH;

/** How many objects a plan holds unless told: Forge's object cap. */
export const DEFAULT_SCAN_OBJECTS = DEFAULT_MAX_NODES;

/**
 * Ids one read by id carries: well inside a query URI, and the most a
 * `FIELDS(ALL)` read of the run may ask for.
 */
export const IDS_PER_READ = 200;

/**
 * The fields a price is read with in the scan: its id and lookups, and the
 * currency and selling model the standard price it needs is found by, when
 * the org has them.
 */
function priceFieldsOf(fields: string, describe: ObjectDescribeResult | undefined): string {
  const has = new Set(describe?.fields.map((field) => field.name) ?? []);
  const asked = new Set(fields.split(', '));
  for (const field of [CURRENCY_FIELD, PRICEBOOK_ENTRY_SELLING_MODEL_FIELD]) {
    if (has.has(field)) asked.add(field);
  }
  return [...asked].join(', ');
}

/**
 * Rounds of parents read by id past the depth, for the lookups a record
 * cannot be written without: a chain of them settles in two or three. Frozen
 * Dataset fetches its required parents by the same bound.
 */
const MAX_REQUIRED_ROUNDS = 10;

/**
 * The standard objects a walk follows when standard objects are not asked
 * for, as it follows a custom one: the account. Left out with the others, a
 * plan of opportunities left every `Opportunity.AccountId` empty, and the
 * opportunities went in without the accounts they belong to. The other
 * standard objects — a user's, a campaign, a price book — still wait for
 * the run to be asked to take them.
 */
const FOLLOWED_BY_DEFAULT: ReadonlySet<ApiName> = new Set([ACCOUNT]);

/** The flag of an account, and of a contact, that tells a person account's. */
export const PERSON_ACCOUNT_FLAG = 'IsPersonAccount';

/** The flag of the price book every other price of a product stands on. */
export const STANDARD_PRICEBOOK_FLAG = 'IsStandard';

/** A lookup of a planned object to another, as the walk of the records follows it. */
export interface PlannedLookup {
  field: string;
  targets: ApiName[];
  required: boolean;
  /** The describe lets it point at several objects: its value tells which by its key prefix. */
  polymorphic: boolean;
}

/**
 * What a fit reads of a record of a selected object: its id, its lookups at
 * the objects of the plan, and the flags that say what it weighs and whether
 * it may be cut.
 */
export type FitRow = Record<string, unknown> & { readonly Id: string };

/** A record read by id naming a record of a selected object, as a walk from kept rows met it. */
export interface FitParentNaming {
  /** The object read by id. */
  objectApiName: ApiName;
  field: string;
  required: boolean;
  /** The selected object the lookup names a record of, and the record. */
  target: ApiName;
  id: string;
}

/** What a walk from the records a fit kept reached: see {@link SchemaScanner.walkFrom}. */
export interface FitWalk {
  /** The objects read by id it reached, in the order it reached them. */
  added: ApiName[];
  /** Of each, the ids of the records the kept rows reference. */
  parentIds: Map<ApiName, string[]>;
  /** Of the accounts and contacts read by id, how many are person accounts or their contacts. */
  personAccounts: Map<ApiName, number>;
  /** Lookups left empty, and why, as a scan says them. */
  leftEmpty: AutopilotLookupLeftEmpty[];
  /** The lookups of the records read by id that name a record of a selected object. */
  namingSelected: FitParentNaming[];
}

/**
 * Scans source and target org schemas for the Autopilot module.
 * Discovers the selected objects and the parents their records reference,
 * within the bounds; checks target org compatibility; counts the records a
 * run copies.
 */
export class SchemaScanner {
  private readonly maxConcurrent: number;

  /**
   * @param maxConcurrent - Maximum number of parallel describe calls.
   */
  constructor(maxConcurrent: number = 10) {
    this.maxConcurrent = maxConcurrent;
  }

  /**
   * The objects a run may copy, for the user to choose from: the source's
   * queryable, creatable objects — custom ones only unless standard objects
   * are asked for — less those no copy writes, as the target's global
   * describe and its Tooling API say (`isNeverCopied`), each with its label
   * and whether it is custom.
   *
   * Two global describes and the Tooling API's, and nothing per object. The
   * panel's first scan used to be `scan` with nothing selected, which
   * described every object it listed and counted each table: on a client
   * sandbox of some six hundred and seventy custom objects, hundreds of calls
   * before the user had picked anything. What is picked is counted on its
   * own (`countObjects`), and scanned (`scan`).
   *
   * An object the target's global describe does not list is listed all the
   * same, marked `missingInTarget`: the picker shows it and does not let it
   * be picked. Offered as any other, a custom object never deployed to the
   * target was picked, scanned and planned, and every one of its records
   * refused at the write. So is one whose records the target's user may not
   * create, marked `notCreateableInTarget`.
   *
   * Reading needs no Create: an object is listed when the user of either org
   * may create its records. Listed only when the source's user could, a
   * read-only source user had an empty picker; and an object the target's
   * user could not create was dropped with the platform's own, with no word.
   */
  async listObjects(
    sourceConn: AutopilotConnection,
    targetConn: AutopilotConnection,
    includeStandardObjects: boolean,
  ): Promise<AutopilotObjectListing[]> {
    const [sourceGlobal, targetGlobal] = await Promise.all([
      sourceConn.describeGlobal(),
      targetConn.describeGlobal(),
    ]);
    const createableInSource = new Set(
      sourceGlobal.sobjects.filter((s) => s.createable).map((s) => s.name),
    );
    // An object no user of either org may create is one no copy writes, as
    // the platform's own records are; one the source's user may create is
    // the target user's to be refused, said on the object.
    const described = excludedByDescribe(
      targetGlobal.sobjects.filter((t) => !createableInSource.has(t.name)),
      await this.toolingObjects(targetConn),
    );
    const inTarget = new Map(targetGlobal.sobjects.map((t) => [t.name, t.createable !== false]));
    return sourceGlobal.sobjects
      .filter((s) => s.queryable && (s.createable || inTarget.get(s.name) === true))
      .filter((s) => includeStandardObjects || s.custom)
      .filter((s) => !isNeverCopied(s.name, described))
      .map((s) => ({
        apiName: s.name,
        label: s.label,
        custom: s.custom,
        ...(!inTarget.has(s.name)
          ? { missingInTarget: true as const }
          : inTarget.get(s.name) === false
            ? { notCreateableInTarget: true as const }
            : {}),
      }));
  }

  /**
   * How many records each of `objectNames` holds in the org: one `COUNT()`
   * each, `maxConcurrent` at a time. An object the
   * org will not count is left out of the answer.
   */
  async countObjects(
    conn: AutopilotConnection,
    objectNames: ApiName[],
  ): Promise<Map<ApiName, number>> {
    return this.countRecords(conn, objectNames);
  }

  /**
   * Scan schemas on source and target orgs.
   *
   * 1. Walk from the selected objects' records to the records they
   *    reference, as far as `options` lets it: a selected object's table is
   *    copied, to its first `maxRecordsPerObject` records by Id, and
   *    of every other object the records the selection references, read by
   *    id.
   * 2. Verify objects exist on target org.
   *
   * @param sourceOrg - Connection to the source org.
   * @param targetConn - Connection to the target org.
   * @param selectedObjects - Objects explicitly selected by the user: at least one.
   * @param includeStandardObjects - Whether a standard object is taken when
   *   the walk reaches one a record can be written without; the account is
   *   either way ({@link FOLLOWED_BY_DEFAULT}).
   * @param options - How far the walk goes, and who hears of its progress.
   * @returns Schema scan result with describes, dependencies, and record counts.
   * @throws When nothing is selected: see `listObjects`. When a selected
   *   object cannot be in the plan as asked: the source would not describe it
   *   or count its records, or no copy creates it.
   */
  async scan(
    sourceOrg: AutopilotConnection,
    targetConn: AutopilotConnection,
    selectedObjects: ApiName[],
    includeStandardObjects: boolean,
    options: ScanOptions = {},
  ): Promise<SchemaScanResult> {
    // Each request to the source counted, for the plan to say beside the
    // run's reads: its reads by id came before any gate, and nothing said them.
    const source = requestsCounted(sourceOrg);
    const sourceConn = source.conn;
    const maxDepth = wholeOr(options.maxDepth, DEFAULT_SCAN_DEPTH);
    const maxObjects = wholeOr(options.maxObjects, DEFAULT_SCAN_OBJECTS);
    const maxRecords = wholeOr(options.maxRecordsPerObject, FORGE_QUERY_MAX_RECORDS);
    const say = options.onProgress ?? ((): void => {});

    // With nothing selected, the scan described every object of the org and
    // counted every table, and a plan of all of it was what came out. The
    // choice is made from `listObjects`; a scan starts from what was chosen.
    if (selectedObjects.length === 0) {
      throw new Error(
        'Choose the objects to copy: a scan starts from them, and with none chosen it would ' +
          'describe and count every object of the org.',
      );
    }

    // What the source says of each object: whether it is custom, and the key
    // prefix that tells which object a polymorphic lookup's id belongs to.
    const sourceGlobal = await sourceConn.describeGlobal();

    let rootObjects: ApiName[] = [...selectedObjects];

    /*
     * What the target itself says no copy writes: the objects its Tooling API
     * serves, which are metadata, and those its data API will not create.
     * Read before the walk, because the walk is where they came in: from a
     * product to the external data source it may name, to that source's auth
     * provider and the Apex class behind it, and from a location's logo into
     * the Content objects — a real run copied those whole tables.
     */
    const targetGlobal = await targetConn.describeGlobal();
    const tooling = await this.toolingObjects(targetConn);
    const described = excludedByDescribe(targetGlobal.sobjects, tooling);
    const leftOut = (name: ApiName): boolean => isNeverCopied(name, described);

    /*
     * Applied to a selection as well as to the listing, because the rule is
     * about what a copy can do and not about how the name got into the list.
     * A saved configuration, a template, or a picker written before this
     * existed can all carry one, and filtering only the listed half would
     * have left the run that started this — 39 `User` records in wave one —
     * reachable from a saved config.
     *
     * `createable` is the platform's answer to "can the API create one", and
     * for `User` it is yes: at the cost of a licence and a globally unique
     * username. `RecordType`, `Profile` and the sharing groups are metadata,
     * deployed rather than inserted. A node that fails in wave one leaves every
     * later wave remapping foreign keys onto records that were never created.
     */
    const neverCopied = rootObjects.filter(leftOut);
    rootObjects = rootObjects.filter((name) => !leftOut(name));
    // One left out for want of the target user's Create alone, which the
    // source's user has, is theirs to be given it on.
    const byAnyUser = excludedByDescribe([], tooling);
    const inSource = new Map(
      sourceGlobal.sobjects.map((s) => [s.name.toLowerCase(), s.createable] as const),
    );
    const notCreateable = new Set(
      targetGlobal.sobjects
        .filter((t) => t.createable === false && inSource.get(t.name.toLowerCase()) === true)
        .filter((t) => !isNeverCopied(t.name, byAnyUser))
        .map((t) => t.name.toLowerCase()),
    );

    // Step 2: Describe all root objects on source
    say(`describing ${rootObjects.length} selected object(s)…`);
    const notDescribed = new Map<ApiName, string>();
    const objectDescribes = await this.describeAll(sourceConn, rootObjects, notDescribed);
    // Asked of the name the org gives too: `user`, typed so, is described as `User`.
    neverCopied.push(...[...objectDescribes.keys()].filter(leftOut));
    // Refused, not dropped: a run of the rest ended in success, and nothing
    // said that an object asked for by name was not in it.
    if (notDescribed.size > 0 || neverCopied.length > 0) {
      const unknown = [...notDescribed.keys()].filter((name) => !inSource.has(name.toLowerCase()));
      for (const name of unknown) notDescribed.delete(name);
      throw selectionRefusal({
        unknown,
        notDescribed,
        notCreateable: neverCopied.filter((name) => notCreateable.has(name.toLowerCase())),
        neverCopied: neverCopied.filter((name) => !notCreateable.has(name.toLowerCase())),
      });
    }
    const selected = new Set(objectDescribes.keys());

    // Step 3: Walk the records to the parents they reference, within the bounds
    const custom = new Map(sourceGlobal.sobjects.map((s) => [s.name, s.custom]));
    const keyPrefixes = new Map<string, ApiName>();
    for (const s of sourceGlobal.sobjects) if (s.keyPrefix) keyPrefixes.set(s.keyPrefix, s.name);
    const walk = await this.walkRecords(sourceConn, objectDescribes, selected, {
      isStandard: (name) =>
        custom.get(name) === false || (!custom.has(name) && !name.includes('__')),
      includeStandardObjects,
      leftOut,
      keyPrefixes,
      maxDepth,
      maxObjects,
      maxRecords,
      say,
    });

    // Step 4: Verify objects exist on target org
    const targetObjectNames = new Set(targetGlobal.sobjects.map((s) => s.name));
    const missingInTarget = [...objectDescribes.keys()].filter(
      (name) => !targetObjectNames.has(name),
    );

    // Step 5: the currencies the target does not hold active, said by the plan
    // before anything is written: a record in one goes in the target's
    // corporate currency, its amounts converted.
    const currencies = await this.currenciesOf(sourceConn, targetConn, objectDescribes);

    // Step 6: the person accounts among the accounts and contacts the plan
    // copies, which the write gate sizes as Salesforce counts them.
    const personAccounts = await this.personAccountsOf(
      sourceConn,
      objectDescribes,
      selected,
      walk.parentIds,
      { cutShort: walk.cutShort, cutAt: walk.cutAt },
    );

    return {
      objectDescribes,
      autoDiscoveredObjects: walk.added,
      missingInTarget,
      recordCounts: walk.recordCounts,
      totalObjectsScanned: objectDescribes.size,
      parentIds: walk.parentIds,
      personAccounts,
      scope: {
        maxDepth,
        maxObjects,
        selected: [...selected],
        parents: walk.added.map((objectApiName) => ({
          objectApiName,
          records: walk.parentIds.get(objectApiName)?.length ?? 0,
        })),
        leftEmpty: walk.leftEmpty,
        standardNeeded: walk.standardNeeded,
        ...(walk.followedByDefault.length > 0 ? { followedByDefault: walk.followedByDefault } : {}),
        ...(currencies ? { currencies } : {}),
        ...(walk.cutShort.length > 0 ? { cutShort: walk.cutShort } : {}),
      },
      sourceRequests: source.requests(),
      ...(walk.namingCut.length > 0 ? { namingCutShort: walk.namingCut } : {}),
    };
  }

  /**
   * The lookups the run leaves empty because the record they name is past the
   * first records by Id it copies of a selected object cut short: per object
   * and lookup, how many of the records the run copies do so. A scan reads no
   * lookup from one selected object to another — "a selected object is copied
   * whole" — and a plan of five opportunities whose accounts were cut to the
   * first five said nothing of the three the run then wrote without their
   * account.
   *
   * Read as the run reads: of each cut object, its first records by Id, which
   * are the run's; of each selected object holding such a lookup, the records
   * it copies, in the order of the ids, with those lookups — ⌈records / 2 000⌉
   * requests each, the cut object's Ids read with its lookups when it holds
   * some. The records read by id are those the scan met
   * ({@link SchemaScanResult.namingCutShort}). A lookup a record cannot be
   * written without is counted apart (`required`): the target refuses that
   * record, which a plan said nothing of until the run had written the
   * others. A plan fitted to the storage cuts no table to
   * its first records: the fit names what it empties itself
   * (`fitted.emptied`), and nothing is read.
   *
   * A read that fails or stops short of the records the run copies is said in
   * `unread`, and the lookups that depend on it are left untold: a lookup is
   * counted only against the whole of what the run copies.
   */
  async lookupsPastTheCut(
    sourceConn: AutopilotConnection,
    scan: Pick<SchemaScanResult, 'objectDescribes' | 'scope' | 'recordCounts' | 'namingCutShort'>,
  ): Promise<LookupsPastTheCut> {
    const cut = new Map((scan.scope.cutShort ?? []).map((c) => [c.objectApiName, c.copied]));
    const found: LookupsPastTheCut = { lookups: [], required: [], unread: [], requests: 0 };
    if (cut.size === 0 || scan.scope.fitted) return found;
    const source = requestsCounted(sourceConn);
    const keyPrefixes = new Map<string, ApiName>();
    for (const [name, describe] of scan.objectDescribes) {
      if (describe.keyPrefix) keyPrefixes.set(describe.keyPrefix, name);
    }
    // Of each selected object, its lookups that may name a record of a cut one.
    const holding = new Map<ApiName, PlannedLookup[]>();
    for (const name of scan.scope.selected) {
      const describe = scan.objectDescribes.get(name);
      if (!describe || (scan.recordCounts.get(name) ?? 0) === 0) continue;
      const lookups = lookupsOf(name, describe).filter((lookup) =>
        lookup.targets.some((target) => cut.has(target)),
      );
      if (lookups.length > 0) holding.set(name, lookups);
    }
    const namings = (scan.namingCutShort ?? []).filter((naming) => cut.has(naming.target));
    const needed = new Set<ApiName>(namings.map((naming) => naming.target));
    for (const lookups of holding.values()) {
      for (const lookup of lookups) for (const t of lookup.targets) if (cut.has(t)) needed.add(t);
    }
    if (needed.size === 0) return found;

    const unread = new Map<
      ApiName,
      { why: string; untold: LookupsPastTheCut['unread'][number]['untold'] }
    >();
    /** The first `bound` records of an object by Id, with `fields`; undefined when not all read. */
    const readFirst = async (
      name: ApiName,
      fields: readonly string[],
      bound: number,
      untold: LookupsPastTheCut['unread'][number]['untold'],
    ): Promise<Record<string, unknown>[] | undefined> => {
      try {
        const { records, truncated } = await this.readAll(
          source.conn,
          `SELECT ${['Id', ...fields].map(assertSoqlIdentifier).join(', ')} ` +
            `FROM ${assertSoqlIdentifier(name)} ORDER BY Id`,
          bound,
        );
        const rows = records.slice(0, bound);
        if (truncated && rows.length < bound) {
          unread.set(name, {
            why: `the read stopped at ${rows.length} of the ${bound} records copied`,
            untold,
          });
          return undefined;
        }
        return rows;
      } catch (err) {
        unread.set(name, { why: extractErrorMessage(err), untold });
        return undefined;
      }
    };
    /** Of each cut object, the ids of the records the run copies, by their first fifteen characters. */
    const kept = new Map<ApiName, Set<string>>();
    const keep = (name: ApiName, rows: readonly Record<string, unknown>[]): void => {
      const ids = new Set<string>();
      for (const row of rows) if (typeof row['Id'] === 'string') ids.add(idKey(row['Id']));
      kept.set(name, ids);
    };
    const rowsOf = new Map<ApiName, Record<string, unknown>[]>();
    for (const [name, lookups] of holding) {
      const rows = await readFirst(
        name,
        [...new Set(lookups.map((lookup) => lookup.field))],
        scan.recordCounts.get(name) ?? 0,
        cut.has(name) && needed.has(name) ? 'both' : 'ownLookups',
      );
      if (!rows) continue;
      rowsOf.set(name, rows);
      // A cut object's own read is of the records the run copies of it.
      if (cut.has(name)) keep(name, rows);
    }
    for (const name of needed) {
      if (kept.has(name) || unread.has(name)) continue;
      const rows = await readFirst(name, [], cut.get(name) ?? 0, 'lookupsAtIt');
      if (rows) keep(name, rows);
    }

    const leftEmpty = new Map<string, LookupPastTheCut>();
    const refused = new Map<string, LookupPastTheCut>();
    const count = (
      objectApiName: ApiName,
      field: string,
      target: ApiName,
      required: boolean,
    ): void => {
      const counts = required ? refused : leftEmpty;
      const key = `${objectApiName}.${field}>${target}`;
      const known = counts.get(key);
      if (known) known.records++;
      else counts.set(key, { objectApiName, field, target, records: 1 });
    };
    const pastTheCut = (target: ApiName, id: string): boolean =>
      kept.get(target)?.has(idKey(id)) === false;
    for (const [name, rows] of rowsOf) {
      const lookups = (holding.get(name) ?? []).filter((lookup) =>
        lookup.targets.every((target) => !cut.has(target) || kept.has(target)),
      );
      for (const row of rows) {
        for (const lookup of lookups) {
          const value = row[lookup.field];
          if (typeof value !== 'string' || value === '') continue;
          const target = ownerOf(value, lookup.targets, keyPrefixes);
          if (target && cut.has(target) && pastTheCut(target, value)) {
            count(name, lookup.field, target, lookup.required);
          }
        }
      }
    }
    for (const naming of namings) {
      if (pastTheCut(naming.target, naming.id)) {
        count(naming.objectApiName, naming.field, naming.target, naming.required);
      }
    }
    found.lookups = [...leftEmpty.values()];
    found.required = [...refused.values()];
    found.unread = [...unread].map(([objectApiName, { why, untold }]) => ({
      objectApiName,
      why,
      untold,
    }));
    found.requests = source.requests();
    return found;
  }

  /**
   * What a fit needs of each selected object to choose its records: every
   * row a run would copy, to the same bound and in the same order of the
   * ids, with its lookups at the objects of the plan — those between selected
   * objects a scan never reads — and `IsPersonAccount` where the source
   * describes it, which sizes it exactly. A relation of an email says of
   * which address it is, as some are not written. A price book says which is the
   * standard one, which a run matches in the target and every price stands
   * on. A table too wide to name its lookups in one query is read by groups
   * of columns.
   *
   * Read to what the plan counts, whatever its bound: held to the first
   * {@link FORGE_QUERY_MAX_RECORDS} by Id, a table copied past them had its
   * share drawn from its oldest records alone, and one cut shorter than them
   * read as a source that had grown. Of a table not cut short, one record more
   * is asked, which says it grew since the plan.
   *
   * ⌈rows / 2 000⌉ requests an object, asked only of a person who asked for a
   * fit. A read refused, or that stops before the records the plan counts,
   * stops the fit: a fit of what could not be read would cut records no one
   * chose.
   */
  async readFitRows(
    conn: AutopilotConnection,
    scan: Pick<SchemaScanResult, 'objectDescribes' | 'scope' | 'recordCounts'>,
    say: (line: string) => void = () => {},
  ): Promise<Map<ApiName, FitRow[]>> {
    const inPlan = new Set(scan.objectDescribes.keys());
    const cut = new Set((scan.scope.cutShort ?? []).map((entry) => entry.objectApiName));
    const rows = new Map<ApiName, FitRow[]>();
    for (const name of scan.scope.selected) {
      const describe = scan.objectDescribes.get(name);
      if (!describe) continue;
      say(`reading the lookups of ${name} to fit it…`);
      const has = new Set(describe.fields.map((field) => field.name));
      const lookups = lookupsOf(name, describe).filter((lookup) =>
        lookup.targets.some((target) => inPlan.has(target)),
      );
      const fields = [
        'Id',
        ...new Set(lookups.map((lookup) => lookup.field)),
        ...((name === ACCOUNT || name === CONTACT) && has.has(PERSON_ACCOUNT_FLAG)
          ? [PERSON_ACCOUNT_FLAG]
          : []),
        ...(name === PRICEBOOK_OBJECT && has.has(STANDARD_PRICEBOOK_FLAG)
          ? [STANDARD_PRICEBOOK_FLAG]
          : []),
        // Which of its rows the run reads and does not write.
        ...[
          ...fieldsThatTellRowsNotSent(name),
          ...(name === EMAIL_RELATION ? ['RelationType'] : []),
        ].filter((field) => has.has(field) && !lookups.some((lookup) => lookup.field === field)),
      ];
      const planned = scan.recordCounts.get(name) ?? 0;
      const bound = cut.has(name) ? planned : planned + 1;
      const read = await readColumnsApart(
        `SELECT ${fields.map(assertSoqlIdentifier).join(', ')} ` +
          `FROM ${assertSoqlIdentifier(name)} ORDER BY Id`,
        async (statement) => {
          const { records, truncated } = await this.readAll(conn, statement, bound);
          if (truncated && records.length < planned) {
            throw new Error(
              `the read of ${name} stopped at ${records.length} of the ${planned} records the ` +
                'plan copies, and a fit would choose among those alone: copy fewer records ' +
                'per object, then fit again',
            );
          }
          return records.slice(0, bound);
        },
      );
      rows.set(
        name,
        read.filter((row): row is FitRow => typeof row['Id'] === 'string'),
      );
    }
    return rows;
  }

  /**
   * The walk of a scan, from the rows a fit kept: the records they reference,
   * read by id, as far as the plan's bounds go. Only objects the plan holds
   * are reached, and described by nothing more: a fit takes records away, and
   * a walk that started from fewer rows must not take in, past a bound the
   * first one stopped at, an object no one was told of.
   *
   * What the first walk took for granted is said here: "a selected object is
   * copied whole, its records are there already" no longer holds of a fitted
   * one. So a record read by id that names a selected record is listed in
   * `namingSelected`, for the fit to keep the one a required lookup needs and
   * name the one an optional lookup leaves empty.
   *
   * @param rows - Of each selected object, the rows kept ({@link readFitRows}).
   */
  async walkFrom(
    conn: AutopilotConnection,
    scan: Pick<SchemaScanResult, 'objectDescribes' | 'scope'>,
    rows: ReadonlyMap<ApiName, readonly FitRow[]>,
    say: (line: string) => void = () => {},
  ): Promise<FitWalk> {
    const describes = new Map(scan.objectDescribes);
    const inPlan = new Set(describes.keys());
    const keyPrefixes = new Map<string, ApiName>();
    for (const [name, describe] of describes) {
      if (describe.keyPrefix) keyPrefixes.set(describe.keyPrefix, name);
    }
    const walk = await this.walkRecords(
      conn,
      describes,
      new Set(scan.scope.selected),
      {
        isStandard: () => false,
        includeStandardObjects: true,
        leftOut: (name) => !inPlan.has(name),
        keyPrefixes,
        maxDepth: scan.scope.maxDepth,
        maxObjects: inPlan.size,
        say,
      },
      rows,
    );
    return {
      added: walk.added,
      parentIds: walk.parentIds,
      personAccounts: walk.personAccounts,
      leftEmpty: walk.leftEmpty,
      namingSelected: walk.namingSelected,
    };
  }

  /**
   * Of the accounts and the contacts the plan copies, how many are person
   * accounts or their contacts: of a selected object, its table's, one
   * `COUNT()` — of one cut to its first records by Id, those up to the last
   * the run copies; of one read by id, those of its ids, a `COUNT()` per
   * {@link IDS_PER_READ} of them. Asked only of an object the source
   * describes `IsPersonAccount` on; one the source will not count is left
   * out, and sized as any record.
   *
   * The write gate counted every record at 2 KB, where Salesforce counts a
   * person account at 4 KB, being an account and a contact, and its contact
   * at nothing of its own: Forge's gate sizes them so, and a plan of person
   * accounts said half the storage it would take.
   *
   * @param cut - The selected objects cut to their first records by Id, and
   *   the last Id each read took where it read them.
   */
  private async personAccountsOf(
    conn: AutopilotConnection,
    describes: ReadonlyMap<ApiName, ObjectDescribeResult>,
    selected: ReadonlySet<ApiName>,
    parentIds: ReadonlyMap<ApiName, readonly string[]>,
    cut: {
      cutShort: NonNullable<AutopilotPlanScope['cutShort']>;
      cutAt: ReadonlyMap<ApiName, string>;
    },
  ): Promise<Map<ApiName, number>> {
    const counts = new Map<ApiName, number>();
    for (const name of [ACCOUNT, CONTACT]) {
      const describe = describes.get(name);
      if (!describe?.fields.some((field) => field.name === PERSON_ACCOUNT_FLAG)) continue;
      const of = `SELECT COUNT() FROM ${assertSoqlIdentifier(name)} WHERE ${PERSON_ACCOUNT_FLAG} = true`;
      try {
        // Of a table cut to its first records by Id, those the run copies:
        // counted across the whole table, a cut of 50 000 accounts out of
        // two million was sized as a million person accounts.
        const copied = cut.cutShort.find((entry) => entry.objectApiName === name)?.copied;
        if (selected.has(name) && copied !== undefined) {
          const last = cut.cutAt.get(name) ?? (await this.lastIdOfTheFirst(conn, name, copied));
          counts.set(
            name,
            last !== undefined
              ? (await conn.query(`${of} AND Id <= '${sanitizeSoqlValue(last)}'`)).totalSize
              : // Where the cut's last record cannot be read, no more than
                // the run copies: an estimate that errs says too much.
                Math.min((await conn.query(of)).totalSize, copied),
          );
          continue;
        }
        if (selected.has(name)) {
          counts.set(name, (await conn.query(of)).totalSize);
          continue;
        }
        let persons = 0;
        for (const chunk of this.chunk([...(parentIds.get(name) ?? [])], IDS_PER_READ)) {
          const list = chunk.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
          persons += (await conn.query(`${of} AND Id IN (${list})`)).totalSize;
        }
        counts.set(name, persons);
      } catch (err) {
        logger.warn('Autopilot could not count the person accounts it copies', {
          objectApiName: name,
          error: extractErrorMessage(err),
        });
      }
    }
    return counts;
  }

  /**
   * The Id of the `count`-th record of an object by Id: the last a run that
   * copies its first `count` records takes. Undefined when the read stops
   * short of it.
   */
  private async lastIdOfTheFirst(
    conn: AutopilotConnection,
    objectApiName: ApiName,
    count: number,
  ): Promise<string | undefined> {
    const { records } = await this.readAll(
      conn,
      `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} ORDER BY Id`,
    );
    const id = records.length >= count ? records[count - 1]?.Id : undefined;
    return typeof id === 'string' ? id : undefined;
  }

  /**
   * The currencies the source holds active that the target does not, with
   * the corporate currency a record in one is written in and the objects of
   * the plan that carry a currency (`core/common/recordCurrencies.ts`):
   * nothing when no object carries one, when either org holds a single
   * currency, or when the target holds every one.
   */
  private async currenciesOf(
    sourceConn: AutopilotConnection,
    targetConn: AutopilotConnection,
    describes: ReadonlyMap<ApiName, ObjectDescribeResult>,
  ): Promise<AutopilotCurrencyPlan | undefined> {
    const objects = [...describes.values()]
      .filter((describe) => describe.fields.some((field) => field.name === CURRENCY_FIELD))
      .map((describe) => describe.name)
      .sort();
    if (objects.length === 0) return undefined;
    const read = await readRunCurrencies(
      async (soql) => (await sourceConn.query(soql)).records,
      async (soql) => (await targetConn.query(soql)).records,
    );
    const writtenIn = read?.target.corporate;
    if (!read || writtenIn === undefined) return undefined;
    const notInTarget = [...read.source.active].filter((code) => !read.target.active.has(code));
    return notInTarget.length > 0
      ? { notInTarget: notInTarget.sort(), writtenIn, objects }
      : undefined;
  }

  /**
   * Walk from the selected objects' records to the records they reference,
   * level by level: an object enters the plan when a record the plan copies
   * points at one of its records, and of it the plan copies those records
   * alone, read by id — as Forge reads the parents a record requires outside
   * its graph.
   *
   * Run for real, the walk followed every lookup of every object it reached,
   * with no bound, and counted their whole tables: a lead's converted
   * account, the account's operating hours, a custom object's postcode table
   * of sixty thousand rows, and on until six hundred objects of a client
   * sandbox and 2.6 million records were in a plan for two objects.
   * `includeStandardObjects` filtered the objects found when none were
   * selected, never those the walk reached.
   *
   * A lookup is followed while the record holding it is fewer than `maxDepth`
   * levels from a selected one, while the plan holds fewer than `maxObjects`
   * objects, and to a standard object only when standard objects were asked
   * for — save the account, followed either way ({@link FOLLOWED_BY_DEFAULT})
   * and said so. A lookup a record cannot be written without is followed past
   * all three — the record would be refused otherwise — and raises the object
   * bound by one, to twice it, as Forge's discovery does for a required
   * parent. A lookup that holds values and is not followed is listed with
   * why: the run leaves it empty. One that holds none takes nothing into the
   * plan, so a polymorphic lookup's hundred possible objects cost nothing
   * unless a record names one of them.
   *
   * @param given - The rows to start from, a fit's ({@link walkFrom}), in
   *   place of a read of the selected objects: nothing of them is read.
   */
  private async walkRecords(
    conn: AutopilotConnection,
    describes: Map<ApiName, ObjectDescribeResult>,
    selected: ReadonlySet<ApiName>,
    bounds: {
      isStandard: (name: ApiName) => boolean;
      includeStandardObjects: boolean;
      leftOut: (name: ApiName) => boolean;
      keyPrefixes: ReadonlyMap<string, ApiName>;
      maxDepth: number;
      maxObjects: number;
      /** Records of a selected object read at most; {@link FORGE_QUERY_MAX_RECORDS} unless said. */
      maxRecords?: number;
      say: (line: string) => void;
    },
    given?: ReadonlyMap<ApiName, readonly FitRow[]>,
  ): Promise<{
    added: ApiName[];
    leftEmpty: AutopilotLookupLeftEmpty[];
    standardNeeded: AutopilotPlanScope['standardNeeded'];
    followedByDefault: NonNullable<AutopilotPlanScope['followedByDefault']>;
    cutShort: NonNullable<AutopilotPlanScope['cutShort']>;
    /** Of each selected object cut short as its lookups were read, the last Id read. */
    cutAt: Map<ApiName, string>;
    recordCounts: Map<ApiName, number>;
    parentIds: Map<ApiName, string[]>;
    /** From `given` only: the person accounts among the accounts and contacts read by id. */
    personAccounts: Map<ApiName, number>;
    /** From `given` only: the records read by id that name a selected one. */
    namingSelected: FitParentNaming[];
    /** Not from `given`: the records read by id that name a selected one cut short. */
    namingCut: FitParentNaming[];
  }> {
    const planned = new Set<ApiName>(selected);
    const unreadable = new Set<ApiName>();
    const most = bounds.maxRecords ?? FORGE_QUERY_MAX_RECORDS;
    let budget = bounds.maxObjects;
    const ceiling = bounds.maxObjects * REQUIRED_PARENT_CEILING_FACTOR;
    const leftEmpty = new Map<string, AutopilotLookupLeftEmpty>();
    const standardNeeded: AutopilotPlanScope['standardNeeded'] = [];
    const followedByDefault: NonNullable<AutopilotPlanScope['followedByDefault']> = [];
    const cutShort: NonNullable<AutopilotPlanScope['cutShort']> = [];
    const cutAt = new Map<ApiName, string>();
    const added: ApiName[] = [];
    const recordCounts = new Map<ApiName, number>();
    /** Of each object read by id, the ids of the records read. */
    const read = new Map<ApiName, Set<string>>();
    const personAccounts = new Map<ApiName, number>();
    const namingSelected: FitParentNaming[] = [];
    const namingCut: FitParentNaming[] = [];
    /** The lookups of an object a copy writes, to objects a copy may write. */
    const lookups = (name: ApiName): PlannedLookup[] => {
      const describe = describes.get(name);
      if (!describe) return [];
      return lookupsOf(name, describe)
        .map((lookup) => ({
          ...lookup,
          targets: lookup.targets.filter((t) => !bounds.leftOut(t) && !unreadable.has(t)),
        }))
        .filter((lookup) => lookup.targets.length > 0);
    };
    /**
     * The fields a read of an object asks for: its id and its lookups, and
     * for a fit, which counts the bytes of what it reads with no count of its
     * own, what tells a person account's.
     */
    const fieldsOf = (name: ApiName): string =>
      [
        'Id',
        ...new Set(lookups(name).map((lookup) => lookup.field)),
        ...(given &&
        (name === ACCOUNT || name === CONTACT) &&
        describes.get(name)?.fields.some((field) => field.name === PERSON_ACCOUNT_FLAG)
          ? [PERSON_ACCOUNT_FLAG]
          : []),
      ]
        .map(assertSoqlIdentifier)
        .join(', ');
    const noteLeftEmpty = (
      via: { objectApiName: ApiName; field: string; required: boolean },
      target: ApiName,
      reason: AutopilotLeftOutReason,
    ): void => {
      const key = `${via.objectApiName}.${via.field}>${target}`;
      if (leftEmpty.has(key)) return;
      leftEmpty.set(key, {
        objectApiName: via.objectApiName,
        fieldApiName: via.field,
        target,
        reason,
        ...(via.required ? { required: true as const } : {}),
      });
    };

    /** Per object a record of the current level points at: the ids, and through which lookups. */
    type Met = {
      ids: Set<string>;
      required: boolean;
      via: Array<{ objectApiName: ApiName; field: string; required: boolean }>;
    };
    let met = new Map<ApiName, Met>();
    /** Note the parents the rows of `objectApiName` name, as far as their level allows. */
    const meet = (
      objectApiName: ApiName,
      rows: readonly Record<string, unknown>[],
      level: number,
    ): void => {
      const own = lookups(objectApiName);
      for (const row of rows) {
        for (const lookup of own) {
          const value = row[lookup.field];
          if (typeof value !== 'string' || value === '') continue;
          // A walk of a fit knows the key prefixes of the plan's objects
          // alone: a lookup that may point at others says by its value.
          const target = ownerOf(
            value,
            lookup.targets,
            bounds.keyPrefixes,
            given !== undefined && lookup.polymorphic,
          );
          if (!target) continue;
          if (selected.has(target)) {
            // A selected object is copied whole, its records there already;
            // of a fitted one, the fit says what becomes of this record. Of
            // one cut to its first records by Id, the record may be past
            // them: the plan counts it (`lookupsPastTheCut`).
            const naming = {
              objectApiName,
              field: lookup.field,
              required: lookup.required,
              target,
              id: value,
            };
            if (given && level > 0) namingSelected.push(naming);
            if (!given && level > 0 && cutShort.some((c) => c.objectApiName === target)) {
              namingCut.push(naming);
            }
            continue;
          }
          const via = { objectApiName, field: lookup.field, required: lookup.required };
          if (level >= bounds.maxDepth && !lookup.required) {
            if (!planned.has(target)) noteLeftEmpty(via, target, 'depth');
            continue;
          }
          if (read.get(target)?.has(value)) continue;
          const entry = met.get(target) ?? { ids: new Set<string>(), required: false, via: [] };
          entry.ids.add(value);
          entry.required ||= lookup.required;
          if (
            !entry.via.some((v) => v.objectApiName === objectApiName && v.field === lookup.field)
          ) {
            entry.via.push(via);
          }
          met.set(target, entry);
        }
      }
    };

    // The selected objects, whole: their lookups read where any leads to an
    // object that was not selected, counted otherwise.
    const counted: ApiName[] = [];
    for (const name of selected) {
      if (given) {
        meet(name, given.get(name) ?? [], 0);
        continue;
      }
      const onward = lookups(name).filter((lookup) =>
        lookup.targets.some((target) => !selected.has(target)),
      );
      if (onward.length === 0) {
        counted.push(name);
        continue;
      }
      bounds.say(`reading the lookups of ${name}…`);
      try {
        const fields = ['Id', ...new Set(onward.map((lookup) => lookup.field))]
          .map(assertSoqlIdentifier)
          .join(', ');
        // In the order of the ids, as the run copies the object: a read cut
        // at its bound holds the records the run takes, and the parents it
        // plans are theirs. Read in no order, the plan held the parents of
        // one sample of a table of millions and the run copied another.
        const { records: rows, truncated } = await this.readAll(
          conn,
          `SELECT ${fields} FROM ${assertSoqlIdentifier(name)} ORDER BY Id`,
          most,
        );
        recordCounts.set(name, rows.length);
        if (truncated) {
          // Said in the plan, with what the source holds: a warning in the
          // log alone left Step 4 showing the bound beside a count of millions.
          const total = (await this.countRecords(conn, [name])).get(name);
          cutShort.push({
            objectApiName: name,
            copied: rows.length,
            ...(total !== undefined ? { total } : {}),
          });
          const last = rows[rows.length - 1]?.Id;
          if (typeof last === 'string') cutAt.set(name, last);
        }
        meet(name, rows, 0);
      } catch (err) {
        logger.warn('Autopilot could not read the lookups of a selected object', {
          objectApiName: name,
          error: extractErrorMessage(err),
        });
        counted.push(name);
      }
    }
    // A table with no lookup to follow is copied to the bound a table with
    // one is read to, and the plan says so: whether a lookup leads out of the
    // selection decided whether two million rows went in whole or their
    // first 50 000, and every record a run copies holds an id in its map.
    const notCounted = new Map<ApiName, string>();
    const counts = await this.countRecords(conn, counted, notCounted);
    // Planned at 0, the object was written nowhere and the run a success.
    if (notCounted.size > 0) throw selectionRefusal({ notCounted });
    for (const [name, count] of counts) {
      if (count > most) {
        recordCounts.set(name, most);
        cutShort.push({ objectApiName: name, copied: most, total: count });
      } else {
        recordCounts.set(name, count);
      }
    }

    const rounds = bounds.maxDepth + MAX_REQUIRED_ROUNDS;
    for (let level = 1; met.size > 0 && level <= rounds; level++) {
      const current = met;
      met = new Map();

      // The objects the level's records point at that the plan does not
      // hold yet: taken in, or left out with why.
      const fresh: ApiName[] = [];
      for (const [target, entry] of current) {
        if (planned.has(target)) continue;
        const standard = bounds.isStandard(target) && !bounds.includeStandardObjects;
        const byDefault = standard && !entry.required && FOLLOWED_BY_DEFAULT.has(target);
        let reason: AutopilotLeftOutReason | undefined;
        if (standard && !entry.required && !byDefault) {
          reason = 'standard';
        } else if (planned.size >= budget) {
          if (entry.required && budget < ceiling) budget++;
          else reason = 'objects';
        }
        if (reason) {
          for (const via of entry.via) noteLeftEmpty(via, target, reason);
          current.delete(target);
          continue;
        }
        planned.add(target);
        fresh.push(target);
        if (byDefault) {
          followedByDefault.push({
            objectApiName: target,
            referencedBy: entry.via.map((via) => `${via.objectApiName}.${via.field}`),
          });
        } else if (standard) {
          const first = entry.via[0];
          standardNeeded.push({
            objectApiName: target,
            neededBy: `${first.objectApiName}.${first.field}`,
          });
        }
      }
      if (fresh.length > 0) {
        // A walk of a fit holds them already, from the scan it fits.
        const unknown = fresh.filter((name) => !describes.has(name));
        if (unknown.length > 0) {
          bounds.say(`describing ${unknown.length} parent object(s) at depth ${level}…`);
        }
        const described = await this.describeAll(conn, unknown);
        for (const name of fresh) {
          const describe = describes.get(name) ?? described.get(name);
          if (describe) {
            describes.set(name, describe);
            added.push(name);
          } else {
            // Not described, so not copied: the lookups at it stay empty.
            planned.delete(name);
            unreadable.add(name);
            current.delete(name);
          }
        }
      }

      // The records the level names, read by id with the lookups that lead on.
      for (const [name, entry] of current) {
        const ids = [...entry.ids].filter((id) => !read.get(name)?.has(id));
        if (ids.length === 0) continue;
        bounds.say(`reading ${ids.length} ${name} record(s) by id…`);
        const kept = read.get(name) ?? new Set<string>();
        read.set(name, kept);
        const prices = name === PRICEBOOK_ENTRY_OBJECT;
        const fields = prices ? priceFieldsOf(fieldsOf(name), describes.get(name)) : fieldsOf(name);
        const readNow: Record<string, unknown>[] = [];
        for (const chunk of this.chunk(ids, IDS_PER_READ)) {
          const where = chunk.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
          const answer = await conn.query(
            `SELECT ${fields} FROM ${assertSoqlIdentifier(name)} WHERE Id IN (${where})`,
          );
          const rows = answer.records.filter((row) => typeof row['Id'] === 'string');
          for (const row of rows) kept.add(row['Id'] as string);
          readNow.push(...rows);
          const persons = rows.filter((row) => row[PERSON_ACCOUNT_FLAG] === true).length;
          if (given && persons > 0) {
            personAccounts.set(name, (personAccounts.get(name) ?? 0) + persons);
          }
          meet(name, rows, level);
        }
        // A custom price is refused for a product the target holds no
        // standard price of, in its currency: the standard prices of the
        // products the prices read price, read with them. Read by id alone,
        // an opportunity's lines from a custom book were all held back, their
        // prices refused STANDARD_PRICE_NOT_DEFINED.
        if (prices) {
          const standard = await this.standardPricesOf(conn, fields, readNow, kept);
          if (standard.length > 0) {
            bounds.say(`reading ${standard.length} standard price(s) the prices need…`);
            for (const row of standard) kept.add(row['Id'] as string);
            // Their book is the standard one, matched in the target and never
            // written: what they bring is their product and selling model.
            meet(
              name,
              standard.map((row) => ({ ...row, [PRICEBOOK_ENTRY_BOOK_FIELD]: undefined })),
              level,
            );
          }
        }
      }
    }

    const parentIds = new Map<ApiName, string[]>();
    for (const name of added) {
      const ids = [...(read.get(name) ?? [])];
      parentIds.set(name, ids);
      recordCounts.set(name, ids.length);
    }
    return {
      added,
      // Left empty from one object, and taken in through another: not left out.
      leftEmpty: [...leftEmpty.values()].filter((lookup) => !planned.has(lookup.target)),
      standardNeeded,
      // Followed, and not described: not copied, and not said to be.
      followedByDefault: followedByDefault.filter((followed) =>
        planned.has(followed.objectApiName),
      ),
      cutShort,
      cutAt,
      recordCounts,
      parentIds,
      personAccounts,
      namingSelected,
      namingCut,
    };
  }

  /**
   * The standard prices the custom prices of `prices` need and the read does
   * not hold: of their products, in their currencies, under their selling
   * models when the prices carry one. Nothing when every price read is a
   * standard one, or the source will not answer.
   *
   * @param fields - The fields a price is read with ({@link priceFieldsOf}).
   * @param held - The ids of the prices read already.
   */
  private async standardPricesOf(
    conn: AutopilotConnection,
    fields: string,
    prices: readonly Record<string, unknown>[],
    held: ReadonlySet<string>,
  ): Promise<Record<string, unknown>[]> {
    const pairOf = (row: Record<string, unknown>): string =>
      [
        row[PRICEBOOK_ENTRY_PRODUCT_FIELD],
        row[CURRENCY_FIELD],
        row[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD],
      ]
        .map((value) => String(value ?? ''))
        .join('|');
    try {
      const [book] = (await conn.query(STANDARD_PRICEBOOK_SOQL)).records;
      const standardId = book?.['Id'];
      if (typeof standardId !== 'string') return [];
      const custom = prices.filter((row) => row[PRICEBOOK_ENTRY_BOOK_FIELD] !== standardId);
      const products = [
        ...new Set(
          custom.flatMap((row) => {
            const product = row[PRICEBOOK_ENTRY_PRODUCT_FIELD];
            return typeof product === 'string' && product !== '' ? [product] : [];
          }),
        ),
      ];
      if (products.length === 0) return [];
      const pairs = new Set(custom.map(pairOf));
      const found: Record<string, unknown>[] = [];
      for (const chunk of this.chunk(products, IDS_PER_READ)) {
        const where = chunk.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
        const answer = await conn.query(
          `SELECT ${fields} FROM ${PRICEBOOK_ENTRY_OBJECT} WHERE ` +
            `${PRICEBOOK_ENTRY_BOOK_FIELD} = '${sanitizeSoqlValue(standardId)}' AND ` +
            `${PRICEBOOK_ENTRY_PRODUCT_FIELD} IN (${where})`,
        );
        for (const row of answer.records) {
          const id = row['Id'];
          if (typeof id !== 'string' || held.has(id) || !pairs.has(pairOf(row))) continue;
          found.push(row);
        }
      }
      return found;
    } catch (err) {
      logger.warn('Autopilot could not read the standard prices its prices need', {
        error: extractErrorMessage(err),
      });
      return [];
    }
  }

  /**
   * Every page of a read, when the connection can turn them; its first
   * otherwise. `truncated` when a bound, or a connection that turns no page,
   * left records unread.
   */
  private async readAll(
    conn: AutopilotConnection,
    soql: string,
    max: number = FORGE_QUERY_MAX_RECORDS,
  ): Promise<{ records: Record<string, unknown>[]; truncated: boolean }> {
    const { queryMore } = conn;
    if (!queryMore) {
      const first = await conn.query(soql);
      return { records: first.records, truncated: first.done === false };
    }
    const pages = await queryAllPages<Record<string, unknown>>(
      { query: (q) => conn.query(q), queryMore: (url) => queryMore.call(conn, url) },
      soql,
      max,
    );
    if (pages.truncated) {
      logger.warn('Autopilot read the lookups of a selected object to its bound only', {
        records: pages.records.length,
      });
    }
    return { records: pages.records, truncated: pages.truncated };
  }

  /**
   * The objects the org's Tooling API serves, or none when it cannot say —
   * a connection without one, or a user the org does not let read it. The
   * data API's own answer, and the list of objects every copy leaves out,
   * still apply.
   */
  private async toolingObjects(conn: AutopilotConnection): Promise<string[]> {
    if (!conn.tooling) return [];
    try {
      const answer = await conn.tooling.describeGlobal();
      return answer.sobjects.map((sobject) => sobject.name);
    } catch (err) {
      logger.warn('Autopilot could not ask the Tooling API which objects are metadata', {
        error: extractErrorMessage(err),
      });
      return [];
    }
  }

  /**
   * Describe objects in parallel batches, respecting maxConcurrent.
   *
   * One the org names no field of counts as not described: the rules of a
   * copy, and the lookups it follows, are read from the fields, and a run
   * would read its records whole and write every value as it stands.
   *
   * @param conn - Salesforce connection to use.
   * @param objectNames - Object API names to describe.
   * @param refused - Filled with why the org would not describe one, by name.
   * @returns Map of object name to describe result.
   */
  private async describeAll(
    conn: AutopilotConnection,
    objectNames: ApiName[],
    refused?: Map<ApiName, string>,
  ): Promise<Map<ApiName, ObjectDescribeResult>> {
    const results = new Map<ApiName, ObjectDescribeResult>();
    const chunks = this.chunk(objectNames, this.maxConcurrent);

    for (const batch of chunks) {
      const settled = await Promise.allSettled(batch.map((name) => conn.describe(name)));
      for (const [i, result] of settled.entries()) {
        if (result.status === 'rejected') {
          refused?.set(batch[i], extractErrorMessage(result.reason));
        } else if (result.value.fields.length === 0) {
          refused?.set(
            batch[i],
            'its describe names no field: give the user the source is read as Read access to them',
          );
        } else {
          results.set(result.value.name, result.value);
        }
      }
    }

    return results;
  }

  /**
   * Count records for each object via COUNT() SOQL queries.
   *
   * @param conn - Salesforce connection to use.
   * @param objectNames - Object API names to count.
   * @param refused - Filled with why the org would not count one, by name.
   * @returns Map of object name to record count.
   */
  private async countRecords(
    conn: AutopilotConnection,
    objectNames: ApiName[],
    refused?: Map<ApiName, string>,
  ): Promise<Map<ApiName, number>> {
    const counts = new Map<ApiName, number>();
    const chunks = this.chunk(objectNames, this.maxConcurrent);

    for (const batch of chunks) {
      const settled = await Promise.allSettled(
        batch.map(async (name) => {
          const result = await conn.query(`SELECT COUNT() FROM ${assertSoqlIdentifier(name)}`);
          return { name, count: result.totalSize };
        }),
      );
      for (const [i, result] of settled.entries()) {
        if (result.status === 'fulfilled') {
          counts.set(result.value.name, result.value.count);
        } else {
          refused?.set(batch[i], extractErrorMessage(result.reason));
        }
      }
    }

    return counts;
  }

  /**
   * Split an array into chunks of the given size.
   *
   * @param arr - Array to split.
   * @param size - Maximum chunk size.
   * @returns Array of chunks.
   */
  private chunk<T>(arr: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      result.push(arr.slice(i, i + size));
    }
    return result;
  }
}

/**
 * Why a scan makes no plan of a selection: each object it could not take as
 * asked, by name, with the org's own reason, and what to do of that reason. A
 * count that timed out sent the reader to check a name that was right.
 */
function selectionRefusal(left: {
  /** Not among the objects the source lists to its user. */
  unknown?: readonly ApiName[];
  /** The source's user may create it, the target's may not. */
  notCreateable?: readonly ApiName[];
  notDescribed?: ReadonlyMap<ApiName, string>;
  notCounted?: ReadonlyMap<ApiName, string>;
  neverCopied?: readonly ApiName[];
}): Error {
  const named = (objects: ReadonlyMap<ApiName, string>): string =>
    [...objects].map(([name, why]) => `${name} (${why})`).join(', ');
  const said = ['Nothing was planned: part of the selection cannot be copied as asked.'];
  if (left.unknown?.length) {
    said.push(
      `The source org shows its user no object ${left.unknown.join(', ')}: check the name, or ` +
        'give that user Read on it.',
    );
  }
  if (left.notDescribed?.size) {
    said.push(
      `The source org did not describe ${named(left.notDescribed)}: start again, once the source ` +
        'is reconnected if its session expired.',
    );
  }
  if (left.notCounted?.size) {
    said.push(
      `The source org did not count the records of ${named(left.notCounted)}: start again, once ` +
        'the source is reconnected if its session expired.',
    );
  }
  if (left.notCreateable?.length) {
    said.push(
      `The user the target is written as may not create ${left.notCreateable.join(', ')}: give ` +
        'that user Create on it.',
    );
  }
  if (left.neverCopied?.length) {
    said.push(
      `No copy creates ${left.neverCopied.join(', ')} in the target: it is the org's setup, a ` +
        "package's catalogue, or written by the platform itself.",
    );
  }
  const refused = [left.unknown, left.notCreateable].some((names) => (names?.length ?? 0) > 0);
  const failed = [left.notDescribed, left.notCounted].some((names) => (names?.size ?? 0) > 0);
  said.push(
    refused || failed
      ? 'Or leave the object out of the selection, then start again.'
      : 'Leave it out of the selection, then start again.',
  );
  return new Error(said.join(' '));
}

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/** A positive whole number, or `fallback`. */
function wholeOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * The lookups of an object a copy writes, each with what it may point at and
 * whether a record can be written without it. A lookup no insert or update
 * sets — a converted lead's account — is the platform's to fill, and leads
 * nowhere.
 */
export function lookupsOf(
  objectApiName: ApiName,
  describe: Pick<ObjectDescribeResult, 'fields'>,
): PlannedLookup[] {
  return describe.fields
    .filter((f) => f.referenceTo.length > 0 && isSettableField(f))
    .map((f) => ({
      field: f.name,
      targets: [...f.referenceTo],
      required: isRequiredLookup(objectApiName, f.name, f.nillable),
      polymorphic: f.referenceTo.length > 1,
    }));
}

/**
 * The object an id a lookup holds belongs to: the lookup's one target, or the
 * one whose key prefix the id begins with.
 *
 * @param byPrefix - Read the prefix even of one target: the others of a
 *   lookup that may point at several were left out of `targets`.
 */
function ownerOf(
  id: string,
  targets: readonly ApiName[],
  keyPrefixes: ReadonlyMap<string, ApiName>,
  byPrefix = false,
): ApiName | undefined {
  if (targets.length === 1 && !byPrefix) return targets[0];
  const owner = keyPrefixes.get(id.slice(0, 3));
  return owner !== undefined && targets.includes(owner) ? owner : undefined;
}
