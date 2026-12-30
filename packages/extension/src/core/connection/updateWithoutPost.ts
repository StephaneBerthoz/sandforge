/**
 * Updates of records that make no post in their feed.
 *
 * Where an org follows a field in the feed of its records, an update of it
 * makes a post that says the value before and the one after, for everyone who
 * sees the record: what a masking, or an erasure in place, writes over is said
 * there in clear. Muting the automation of an org stops none of it — feed
 * tracking is no trigger, flow or rule — and turning the tracking off would
 * be a change of the org's settings.
 *
 * One interface lets a call ask for no post: the SOAP API, whose
 * `DisableFeedTrackingHeader` keeps the changes of the call out of the feeds.
 * The REST API and the Bulk API have no such header. So the rows of an object
 * the org follows go through the SOAP API, as many a call as through REST and
 * with the same rules asked — duplicate rules waived, no assignment rule
 * unless the run applies them —,
 * and their answer is given in the shape REST gives it.
 *
 * What cannot go that way goes through REST, as every update went before, and
 * leaves its posts, which the run then counts, or deletes when asked to: an
 * object the org does not follow (nothing to keep out), a row that holds a
 * character XML does not carry, a value that is not of the type of its field,
 * a record named by a key or an empty value under what is no field, a relation
 * for one — that row alone, the others of its call going with no post —, and
 * an object the SOAP API
 * takes no call of — a session of a kind it does not take, an org that closed
 * it (`soapRefusal.ts`). A call it refused for a reason of the moment is sent
 * to it again, then goes through REST alone. The log says how many records of
 * an object the org follows went so, and why, with no value of theirs; which
 * ones is kept (`postsMade.ts`), for the run to say the posts it made.
 *
 * An upsert goes the same way, by the field it finds its records by: those it
 * updates make no post, those it creates none either. A row a duplicate rule
 * refused is sent again through REST, whose answer alone names the record the
 * rule matched. A field a record cannot be created with named empty, which
 * REST takes, is left out of the rows the org holds no record for
 * (`emptiedAtCreation.ts`).
 */

import type { Connection, Schema } from 'jsforce';
import * as z from 'zod';
import { AUTO_ASSIGN_HEADER, recordWriteHeaders, type PostMadeFor } from '@sandforge/shared';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { conditionHeaders, type WriteCondition } from '../common/updateUnlessChanged.js';
import { withZeroKeysTaken } from '../common/zeroKeys.js';
import { RetryStrategy } from '../engine/RetryStrategy.js';
import { stoppedFromNow } from '../engine/runStop.js';
import {
  BROKEN_CALL_RESEND_DELAY_MS,
  RESENDS_OF_A_BROKEN_CALL,
  tellOneMoreSend,
} from '../engine/sameSentTwice.js';
import { emptiedInVain, refusedEmpty, RowsHeld, without } from './emptiedAtCreation.js';
import { PostsMade } from './postsMade.js';
import { resending, updatedSince } from './sentAgain.js';
import { codeOfRefusal, soapRefusalOf } from './soapRefusal.js';
import {
  asJsonWrites,
  carriedInXml,
  empties,
  escapedInXml,
  textInXml,
  type SoapFields,
} from './soapValues.js';

type Row = Record<string, unknown>;

