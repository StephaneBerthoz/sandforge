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
 * with the same rules asked — duplicate rules waived, no assignment rule —,
 * and their answer is given in the shape REST gives it.
 *
 * What cannot go that way goes through REST, as every update went before, and
 * leaves its posts, which the run then counts, or deletes when asked to: an
 * object the org does not follow (nothing to keep out), a row that holds a
 * character XML does not carry or a record named by a key, and an object
 * whose first call the SOAP API refused whole — a session of a kind it does
 * not take, an org that closed it.
 */

import type { Connection, Schema } from 'jsforce';
import * as z from 'zod';
import { recordWriteHeaders } from '@sandforge/shared';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { conditionHeaders, type WriteCondition } from '../common/updateUnlessChanged.js';

type Row = Record<string, unknown>;

/** What the org answered of one row, as REST says it. */
export interface UpdateSaved {
  id?: string | null;
  success: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** The code of an update whose answer could not be read: it may have written any of its rows. */
export const ANSWER_NOT_READ = 'ANSWER_NOT_READ';

/** An API name, as it goes into a tag. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What XML 1.0 does not carry, escaped or not. */
// eslint-disable-next-line no-control-regex
const NOT_IN_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u;

/** `value` as the text of a tag; a carriage return, which a reader of XML would drop, by its number. */
function escaped(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;');
}

/** Whether a value goes into a tag as it is: a text, a number, a yes or no, or nothing. */
function carried(value: unknown): boolean {
  if (typeof value === 'string') return !NOT_IN_XML.test(value);
  return value === null || ['number', 'boolean', 'undefined'].includes(typeof value);
}

/** Whether every row can go through the SOAP API: fields by name, values it carries. */
export function fitsSoap(objectApiName: string, rows: readonly Row[]): boolean {
  return (
    API_NAME.test(objectApiName) &&
    rows.every(
      (row) =>
        typeof row.Id === 'string' &&
        Object.entries(row).every(([field, value]) => API_NAME.test(field) && carried(value)),
    )
  );
}

/**
 * The call that updates `rows`, the feeds left out. A field emptied is named
 * apart (`fieldsToNull`), before the record's Id, as the API reads it: an empty
 * tag would leave the field as it was.
 */
export function updateEnvelope(
  objectApiName: string,
  rows: readonly Row[],
  session: { accessToken: string; client?: string },
): string {
  const records = rows.map((row) => {
    const given = Object.entries(row).filter(([f, value]) => f !== 'Id' && value !== undefined);
    const emptied = given.filter(([, value]) => value === null || value === '');
    const written = given.filter(([, value]) => value !== null && value !== '');
    return (
      `<m:sObjects><s:type>${objectApiName}</s:type>` +
      emptied.map(([field]) => `<s:fieldsToNull>${field}</s:fieldsToNull>`).join('') +
      `<s:Id>${escaped(String(row.Id))}</s:Id>` +
      written
        .map(([field, value]) => `<s:${field}>${escaped(String(value))}</s:${field}>`)
        .join('') +
      '</m:sObjects>'
    );
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"' +
    ' xmlns:m="urn:partner.soap.sforce.com" xmlns:s="urn:sobject.partner.soap.sforce.com">' +
    '<soapenv:Header>' +
    `<m:SessionHeader><m:sessionId>${escaped(session.accessToken)}</m:sessionId></m:SessionHeader>` +
    (session.client !== undefined
      ? `<m:CallOptions><m:client>${escaped(session.client)}</m:client></m:CallOptions>`
      : '') +
    '<m:DisableFeedTrackingHeader><m:disableFeedTracking>true</m:disableFeedTracking>' +
    '</m:DisableFeedTrackingHeader>' +
    '<m:DuplicateRuleHeader><m:allowSave>true</m:allowSave>' +
    '<m:includeRecordDetails>false</m:includeRecordDetails>' +
    '<m:runAsCurrentUser>false</m:runAsCurrentUser></m:DuplicateRuleHeader>' +
    `</soapenv:Header><soapenv:Body><m:update>${records.join('')}</m:update></soapenv:Body>` +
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
          errors: several(
            z.object({ statusCode: textOf, message: textOf, fields: several(z.string()) }).loose(),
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
  return parsed.data.result.map(({ id, success, errors }) => ({
    id: typeof id === 'string' ? id : null,
    success: success === 'true',
    errors: errors.map(({ statusCode, message, fields }) => ({ statusCode, message, fields })),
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
): Promise<UpdateSaved[]> {
  // The boundary the extension keeps jsforce behind, imported from this directory by that name.
  const { SOAP } = await import('./jsforceEntry.js');
  /** The client the connection names itself as, with every call. */
  const client = (conn as { _callOptions?: { client?: unknown } })._callOptions?.client;
  const endpoint = new (class extends SOAP<Schema> {
    /** Written as it is sent: the session refreshed since is the one named. */
    override _createEnvelope(): string {
      return updateEnvelope(objectApiName, rows, {
        accessToken: conn.accessToken ?? '',
        ...(typeof client === 'string' ? { client } : {}),
      });
    }
  })(conn, { endpointUrl: `${conn.instanceUrl}/services/Soap/u/${conn.version}` });
  try {
    return savedOf(await endpoint.invoke('update', {}), rows.length);
  } catch (err: unknown) {
    throw asRestSays(err);
  }
}

/** What an update asks to know, and where it says what it could not do. */
export interface UpdatesOptions {
  /** Whether the org follows an object in the feed of its records: asked once per object. */
  follows: (objectApiName: string) => Promise<boolean>;
  log: (line: string) => void;
}

/**
 * The updates of a run over one connection, the feeds left out wherever they
 * can be: two hundred rows a call at most, answered row by row.
 */
export class UpdatesWithoutPost {
  private readonly followed = new Map<string, Promise<boolean>>();
  /** The objects the SOAP API refused a call of. */
  private readonly byRest = new Set<string>();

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

  /**
   * Update `rows` of an object: the org's answer, one entry per row, in their order.
   *
   * @param condition - What the call is held to (`updateUnlessChanged`): the
   *   REST API alone takes it, so a call held to one goes through it.
   */
  async update(
    objectApiName: string,
    rows: readonly Row[],
    condition?: WriteCondition,
  ): Promise<UpdateSaved[]> {
    if (
      condition === undefined &&
      rows.length > 0 &&
      !this.byRest.has(objectApiName) &&
      (await this.follows(objectApiName)) &&
      fitsSoap(objectApiName, rows)
    ) {
      try {
        return await updateBySoap(this.conn, objectApiName, rows);
      } catch (err: unknown) {
        // Anything but a call refused whole ends as it does through REST.
        if (whatTheWriteLeft(err) !== 'not-written') throw err;
        this.byRest.add(objectApiName);
        this.options.log(
          `[WARN] the updates of ${objectApiName} go through REST, and make posts in the feed of ` +
            `its records: the SOAP API refused them (${extractErrorMessage(err)})`,
        );
      }
    }
    const answered: unknown = await this.conn
      .sobject(objectApiName)
      .update([...rows] as Array<Row & { Id: string }>, {
        headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
      });
    return (Array.isArray(answered) ? answered : [answered]) as UpdateSaved[];
  }
}
