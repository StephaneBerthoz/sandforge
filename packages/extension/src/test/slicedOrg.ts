/**
 * An org of one object's rows, read and written the way Salesforce answers a
 * masking run in slices: what a slice reads and how the org pages it, what it
 * refuses, and what it says of its limits and its clock.
 *
 * - A statement keeps the rows its WHERE does: the run's filter of the shape
 *   `(Field LIKE 'prefix%')`, `Id > '…'`, `Id >= '…'`, `Id <= '…'`, `Id IN (…)`,
 *   `CreatedDate >= <datetime>`, `LastModifiedDate >= <datetime>`,
 *   `SystemModstamp >= <datetime>`, `IsDeleted = true|false`,
 *   `PublishStatus = '…'`; `ORDER BY Id`
 *   orders them as the org does, by the characters of the Id; `LIMIT n`
 *   keeps the first n. `totalSize` is what the statement selects, its LIMIT
 *   included (`min(LIMIT, rows)`).
 * - A row whose `IsArchived` is true is left out of a plain query and
 *   answered by one that reads through the recycle bin (`scanAll`), as an
 *   archived task or event is; the rows of the bin with it, unless the
 *   statement keeps to the live ones.
 * - A page holds `batchSize` rows when `Sforce-Query-Options` asks it, 2,000
 *   otherwise, and points at the next by `nextRecordsUrl`, read with
 *   `queryMore`.
 * - A field the describe does not list is refused, `INVALID_FIELD`, as the
 *   org refuses it; a statement over more rows than `timeoutAbove` runs out
 *   of time, `QUERY_TIMEOUT`, and so does a count when `countTimesOut`.
 * - Article versions (`…__kav`) are read by their ids or by one status: any
 *   other statement, a count included, is refused as a scratch org refuses it.
 * - Its tasks, events, cases and emails are asked for as a masking of its
 *   records looks for those tied to them: it holds none, unless its rows are.
 * - An encrypted field of `encryptedUnseen` is answered masked, as a user
 *   without View Encrypted Data reads it, and the org says that user has it not.
 * - An update of a row deleted since is refused `ENTITY_IS_DELETED`; an
 *   update of a row in `refuse` is refused with its words, one whose values
 *   `rule` does not take with those it answers, as a validation rule's, and one
 *   that sends a value of `notTaken` with its error, which names the field.
 * - An update of an email sent or received, whose `Status` is not a draft's, is
 *   refused `INVALID_OPERATION`, as is one of the relation of an email, though
 *   the describe of both says they may be changed.
 * - A value longer than its field's `length` in `facts` is refused
 *   `STRING_TOO_LONG`, an empty one of a field that may not be empty
 *   `REQUIRED_FIELD_MISSING`, each naming the field, and one another row holds
 *   in a `unique` field, whatever its case, `DUPLICATE_VALUE`, the field named
 *   in the words alone.
 * - A row that has a `LastModifiedDate` is dated by each write of it, and an
 *   update that carries `If-Unmodified-Since` is refused the rows dated later,
 *   each alone, as live.
 * - Past those, what the real org's describes refuse (`realDescribes.ts`) is
 *   refused too, unless the org is told to survey: a column the object does
 *   not have, a field no user may change.
 * - `/limits` answers its daily API requests, `/limits/recordCount` its own
 *   figure of the rows, `getServerTimestamp` its clock, `identity` the user of
 *   the session, `runUser`, or nothing when it is not given.
 *
 * Every call is kept in `journal`, in order, with the ids each write sent.
 * Each goes through the connection's `request`, or, of the SOAP API, through
 * its transport, as jsforce's do: whoever counts what the connection sends
 * counts them, and `received` keeps the URL of each that reached the org.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';
import { VERSION_FILTER_REFUSAL } from './memoryKnowledgeOrg.js';
import { conditionSent, orgStamp } from './memoryRemovalOrg.js';
import { realFieldTakes, writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** What a masking looks for the records tied to its own in. */
const TIED: ReadonlySet<string> = new Set([
  'Task',
  'Event',
  'Case',
  'EmailMessage',
  'EmailMessageRelation',
]);