/** What the org answered of one row, as REST says it. */
export interface UpdateSaved {
  id?: string | null;
  success: boolean;
  /** Of an upsert: whether the org created the record rather than updated it. */
  created?: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** The code of an update whose answer could not be read: it may have written any of its rows. */
export const ANSWER_NOT_READ = 'ANSWER_NOT_READ';

/** An API name, as it goes into a tag. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What a call names its records by, and how it writes the values of its fields. */
export interface CallShape {
  /** The field an upsert finds its records by; absent, an update, by their Id. */
  externalIdField?: string;
  /** The fields of the object, whose types say how a value is written (`soapValues.ts`). */
  fields?: SoapFields;
  /** Whether the org's active assignment rules apply to the records: they do not unless asked. */
  assigns?: boolean;
}

/** Whether a value names a record: a text or a number that says something. */
const names = (value: unknown): boolean =>
  typeof value === 'number' || (typeof value === 'string' && value !== '');

/** The type of a field, where the describe of its object says it. */
const typeOf = (fields: SoapFields | undefined, field: string): string | undefined =>
  fields?.get(field.toLowerCase())?.type;

/** Whether a call can name `field` empty: of an object whose fields are known, one of them, a relation being none. */
const canBeNamedEmpty = (field: string, fields?: SoapFields): boolean =>
  field === 'Id' || !fields?.size || fields.has(field.toLowerCase());

/** Whether every row can go through the SOAP API: fields by name, values it carries. */
export function fitsSoap(
  objectApiName: string,
  rows: readonly Row[],
  externalIdField = 'Id',
  fields?: SoapFields,
): boolean {
  return (
    API_NAME.test(objectApiName) &&
    rows.every(
      (row) =>
        names(row[externalIdField]) &&
        Object.entries(row).every(
          ([field, value]) =>
            API_NAME.test(field) &&
            !field.endsWith('__r') &&
            (!empties(value) || canBeNamedEmpty(field, fields)) &&
            carriedInXml(value, typeOf(fields, field)),
        ),
    )
  );
}

/** One record of a call, as {@link updateEnvelope} writes it. */
function recordInXml(objectApiName: string, row: Row, fields?: SoapFields): string {
  const given = Object.entries(row).filter(([f, value]) => f !== 'Id' && value !== undefined);
  const emptied = given.filter(([, value]) => empties(value));
  const written = given.filter(([, value]) => !empties(value));
  return (
    `<m:sObjects><s:type>${objectApiName}</s:type>` +
    emptied.map(([field]) => `<s:fieldsToNull>${field}</s:fieldsToNull>`).join('') +
    (names(row.Id) ? `<s:Id>${escapedInXml(String(row.Id))}</s:Id>` : '') +
    written
      .map(
        ([field, value]) => `<s:${field}>${textInXml(value, typeOf(fields, field))}</s:${field}>`,
      )
      .join('') +
    '</m:sObjects>'
  );
}

/** The most bytes of records in a call: the fifty megabytes the SOAP API takes, less room for its headers. */
const CALL_MAX_BYTES = 49 * 1024 * 1024;

/**
 * `rows` in as many calls as their size takes, in their order. A text of
 * markup is up to five times as long in XML, and a call REST takes was
 * refused whole there.
 */
export function callsOf(
  objectApiName: string,
  rows: readonly Row[],
  fields?: SoapFields,
  max = CALL_MAX_BYTES,
): Row[][] {
  const atMost = rows
    .flatMap((row) => Object.entries(row))
    .reduce((sum, [field, value]) => sum + 5 * String(value).length + 2 * field.length + 100, 0);
  if (atMost <= max) return [[...rows]];
  const calls: Row[][] = [];
  let left = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(recordInXml(objectApiName, row, fields));
    if (calls.length === 0 || size > left) {
      calls.push([]);
      left = max;
    }
    calls[calls.length - 1].push(row);
    left -= size;
  }
  return calls;
}

/**
 * The call that updates `rows`, or upserts them by `externalIdField`, the
 * feeds left out. A field emptied is named apart (`fieldsToNull`), before the
 * record's Id, as the API reads it: an empty tag would leave the field as it
 * was.
 */
export function updateEnvelope(
  objectApiName: string,
  rows: readonly Row[],
  session: { accessToken: string; client?: string },
  { externalIdField, fields, assigns }: CallShape = {},
): string {
  const call = externalIdField === undefined ? 'update' : 'upsert';
  const records = rows.map((row) => recordInXml(objectApiName, row, fields));
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"' +
    ' xmlns:m="urn:partner.soap.sforce.com" xmlns:s="urn:sobject.partner.soap.sforce.com">' +
    '<soapenv:Header>' +
    `<m:SessionHeader><m:sessionId>${escapedInXml(session.accessToken)}</m:sessionId></m:SessionHeader>` +
    (session.client !== undefined
      ? `<m:CallOptions><m:client>${escapedInXml(session.client)}</m:client></m:CallOptions>`
      : '') +
    '<m:DisableFeedTrackingHeader><m:disableFeedTracking>true</m:disableFeedTracking>' +
    '</m:DisableFeedTrackingHeader>' +
    (assigns === true
      ? '<m:AssignmentRuleHeader><m:useDefaultRule>true</m:useDefaultRule></m:AssignmentRuleHeader>'
      : '') +
    '<m:DuplicateRuleHeader><m:allowSave>true</m:allowSave>' +
    '<m:includeRecordDetails>false</m:includeRecordDetails>' +
    '<m:runAsCurrentUser>false</m:runAsCurrentUser></m:DuplicateRuleHeader>' +
    `</soapenv:Header><soapenv:Body><m:${call}>` +
    (externalIdField !== undefined
      ? `<m:externalIDFieldName>${externalIdField}</m:externalIDFieldName>`
      : '') +
    `${records.join('')}</m:${call}></soapenv:Body>` +
    '</soapenv:Envelope>'
  );
}

/** One element, or the several of the same name: as a reader of XML hands them over. */
const several = <T extends z.ZodType>(of: T) =>
  z.preprocess(
    (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]),
    z.array(of),
  );

const textOf = z.unknown().transform((value) => (typeof value === 'string' ? value : ''));

const answerSchema = z
  .object({
    result: several(
      z
        .object({
          id: z.unknown(),
          success: z.union([z.literal('true'), z.literal('false')]),
          created: z.union([z.literal('true'), z.literal('false')]).optional(),
          errors: several(
            z.object({ statusCode: textOf, message: textOf, fields: several(textOf) }).loose(),
          ),
        })
        .loose(),
    ),
  })
  .loose();

/** What the SOAP API answered of `sent` rows, as REST says it. */
export function savedOf(answer: unknown, sent: number): UpdateSaved[] {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success || parsed.data.result.length !== sent) {
    // The call was answered: its rows are written, or refused, and which is not known.
    throw Object.assign(new Error('The answer of the org to an update could not be read.'), {
      code: ANSWER_NOT_READ,
    });
  }
  return parsed.data.result.map(({ id, success, created, errors }) => ({
    id: typeof id === 'string' ? id : null,
    success: success === 'true',
    ...(created !== undefined ? { created: created === 'true' } : {}),
    errors: errors.map(({ statusCode, message, fields }) => ({
      ...{ statusCode, message },
      // One of no field in particular may come with an empty tag.
      fields: fields.filter((field) => field !== ''),
    })),
  }));
}

/** `sf:INVALID_FIELD`, the code of a refusal of the SOAP API, as REST names it. */
function asRestSays(err: unknown): unknown {
  if (!(err instanceof Error) || !('errorCode' in err) || typeof err.errorCode !== 'string') {
    return err;
  }
  const code = /^[A-Za-z]+:([A-Z][A-Z0-9_]*)$/.exec(err.errorCode)?.[1];
  return code === undefined ? err : Object.assign(err, { errorCode: code });
}

/** Send `rows` through the SOAP API, the feeds left out. */
async function updateBySoap(
  conn: Connection,
  objectApiName: string,
  rows: readonly Row[],
  shape: CallShape,
): Promise<UpdateSaved[]> {
  // The boundary the extension keeps jsforce behind, imported from this directory by that name.
  const { SOAP } = await import('./jsforceEntry.js');
  /** The client the connection names itself as, with every call. */
  const client = (conn as { _callOptions?: { client?: unknown } })._callOptions?.client;
  const endpoint = new (class extends SOAP<Schema> {
    /** Written as it is sent: the session refreshed since is the one named. */
    override _createEnvelope(): string {
      const session = {
        accessToken: conn.accessToken ?? '',
        ...(typeof client === 'string' ? { client } : {}),
      };
      return updateEnvelope(objectApiName, rows, session, shape);
    }
  })(conn, { endpointUrl: `${conn.instanceUrl}/services/Soap/u/${conn.version}` });
  try {
    const call = shape.externalIdField === undefined ? 'update' : 'upsert';
    return savedOf(await endpoint.invoke(call, {}), rows.length);
  } catch (err: unknown) {
    throw asRestSays(err);
  }
}

/**
 * What an update is held to (`updateUnlessChanged`): a record someone changed
 * since is refused. The REST API alone takes such a date.
 */