/** The one field said of those, of which the org holds no record. */
const ID_FIELD = { name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false };

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'sliced' };

/** A row of the org. */
export type SlicedRow = Record<string, unknown> & { Id: string; CreatedDate?: string };

/** One call the org answered, in order. */
export interface SlicedCall {
  kind:
    | 'query'
    | 'queryMore'
    | 'update'
    | 'upsert'
    | 'undelete'
    | 'timestamp'
    | 'identity'
    | 'request';
  soql?: string;
  ids?: string[];
}

/** How the org behaves. */
export interface SlicedOrgOptions {
  /** The object the rows are of. */
  objectApiName?: string;
  /** What the Ids of its records begin with; those of the first row's when absent. */
  keyPrefix?: string;
  /** The fields its describe lists; every field of the first row's when absent. */
  fields?: readonly string[];
  /** The type its describe gives a field, when it is not the one its name says. */
  types?: Readonly<Record<string, string>>;
  /** What its describe says of a field beside its type, and its writes are held to. */
  facts?: Readonly<
    Record<
      string,
      {
        length?: number;
        unique?: boolean;
        externalId?: boolean;
        nillable?: boolean;
        label?: string;
        precision?: number;
        scale?: number;
      }
    >
  >;
  /** The classic encrypted fields the user reads masked, without View Encrypted Data. */
  encryptedUnseen?: readonly string[];
  /** A statement over more rows than this runs out of time. */
  timeoutAbove?: number;
  /** Whether a count runs out of time. */
  countTimesOut?: boolean;
  /** The org's clock, in milliseconds since the epoch. */
  now?: () => number;
  /** The user the session writes as, by its Id. */
  runUser?: string;
  /** What `/limits` says of the daily API requests. */
  limits?: { Max: number; Remaining: number };
  /** Called with each statement before the org answers it: what a test writes from, between two reads. */
  beforeQuery?: (soql: string) => void;
  /** A validation rule of the org: its words for the values it does not take, on no field. */
  rule?: (sent: Readonly<Record<string, unknown>>) => string | undefined;
  /**
   * Any other refusal of a row sent, on the fields it names: a validation
   * rule's when it gives no code.
   */
  refuses?: (
    sent: Readonly<Record<string, unknown>>,
  ) => { statusCode?: string; message: string; fields?: string[] } | undefined;
  /** Called after each update answered, with the ids it sent. */
  afterUpdate?: (ids: readonly string[]) => void;
  /** What it does with what the real org's describes refuse: refuses it too, unless told to survey. */
  describes?: RealDescribesOptions;
}

/** The instance the org answers on. */
const INSTANCE = 'https://sliced.my.salesforce.com';
/** Where every call of the version's REST API goes. */
const REST = `${INSTANCE}/services/data/v62.0`;

/** Who the session is, asked on the login host. */
const IDENTITY_URL = 'https://test.salesforce.com/id/00D000000000001AAA/005000000000001AAA';

/** What answers a call the connection sends itself, beside what a caller asks by its URL. */
const ANSWER = Symbol('answer');

/** A call as the connection sends it: its URL, and what the org answers it. */
interface SentCall {
  url: string;
  [ANSWER]?: () => unknown;
}

/** What names a page of a read, whatever version of the API it is asked under. */
const cursorOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1);

/** An error as jsforce throws the org's refusal: its code, and its words. */
function refusal(code: string, message: string): Error & { errorCode: string } {
  return Object.assign(new Error(`${code}: ${message}`), { errorCode: code });
}

/** What kind of user last changed a record: a person, for every record of the org. */
const LAST_MODIFIED_BY_TYPE = 'LastModifiedBy.UserType';

/** The fields the org sets itself. */
const SET_BY_THE_ORG: ReadonlySet<string> = new Set(['Id', 'CreatedDate', 'CreatedById']);

/** The fields a SELECT names. */
function selectedFields(soql: string): string[] {
  return (/^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '').split(',').map((f) => f.trim());
}