export interface HeldUpdate {
  condition: WriteCondition;
  /**
   * The fields it is for, whose values come of what was read of them; the
   * others hold values of the run's own, whatever is there. Absent, every one.
   */
  fields?: ReadonlySet<string>;
  /**
   * Told of the records whose {@link fields} are written while their others are
   * still to be sent, by a call of its own: refused there, or left without an
   * answer, they hold the first alone.
   */
  written?: (ids: string[]) => void;
}

/** What an update asks to know, and where it says what it could not do. */
export interface UpdatesOptions {
  /** Whether the org follows an object in the feed of its records: asked once per object. */
  follows: (objectApiName: string) => Promise<boolean>;
  /** The fields of an object the org follows; absent, their values go as texts. */
  fieldsOf?: (objectApiName: string) => Promise<SoapFields>;
  /** The headers of a call through REST; absent, those of every module's writes. */
  headers?: () => Record<string, string>;
  /**
   * Of the `fields` sent of records just saved, those a post in their feed
   * says a change of: Salesforce says nowhere which ones it follows. None, and
   * the log says nothing of the feed.
   */
  postedOf?: (
    objectApiName: string,
    ids: readonly string[],
    fields: readonly string[],
  ) => Promise<string[]>;
  log: (line: string) => void;
}

/** The answers of a call through REST, a row each. */
const answersOf = (answered: unknown): UpdateSaved[] =>
  (Array.isArray(answered) ? answered : [answered]) as UpdateSaved[];

/** The waits between two sends of a call refused for a reason of the moment: those of one the network broke. */
const BACKOFF = new RetryStrategy({ initialDelay: BROKEN_CALL_RESEND_DELAY_MS });

/** The calls of an object the SOAP API refuses in a row, saying nothing of the next, before it is asked no more. */
const REFUSED_FOR_GOOD = 3;

/** The code of a row a duplicate rule refused. */
const DUPLICATES_DETECTED = 'DUPLICATES_DETECTED';

/** Why a record of an object the org follows went through REST, as the log says it. */
const POSTED_FOR: Readonly<Record<Exclude<PostMadeFor, 'refused'>, string>> = {
  character:
    'a value of theirs holds a character XML does not carry, is not of the type of its field, ' +
    'names a record by its key, or empties what the org does not list as a field',
  held:
    'a value of theirs is written only if nobody changed them since it was read, which REST ' +
    'alone checks',
  duplicate: 'a duplicate rule refused them, and REST alone names the record it matched',
};

/** The code of what refused a call, or kept it from being sent. */
function codeOf(err: unknown): string {
  const { code } = (err ?? {}) as { code?: unknown };
  return codeOfRefusal(err) ?? (typeof code === 'string' ? code : 'NOT_SENT');
}

/**
 * The answers of `call`, one of the several that `rows` came to: refused each,
 * with what it threw, when it wrote none of them. Thrown on, what the others
 * wrote would read as not written, and be written again.
 */
async function orRefused(
  rows: readonly Row[],
  call: () => Promise<UpdateSaved[]>,
): Promise<UpdateSaved[]> {
  try {
    return await call();
  } catch (err: unknown) {
    if (whatTheWriteLeft(err) === 'may-have-written') throw err;
    return rows.map(({ Id }) => ({
      ...{ id: typeof Id === 'string' ? Id : null, success: false },
      errors: [{ statusCode: codeOf(err), message: extractErrorMessage(err), fields: [] }],
    }));
  }
}

/**
 * Send again the rows of a call at `places`, refused in `answers`, and put
 * there what the org says of them now. A send that wrote nothing leaves their
 * first answer, and its code is given back; one that may have written says so
 * of the whole call.
 */
async function answeredAgain(
  answers: UpdateSaved[],
  places: readonly number[],
  call: () => Promise<UpdateSaved[]>,
): Promise<string | undefined> {
  try {
    await tellOneMoreSend();
    const again = await call();
    if (again.length !== places.length) return ANSWER_NOT_READ;
    places.forEach((at, k) => (answers[at] = again[k]));
    return undefined;
  } catch (err: unknown) {
    if (whatTheWriteLeft(err) === 'may-have-written') throw err;
    return codeOf(err);
  }
}

/**
 * The updates of a run over one connection, the feeds left out wherever they
 * can be: two hundred rows a call at most, answered row by row.
 */
export class UpdatesWithoutPost {
  private readonly followed = new Map<string, Promise<boolean>>();
  /** The objects the SOAP API takes no call of. */
  private readonly byRest = new Set<string>();
  /** The calls of an object it refused in a row, for a reason that says nothing of the next. */
  private readonly refusedInARow = new Map<string, number>();
  /** Whether it refused a call each time it was sent again: the next ones go once, until one is taken. */
  private busy = false;
  private readonly resends = resending();
  /**
   * Per object and reason, the records that went through REST, how many there
   * were as their posts were last looked for or said, and what the log says of
   * them once some were found.
   */
  private readonly posted = new Map<string, { records: number; at: number; which?: string }>();
  /** Those records: the run made the posts that say what it wrote of them. */
  readonly made = new PostsMade();

  constructor(
    private readonly conn: Connection,
    private readonly options: UpdatesOptions,
  ) {}

  private follows(objectApiName: string): Promise<boolean> {
    const answer =
      this.followed.get(objectApiName) ??
      // An object whose describe is refused is written as it was before.
      this.options.follows(objectApiName).catch(() => false);
    this.followed.set(objectApiName, answer);
    return answer;
  }

  /** Whether `rows` would go with no post, or some of them: of an object the org follows, those the SOAP API carries. */
  async takes(
    objectApiName: string,
    rows: readonly Row[],
    externalIdField?: string,
  ): Promise<boolean> {
    return (
      rows.length > 0 &&
      !this.byRest.has(objectApiName) &&
      (await this.follows(objectApiName)) &&
      rows.some((row) => fitsSoap(objectApiName, [asJsonWrites(row)], externalIdField))
    );
  }

  /**
   * Update `rows` of an object: the org's answer, one entry per row, in their order.
   *
   * Held to a date, a call goes through REST, posts and all. When the date is
   * for some fields alone, those go so, and the others after them, with no
   * post, on the records it was not refused for: two calls, so that what says
   * who a person is stays out of the feed. Whether they can go so is asked of
   * the others alone: a text held to the date may hold what XML does not carry.
   */
  async update(
    objectApiName: string,
    rows: readonly Row[],
    held?: HeldUpdate,
  ): Promise<UpdateSaved[]> {
    const rest = async (some: readonly Row[]): Promise<UpdateSaved[]> =>
      answersOf(
        await this.conn.sobject(objectApiName).update([...some] as Array<Row & { Id: string }>, {
          headers: {
            ...(this.options.headers?.() ?? recordWriteHeaders()),
            ...conditionHeaders(held?.condition),
          },
        }),
      );
    if (held === undefined) return this.write(objectApiName, rows, {}, rest);
    const { fields } = held;
    const part = (row: Row, of: (field: string) => boolean): Row =>
      Object.fromEntries(Object.entries(row).filter(([field]) => field === 'Id' || of(field)));
    const others = rows.map((row) => part(row, (field) => fields?.has(field) === false));
    if (fields === undefined || !(await this.takes(objectApiName, others))) {
      return this.withPosts(objectApiName, rows, 'held', rest);
    }
    const texts = rows.map((row) => part(row, (field) => fields.has(field)));
    const holding = (some: readonly Row[], at: number): boolean => Object.keys(some[at]).length > 1;
    const places = rows.map((_, at) => at);
    const answers = new Map<number, UpdateSaved>();
    const send = async (at: number[], call: () => Promise<UpdateSaved[]>): Promise<void> => {
      if (at.length === 0) return;
      const answered = await call();
      at.forEach((place, k) => answers.set(place, answered[k]));
    };
    const first = places.filter((at) => holding(texts, at));
    await send(first, () =>
      this.withPosts(
        objectApiName,
        first.map((at) => texts[at]),
        'held',
        rest,
      ),
    );
    const then = places.filter((at) => {
      const answer = answers.get(at);
      return answer === undefined || (answer.success && holding(others, at));
    });
    const half = then.filter((at) => answers.has(at)).map((at) => String(rows[at].Id));
    if (half.length > 0) held.written?.(half);
    const left = then.map((at) => others[at]);
    await send(then, () => {
      const call = async (): Promise<UpdateSaved[]> => {
        if (first.length > 0) await tellOneMoreSend();
        return this.update(objectApiName, left);
      };
      return half.length > 0 ? orRefused(left, call) : call();
    });
    return places.flatMap((at) => answers.get(at) ?? []);
  }