/**
 * What a statement's WHERE keeps, as a test of one row. The statement is read
 * once, not once per row: one that names hundreds of ids, asked of thousands of
 * rows, was most of what a masking of the org took.
 */
function keeping(soql: string): (row: SlicedRow) => boolean {
  const where = /\bWHERE (.+?)(?: ORDER BY | LIMIT |$)/.exec(soql)?.[1] ?? '';
  const conditions: Array<(row: SlicedRow) => boolean> = [];
  const like = /\((\w+) LIKE '([^']*)%'\)/.exec(where);
  if (like) conditions.push((row) => String(row[like[1]] ?? '').startsWith(like[2]));
  if (/\bIsArchived = true\b/.test(where)) conditions.push((row) => row.IsArchived === true);
  const status = /\bPublishStatus = '(\w+)'/.exec(where)?.[1];
  if (status !== undefined) conditions.push((row) => row.PublishStatus === status);
  const [, not, email] = /\bStatus (!?)= '(\d)'/.exec(where) ?? [];
  if (email !== undefined) conditions.push((row) => (row.Status === email) !== (not === '!'));
  if (/\bId = null\b/.test(where)) conditions.push(() => false);
  const after = /\bId > '(\w+)'/.exec(where)?.[1];
  if (after !== undefined) conditions.push((row) => row.Id > after);
  const from = /\bId >= '(\w+)'/.exec(where)?.[1];
  if (from !== undefined) conditions.push((row) => row.Id >= from);
  const until = /\bId <= '(\w+)'/.exec(where)?.[1];
  if (until !== undefined) conditions.push((row) => row.Id <= until);
  const inList = /\bId IN \(([^)]*)\)/.exec(where)?.[1];
  if (inList !== undefined) {
    const ids = new Set(inList.split(',').map((v) => v.trim().replace(/'/g, '')));
    conditions.push((row) => ids.has(row.Id));
  }
  for (const [, field, since] of where.matchAll(
    /\b(CreatedDate|LastModifiedDate|SystemModstamp) >= (\S+Z)/g,
  )) {
    const asked = Date.parse(since);
    conditions.push((row) => Date.parse(String(row[field] ?? '')) >= asked);
  }
  return (row) => conditions.every((meets) => meets(row));
}

/** The org: see the module's comment. */
export class SlicedOrg {
  /** The live rows, as the org holds them now. */
  readonly rows: SlicedRow[];
  /** The rows in the recycle bin. */
  readonly bin: SlicedRow[] = [];
  /** Every call, in order. */
  readonly journal: SlicedCall[] = [];
  /** The URL of every request that reached the org, in order. */
  readonly received: string[] = [];
  /** Rows whose update the org refuses, with its words. */
  readonly refuse = new Map<string, string>();
  /**
   * Values it does not take, by field: a row sent with one is refused whole,
   * its error naming the field, as Salesforce refuses an address of its own
   * sample data.
   */
  readonly notTaken = new Map<string, { value: unknown; statusCode: string; message: string }>();
  /** What jsforce keeps of the org's last answer of its API usage. */
  limitInfo: { apiUsage?: { used: number; limit: number } } | undefined;
  readonly version = '62.0';

  readonly objectApiName: string;
  private readonly fields: readonly string[];
  private readonly pages = new Map<string, { rows: SlicedRow[]; size: number; total: number }>();
  private cursors = 0;

  constructor(
    rows: readonly SlicedRow[],
    private readonly options: SlicedOrgOptions = {},
  ) {
    this.rows = rows.map((row) => ({ ...row }));
    this.objectApiName = options.objectApiName ?? 'Contact';
    this.fields = options.fields ?? Object.keys(rows[0] ?? { Id: '' });
  }

  /** The org's clock now. */
  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Add a row, created now on the org's clock, as another session of the org would. */
  insert(row: SlicedRow): void {
    this.rows.push({ ...row, CreatedDate: row.CreatedDate ?? new Date(this.now()).toISOString() });
  }

  /** Delete a row to the recycle bin. */
  delete(id: string): void {
    const at = this.rows.findIndex((row) => row.Id === id);
    if (at >= 0) this.bin.push(...this.rows.splice(at, 1));
  }

  /** A row as the org holds it now. */
  row(id: string): SlicedRow | undefined {
    return this.rows.find((row) => row.Id === id);
  }

  /**
   * The connection a handler reads and writes through, its `limitInfo` read
   * live as jsforce's is, and each of its calls sent as jsforce sends it:
   * through its own `request` or its transport, replaced or not since.
   */
  get connection(): Record<string, unknown> {
    const rest = async <T>(path: string, answer: () => T | Promise<T>): Promise<T> =>
      (connection.request as (call: SentCall) => Promise<T>)({
        url: path.startsWith('https:') ? path : `${REST}${path}`,
        [ANSWER]: answer,
      });
    const soap = async <T>(answer: () => T | Promise<T>): Promise<T> =>
      (connection._transport as { httpRequest: (call: SentCall) => Promise<T> }).httpRequest({
        url: `${INSTANCE}/services/Soap/u/62.0`,
        [ANSWER]: answer,
      });
    const connection: Record<string, unknown> = {
      instanceUrl: INSTANCE,
      query: (soql: string, options?: { headers?: Record<string, string>; scanAll?: boolean }) =>
        rest(options?.scanAll === true ? '/queryAll' : '/query', () => this.query(soql, options)),
      queryMore: (url: string) => rest(`${INSTANCE}${url}`, () => this.queryMore(url)),
      describe: (name?: string) =>
        rest(`/sobjects/${name ?? this.objectApiName}/describe`, () =>
          name !== undefined && TIED.has(name) && name !== this.objectApiName
            ? { ...this.describe(), name, label: name, keyPrefix: null, fields: [ID_FIELD] }
            : this.describe(),
        ),
      sobject: () => ({
        update: (
          batch: Array<Record<string, unknown>>,
          options?: { headers?: Record<string, string> },
        ) =>
          rest('/composite/sobjects', () =>
            this.write(
              'update',
              batch,
              (sent) => this.realWriteRefusal(sent),
              conditionSent(options),
            ),
          ),
        upsert: (batch: Array<Record<string, unknown>>) =>
          rest('/composite/sobjects', () =>
            this.write('upsert', batch, (sent) => this.realWriteRefusal(sent)),
          ),
      }),
      soap: {
        getServerTimestamp: () =>
          soap(() => {
            this.journal.push({ kind: 'timestamp' });
            return { timestamp: new Date(this.now()).toISOString() };
          }),
        undelete: (ids: string[]) =>
          soap(() => {
            this.journal.push({ kind: 'undelete', ids: [...ids] });
            return ids.map((id) => {
              const at = this.bin.findIndex((row) => row.Id === id);
              if (at < 0) return { success: false, id };
              this.rows.push(...this.bin.splice(at, 1));
              return { success: true, id };
            });
          }),
      },
      // The version's root, which names the identity URL, then that URL, on the login host.
      identity: async () => {
        await rest('', () => ({ identity: IDENTITY_URL }));
        return rest(IDENTITY_URL, () => {
          this.journal.push({ kind: 'identity' });
          if (this.options.runUser === undefined) throw refusal('NOT_FOUND', 'No identity.');
          return { user_id: this.options.runUser, organization_id: '00D000000000001AAA' };
        });
      },
      request: async (request: string | SentCall) => {
        const url = typeof request === 'string' ? request : request.url;
        this.received.push(url);
        const answer = typeof request === 'string' ? undefined : request[ANSWER];
        if (answer) return answer();
        this.journal.push({ kind: 'request', soql: url });
        if (url.includes('/limits/recordCount')) {
          return { sObjects: [{ name: this.objectApiName, count: this.rows.length }] };
        }
        if (url.endsWith('/limits')) {
          return {
            DailyApiRequests: this.options.limits ?? { Max: 5_000_000, Remaining: 4_900_000 },
          };
        }
        throw refusal('NOT_FOUND', `The requested resource does not exist: ${url}`);
      },
      _transport: {
        httpRequest: async (call: SentCall) => {
          this.received.push(call.url);
          return call[ANSWER]?.();
        },
      },
      version: this.version,
    };
    Object.defineProperty(connection, 'limitInfo', { get: () => this.limitInfo });
    return connection;
  }

  /** What the org says of its object. */
  private describe(): Record<string, unknown> {
    return {
      name: this.objectApiName,
      label: this.objectApiName,
      keyPrefix: this.options.keyPrefix ?? this.rows[0]?.Id.slice(0, 3) ?? null,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: this.fields.map((name) => ({
        name,
        label: name,
        type:
          this.options.types?.[name] ??
          (this.options.encryptedUnseen?.includes(name)
            ? 'encryptedstring'
            : name === 'Id'
              ? 'id'
              : name === 'CreatedDate'
                ? 'datetime'
                : 'string'),
        createable: this.takes(name, 'create'),
        updateable: this.takes(name, 'update'),
        nillable: name !== 'Id' && name !== 'LastName',
        // What an administrator may not write either, no permission opens.
        permissionable: this.takes(name, 'create') || this.takes(name, 'update'),
        ...this.options.facts?.[name],
      })),
      recordTypeInfos: [],
      childRelationships: [],
    };
  }

  private async query(
    soql: string,
    options?: { headers?: Record<string, string>; scanAll?: boolean },
  ): Promise<Record<string, unknown>> {
    this.journal.push({ kind: 'query', soql });
    this.options.beforeQuery?.(soql);
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
      const sees = this.options.encryptedUnseen === undefined;
      return { records: [{ PermissionsViewEncryptedData: sees }], done: true, totalSize: 1 };
    }
    // What a duplicate rule wrote: nothing, in an org whose rules matched nothing.
    if (/ FROM DuplicateRecord(?:Item|Set) /.test(soql)) {
      return { records: [], done: true, totalSize: 0 };
    }
    if (/ FROM \w+__kav\b/.test(soql) && !/\b(?:Id IN \(|PublishStatus = ')/.test(soql)) {
      throw refusal(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);
    }
    const from = / FROM (\w+)/.exec(soql)?.[1] ?? '';
    if (TIED.has(from) && from !== this.objectApiName) {
      this.refuseAsTheOrg(soql);
      return { records: [], done: true, totalSize: 0 };
    }
    const kept = this.answers(soql, options?.scanAll === true).filter(keeping(soql));
    if (soql.startsWith('SELECT COUNT() ')) {
      if (this.options.countTimesOut) {
        throw refusal('QUERY_TIMEOUT', 'Your query request was running for too long.');
      }
      this.refuseAsTheOrg(soql);
      return { records: [], done: true, totalSize: kept.length };
    }
    const fields = selectedFields(soql);
    const unknown = fields.find((f) => f !== LAST_MODIFIED_BY_TYPE && !this.fields.includes(f));
    if (unknown !== undefined) {
      throw refusal(
        'INVALID_FIELD',
        `No such column '${unknown}' on entity '${this.objectApiName}'.`,
      );
    }
    this.refuseAsTheOrg(soql);
    if (/ ORDER BY Id\b/.test(soql)) kept.sort((a, b) => (a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0));
    const limit = /\bLIMIT (\d+)/.exec(soql);
    const selected = limit ? kept.slice(0, Number(limit[1])) : kept;
    const above = this.options.timeoutAbove;
    if (above !== undefined && (limit ? Number(limit[1]) : kept.length) > above) {
      throw refusal('QUERY_TIMEOUT', 'Your query request was running for too long.');
    }
    const batch = /batchSize=(\d+)/.exec(options?.headers?.['Sforce-Query-Options'] ?? '');
    const size = batch ? Number(batch[1]) : 2_000;
    const rows = selected.map((row) =>
      Object.fromEntries([
        ['attributes', { type: this.objectApiName }],
        ...fields.map((f) =>
          f === LAST_MODIFIED_BY_TYPE
            ? ['LastModifiedBy', { UserType: 'Standard' }]
            : [f, this.readAs(f, row[f])],
        ),
      ]),
    ) as SlicedRow[];
    return this.page(rows, size, selected.length, 0);
  }

  /** Refuse a statement the real org's describes refuse. */
  private refuseAsTheOrg(soql: string): void {
    const refused = readAsTheOrg(soql, this.options.describes ?? {}, ASKED_BY);
    if (refused) throw refused;
  }

  /** The rows a statement is asked of: the live ones a plain query sees, or the recycle bin's too. */
  private answers(soql: string, scanAll: boolean): SlicedRow[] {
    if (/\bIsDeleted = true\b/.test(soql)) return scanAll ? this.bin : [];
    if (!scanAll) return this.rows.filter((row) => row.IsArchived !== true);
    return /\bIsDeleted = false\b/.test(soql) ? this.rows : [...this.rows, ...this.bin];
  }

  /** A field's value as the user reads it: an encrypted one it may not view, masked. */
  private readAs(field: string, value: unknown): unknown {
    return this.options.encryptedUnseen?.includes(field) && typeof value === 'string'
      ? `XXXXX${value.slice(-4)}`
      : (value ?? null);
  }

  /** The page of a cursor's rows from `from`, pointing at the next when more follow. */
  private page(
    rows: SlicedRow[],
    size: number,
    total: number,
    from: number,
  ): Record<string, unknown> {
    const records = rows.slice(from, from + size);
    const done = from + size >= rows.length;
    const answer: Record<string, unknown> = { records, done, totalSize: total };
    if (!done) {
      const cursor = `cursor-${this.objectApiName}-${++this.cursors}`;
      const url = `/services/data/v62.0/query/${cursor}-${from + size}`;
      this.pages.set(cursorOf(url), { rows, size, total });
      answer.nextRecordsUrl = url;
    }
    return answer;
  }

  private async queryMore(url: string): Promise<Record<string, unknown>> {
    this.journal.push({ kind: 'queryMore', soql: url });
    const cursor = this.pages.get(cursorOf(url));
    if (!cursor) throw refusal('INVALID_QUERY_LOCATOR', 'invalid query locator');
    const from = Number(/-(\d+)$/.exec(url)?.[1] ?? 0);
    return this.page(cursor.rows, cursor.size, cursor.total, from);
  }

  /** Whether its describe says a user may write a field so: as the real one says, where it keeps the field. */
  private takes(field: string, kind: 'create' | 'update'): boolean {
    return (
      realFieldTakes(this.objectApiName, field, kind, this.options.describes?.functions) ??
      !SET_BY_THE_ORG.has(field)
    );
  }

  /** What the real org's describes refuse of a record sent: an upsert names a row the org holds, by its id. */
  private realWriteRefusal(sent: Record<string, unknown>): ReturnType<typeof writeAsTheOrg> {
    return writeAsTheOrg(
      this.objectApiName,
      'update',
      sent,
      this.options.describes ?? {},
      ASKED_BY,
    );
  }

  /** What it refuses of a value sent, by what its describe says of the field: see `facts`. */
  private valueRefusal(
    sent: Record<string, unknown>,
  ): { statusCode: string; message: string; fields: string[] } | undefined {
    for (const [name, facts] of Object.entries(this.options.facts ?? {})) {
      if (!(name in sent)) continue;
      const value = sent[name] ?? '';
      const label = facts.label ?? name;
      if (value === '') {
        if (facts.nillable !== false) continue;
        return {
          statusCode: 'REQUIRED_FIELD_MISSING',
          message: `Required fields are missing: [${name}]`,
          fields: [name],
        };
      }
      if (facts.length !== undefined && String(value).length > facts.length) {
        return {
          statusCode: 'STRING_TOO_LONG',
          message: `${label}: data value too large: ${String(value)} (max length=${facts.length})`,
          fields: [name],
        };
      }
      const as = String(value).toLowerCase();
      const holder =
        facts.unique === true
          ? this.rows.find((r) => r.Id !== sent.Id && String(r[name] ?? '').toLowerCase() === as)
          : undefined;
      if (holder) {
        return {
          statusCode: 'DUPLICATE_VALUE',
          message: `duplicate value found: ${name} duplicates value on record with id: ${holder.Id.slice(0, 15)}`,
          fields: [],
        };
      }
    }
    return undefined;
  }

  /** Whether Salesforce lets no one change a row, whatever its describe says. */
  private neverChanges(row: SlicedRow): boolean {
    if (this.objectApiName === 'EmailMessageRelation') return true;
    return this.objectApiName === 'EmailMessage' && row.Status !== '5';
  }

  private write(
    kind: 'update' | 'upsert',
    batch: Array<Record<string, unknown>>,
    unwritable: (sent: Record<string, unknown>) => ReturnType<typeof writeAsTheOrg>,
    condition?: WriteCondition,
  ): Array<Record<string, unknown>> {
    const ids = batch.map((sent) => String(sent.Id));
    this.journal.push({ kind, ids });
    const results = batch.map((sent) => {
      const id = String(sent.Id);
      const refused = this.refuse.get(id) ?? this.options.rule?.(sent);
      if (refused !== undefined) {
        return {
          success: false,
          errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: refused }],
        };
      }
      const notTaken = [...this.notTaken].filter(([field, { value }]) => sent[field] === value);
      if (notTaken.length > 0) {
        return {
          success: false,
          errors: notTaken.map(([field, { statusCode, message }]) => ({
            statusCode,
            message,
            fields: [field],
          })),
        };
      }
      const row = this.rows.find((r) => r.Id === id);
      if (!row) {
        return {
          success: false,
          errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] }],
        };
      }
      if (condition && Date.parse(String(row.LastModifiedDate)) > condition.unmodifiedSince) {
        return { success: false, errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }] };
      }
      if (this.neverChanges(row)) {
        const errors = [
          { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed', fields: [] },
        ];
        return { success: false, errors };
      }
      const told = this.options.refuses?.(sent);
      if (told) {
        const errors = [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: [], ...told }];
        return { success: false, errors };
      }
      const real = unwritable(sent) ?? this.valueRefusal(sent);
      if (real) return { success: false, errors: [real] };
      Object.assign(row, sent);
      if ('LastModifiedDate' in row) row.LastModifiedDate = orgStamp(this.now());
      if ('LastModifiedById' in row) row.LastModifiedById = this.options.runUser;
      return { success: true, id };
    });
    this.options.afterUpdate?.(ids);
    return results;
  }
}