  /** Upsert `rows` of an object by `externalIdField`: the org's answer, one entry per row, in their order. */
  async upsert(
    objectApiName: string,
    externalIdField: string,
    rows: readonly Row[],
  ): Promise<UpdateSaved[]> {
    return this.write(objectApiName, rows, { externalIdField }, async (some) =>
      answersOf(
        await this.conn
          .sobject(objectApiName)
          .upsert(withZeroKeysTaken([...some], externalIdField), externalIdField, {
            headers: this.options.headers?.() ?? recordWriteHeaders(),
          }),
      ),
    );
  }

  private headers(): Record<string, string> {
    return this.options.headers?.() ?? recordWriteHeaders();
  }

  /**
   * Send `rows` through the SOAP API: an update again while the network breaks
   * it, as the connection does of one through REST (`sentAgain.ts`), and
   * looking first at what became of its records since; an upsert once.
   */
  private async bySoap(
    objectApiName: string,
    rows: readonly Row[],
    shape: CallShape,
  ): Promise<UpdateSaved[]> {
    const send = async (some: readonly Row[]): Promise<UpdateSaved[]> => {
      const answers = await updateBySoap(this.conn, objectApiName, some, shape);
      this.resends.answered();
      return answers;
    };
    if (shape.externalIdField !== undefined) return send(rows);
    return this.resends.through(async (before) => {
      if (!before.went) return send(rows);
      return [
        ...(await updatedSince(this.conn, objectApiName, rows, before, send)),
      ] as UpdateSaved[];
    });
  }

  /** {@link bySoap}, a call refused for a reason of the moment sent again after a wait. */
  private async bySoapOnceItPasses(
    objectApiName: string,
    rows: readonly Row[],
    shape: CallShape,
    stopped: () => boolean,
  ): Promise<UpdateSaved[]> {
    for (let resends = 0; ; resends++) {
      try {
        const answers = await this.bySoap(objectApiName, rows, shape);
        this.busy = false;
        this.refusedInARow.delete(objectApiName);
        return answers;
      } catch (err: unknown) {
        const passes = whatTheWriteLeft(err) === 'not-written' && soapRefusalOf(err) === 'passes';
        if (!passes || this.busy || resends >= RESENDS_OF_A_BROKEN_CALL) {
          this.busy ||= passes;
          throw err;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, BACKOFF.calculateDelay(resends));
        });
        if (stopped()) throw err;
        await tellOneMoreSend().catch(() => {
          throw err;
        });
      }
    }
  }

  /**
   * Send `rows` through REST, and say of an object the org follows how many
   * were written so, and why: once, then each time they are twice as many.
   * Nothing is said until a post of a field sent is found: looked for in the
   * first call, then each time they are ten times as many.
   */
  private async withPosts(
    objectApiName: string,
    rows: readonly Row[],
    why: PostMadeFor,
    byRest: (rows: readonly Row[]) => Promise<UpdateSaved[]>,
    refusal?: string,
  ): Promise<UpdateSaved[]> {
    const answers = await byRest(rows);
    const saved = answers.filter(({ success }) => success).length;
    if (saved === 0 || !(await this.follows(objectApiName))) return answers;
    const ids: string[] = [];
    const fields = new Set<string>();
    answers.forEach(({ id, success, created }, at) => {
      const of = id ?? rows[at]?.Id;
      // A record an upsert created had no value before: its posts say none.
      if (!success || created === true || typeof of !== 'string') return;
      const sent = Object.keys(rows[at] ?? {}).filter((field) => field !== 'Id');
      this.made.note(objectApiName, of, sent, why);
      ids.push(of);
      for (const field of sent) fields.add(field);
    });
    const key = `${why} ${objectApiName}`;
    const posted = this.posted.get(key) ?? { records: 0, at: 0 };
    this.posted.set(key, posted);
    posted.records += saved;
    const said = posted.which !== undefined;
    // An object the SOAP API takes no call of was said to go so from then on.
    const known = why === 'refused' && refusal === undefined;
    if (known || posted.records < (said ? 2 : 10) * posted.at) return answers;
    posted.at = posted.records;
    posted.which ??= await this.fieldsPosted(objectApiName, ids, [...fields]);
    if (posted.which === undefined) return answers;
    this.options.log(
      `[WARN] ${posted.records} record(s) of ${objectApiName} ${said ? 'so far ' : ''}` +
        'updated through REST, which makes a post in their feed of each followed field it ' +
        `changes${posted.which}: ${why === 'refused' ? refusal : POSTED_FOR[why]}.`,
    );
    return answers;
  }

  /** What the log says between brackets of the fields a save made posts of; undefined when it made none. */
  private async fieldsPosted(
    objectApiName: string,
    ids: readonly string[],
    fields: readonly string[],
  ): Promise<string | undefined> {
    const { postedOf } = this.options;
    if (postedOf === undefined) return '';
    try {
      const posted = ids.length > 0 ? await postedOf(objectApiName, ids, fields) : [];
      return posted.length > 0 ? ` (${posted.join(', ')})` : undefined;
    } catch (err: unknown) {
      return ` (which ones it follows was not read: ${extractErrorMessage(err)})`;
    }
  }

  /**
   * Take note of a call the SOAP API refused whole, and whether the next ones
   * of the object go to it: what the log is to say of its records, or nothing
   * when it takes none of them. The words of the org may quote a value of the
   * call: only a refusal that is of no call in particular is logged with them.
   */
  private refusedWhole(objectApiName: string, err: unknown): string | undefined {
    const says = soapRefusalOf(err);
    const inARow = (this.refusedInARow.get(objectApiName) ?? 0) + 1;
    if (says === 'untold') this.refusedInARow.set(objectApiName, inARow);
    if (says === 'lasts' || (says === 'untold' && inARow >= REFUSED_FOR_GOOD)) {
      this.byRest.add(objectApiName);
      const why = says === 'lasts' ? extractErrorMessage(err) : `${inARow} in a row`;
      this.options.log(
        `[WARN] the updates of ${objectApiName} go through REST, which makes a post in the feed of ` +
          `its records of each followed field it changes: the SOAP API refused them (${why})`,
      );
      return undefined;
    }
    return `the SOAP API refused their call (${codeOfRefusal(err)}), and is asked again of the next`;
  }

  /** Send with no post the `rows` that can go so, and the others through `byRest`. */
  private async write(
    objectApiName: string,
    given: readonly Row[],
    key: Pick<CallShape, 'externalIdField'>,
    byRest: (rows: readonly Row[]) => Promise<UpdateSaved[]>,
  ): Promise<UpdateSaved[]> {
    if (!(await this.follows(objectApiName))) return byRest(given);
    if (this.byRest.has(objectApiName)) {
      return this.withPosts(objectApiName, given, 'refused', byRest);
    }
    const fields = await this.options.fieldsOf?.(objectApiName).catch(() => undefined);
    const shape: CallShape = {
      ...key,
      ...(fields ? { fields } : {}),
      // As the call through REST asks it.
      assigns: this.headers()[AUTO_ASSIGN_HEADER] === 'TRUE',
    };
    const rows = given.map(asJsonWrites);
    const fits = rows.map((row) => fitsSoap(objectApiName, [row], key.externalIdField, fields));
    const others = rows.filter((_, at) => !fits[at]);
    if (others.length === rows.length) {
      return this.withPosts(objectApiName, rows, 'character', byRest);
    }
    const [call, ...more] = callsOf(
      objectApiName,
      rows.filter((_, at) => fits[at]),
      fields,
    );
    const answers = await this.withNoPost(objectApiName, call, shape, byRest);
    for (const part of more) {
      const said = await orRefused(part, async () => {
        await tellOneMoreSend();
        return this.withNoPost(objectApiName, part, shape, byRest);
      });
      answers.push(...said);
    }
    const first = answers.values();
    const then = (
      others.length === 0
        ? []
        : await orRefused(others, async () => {
            await tellOneMoreSend();
            return this.withPosts(objectApiName, others, 'character', byRest);
          })
    ).values();
    return fits.flatMap((fit) => (fit ? first : then).next().value ?? []);
  }

  /** Send `rows`, all of which the SOAP API carries, with no post; through `byRest` when it refuses them. */
  private async withNoPost(
    objectApiName: string,
    rows: readonly Row[],
    shape: CallShape,
    byRest: (rows: readonly Row[]) => Promise<UpdateSaved[]>,
  ): Promise<UpdateSaved[]> {
    const lookedFor = new RowsHeld(this.conn, objectApiName, rows, shape);
    const leftOut = await lookedFor.emptiedInVain();
    const sent = rows.map((row, at) => without(row, leftOut.get(at) ?? []));
    const stopped = stoppedFromNow();
    let answers: UpdateSaved[];
    try {
      answers = await this.bySoapOnceItPasses(objectApiName, sent, shape, stopped);
    } catch (err: unknown) {
      // Anything but a call refused whole ends as it does through REST; nor is
      // more sent once the run was stopped: a resume takes these rows up.
      if (whatTheWriteLeft(err) !== 'not-written' || stopped()) throw err;
      await tellOneMoreSend().catch(() => {
        throw err;
      });
      const refusal = this.refusedWhole(objectApiName, err);
      return this.withPosts(objectApiName, rows, 'refused', byRest, refusal);
    }
    await this.emptiesPutRight(objectApiName, { rows, sent, leftOut, lookedFor }, shape, answers);
    const ruled = answers.flatMap((answer, at) =>
      !answer.success && answer.errors.some((e) => e.statusCode === DUPLICATES_DETECTED)
        ? [at]
        : [],
    );
    if (ruled.length === 0) return answers;
    // Refused again, they are answered with the record the rule matched.
    await answeredAgain(answers, ruled, () =>
      this.withPosts(
        objectApiName,
        ruled.map((at) => rows[at]),
        'duplicate',
        byRest,
      ),
    );
    return answers;
  }

  /**
   * Send again the rows of an upsert whose empty fields went the wrong way: a
   * record found under its key after all is sent the fields it was to have
   * emptied, and a row refused for a field it empties goes without it, unless
   * the org holds its record, which keeps its refusal. The log says how many
   * records written keep what they had in such a field, and why.
   */
  private async emptiesPutRight(
    objectApiName: string,
    of: {
      rows: readonly Row[];
      sent: readonly Row[];
      leftOut: ReadonlyMap<number, string[]>;
      lookedFor: RowsHeld;
    },
    shape: CallShape,
    answers: UpdateSaved[],
  ): Promise<void> {
    if (shape.externalIdField === undefined || shape.externalIdField === 'Id') return;
    const again = new Map<number, string[]>();
    const refused = new Map<number, string[]>();
    answers.forEach(({ success, created, errors }, at) => {
      if (success) {
        if (created === false && of.leftOut.has(at)) again.set(at, []);
        return;
      }
      const fields = refusedEmpty(of.sent[at], errors);
      if (fields.length > 0) refused.set(at, fields);
    });
    for (const [at, held] of await of.lookedFor.at([...refused.keys()])) {
      const vain = emptiedInVain(of.rows[at], shape.fields);
      if (held !== true) again.set(at, [...new Set([...(refused.get(at) ?? []), ...vain])]);
    }
    if (again.size === 0) return;
    const rows = [...again].map(([at, left]) => without(of.rows[at], left));
    const places = [...again.keys()];
    const refusal = await answeredAgain(answers, places, () =>
      this.bySoap(objectApiName, rows, shape),
    );
    const kept = [...again].flatMap(([at, left]) => {
      if (!answers[at].success || answers[at].created === true) return [];
      // Not sent again, a record found after all is as the first call left it.
      const fields = refusal === undefined ? left : (of.leftOut.get(at) ?? []);
      return fields.length > 0 ? [fields] : [];
    });
    if (kept.length === 0) return;
    const names = [...new Set(kept.flat())].join(', ');
    this.options.log(
      `[WARN] ${kept.length} record(s) of ${objectApiName} updated but for ${names}, which ` +
        (refusal === undefined
          ? 'the org does not let be empty'
          : `a second call was to empty and did not (${refusal})`) +
        ': they keep the value they had there.',
    );
  }
}