/**
 * Orgs of one object each as one org of them all: the connection a handler
 * reads and writes through, each statement answered by the org of the object
 * it reads. What reaches it is in `received` of the first.
 */
export function asOneOrg(orgs: readonly SlicedOrg[]): Record<string, unknown> {
  type Calls = Record<string, (...args: unknown[]) => unknown>;
  const each = orgs.map((org) => org.connection as Calls);
  const [first] = each;
  const answers = first.request;
  const one: Record<string, unknown> = {
    ...first,
    request: (call: unknown) => answers(call),
    query: (soql: string, options?: unknown) =>
      of(/ FROM (\w+)/.exec(soql)?.[1] ?? '').query(soql, options),
    queryMore: (url: string) => of(/cursor-(\w+?)-/.exec(url)?.[1] ?? '').queryMore(url),
    describe: (name: string) => of(name).describe(name),
    sobject: (name: string) => of(name).sobject(name),
  };
  // Whatever org answers, the call goes through the one connection's own.
  for (const calls of each) {
    calls.request = (call: unknown) => (one as Calls).request(call);
    calls._transport = one._transport as Calls[string];
  }
  const names = orgs.map((org) => org.objectApiName);
  const of = (name: string): Calls => each[Math.max(0, names.indexOf(name))];
  Object.defineProperty(one, 'limitInfo', { get: () => orgs[0].limitInfo, configurable: true });
  return one;
}
