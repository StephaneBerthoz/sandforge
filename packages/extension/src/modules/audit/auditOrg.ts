/**
 * How the audits read an org: GET requests, and the Metadata API's
 * `readMetadata` and `listMetadata`, each counted, each waited for a bounded
 * time, a SOQL or Tooling query followed page by page up to a bound it says
 * it reached.
 *
 * An audit reads and writes nothing in the org: nothing here sends anything
 * but a GET, a `readMetadata` or a `listMetadata`, which read. What it costs
 * is what the org counts against its daily API requests, and the audit says
 * it: every request sent through {@link AuditOrg} is counted, a refused or
 * unanswered one included, since the org counted it.
 *
 * Through the same transport as the target's limits (`LimitsTransport`), so
 * the audits load no client library of their own: the connection that
 * reaches the org gives its `readMetadata` and its `listMetadata`
 * ({@link auditTransportOf}).
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { TimeoutError, TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { isTooling, TOOLING_REQUEST_WEIGHT } from '../../core/precheck/orgKindLive.js';

/** The part of a connection the audits need: a GET, answered with the body. */
export interface AuditTransport {
  request(request: { method: 'GET'; url: string }): Promise<unknown>;
  /**
   * The Metadata API's `readMetadata` of `fullNames`, ten at most, answered
   * as jsforce answers it: a record per name in the order asked, one without
   * a `fullName` for a name the org does not hold, the record alone for one
   * name. Absent from a transport that reaches no Metadata API: what only it
   * reads is then said not read.
   */
  readMetadata?(type: string, fullNames: string[]): Promise<unknown>;
  /**
   * The Metadata API's `listMetadata` of one type: a file property per
   * component the org holds (`fullName`, `id`), as jsforce answers it.
   * Absent from a transport that reaches no Metadata API.
   */
  listMetadata?(type: string): Promise<unknown>;
}

/** The names one `readMetadata` call takes: the Metadata API's own bound. */
export const METADATA_NAMES_PER_CALL = 10;

/**
 * The transport of a connection to the org: its GETs, and its Metadata API's
 * `readMetadata` and `listMetadata`, which read and write nothing; none for a
 * connection that has no Metadata API.
 */
export function auditTransportOf(
  conn: Pick<Connection, 'request'> & {
    metadata?: Partial<Pick<Connection['metadata'], 'read' | 'list'>>;
  },
): AuditTransport {
  const metadata = conn.metadata;
  const read = metadata?.read?.bind(metadata);
  const list = metadata?.list?.bind(metadata);
  return {
    request: (request) => conn.request(request),
    ...(typeof read === 'function'
      ? {
          readMetadata: (type: string, fullNames: string[]) =>
            read(type as Parameters<Connection['metadata']['read']>[0], fullNames),
        }
      : {}),
    ...(typeof list === 'function' ? { listMetadata: (type: string) => list({ type }) } : {}),
  };
}

/** How long an audit waits for each answer, as the target's limits are waited for. */
export const AUDIT_TIMEOUT_MS = 30_000;

/** The most pages one query of an audit follows: 10,000 rows at the org's page of 2,000. */
export const AUDIT_MAX_PAGES = 5;

/** The longest reason an audit gives for what it could not read. */
const REASON_CHARS = 300;

/** One page of a query, as the REST API answers it. */
const pageSchema = z
  .object({
    records: z.array(z.record(z.string(), z.unknown())),
    done: z.boolean(),
    nextRecordsUrl: z.string().optional(),
  })
  .loose();

/** The rows of a query, and whether the page bound cut it short. */
export interface AuditRows {
  records: Array<Record<string, unknown>>;
  /** More rows were there than the pages read: the read says so, never takes them for all. */
  truncated: boolean;
}

/**
 * Why a request got no answer, in the org's words, the wait's or the
 * network's, on one line and bounded: a reason, never a value the org holds.
 * A call that was cut or never reached the org was refused by nobody.
 */
export function unreadReasonOf(err: unknown, timeoutMs: number = AUDIT_TIMEOUT_MS): string {
  const network = networkFailureOf(err);
  const words =
    err instanceof TimeoutError
      ? `the org did not answer within ${Math.round(timeoutMs / 1000)} s`
      : network === undefined
        ? `the org refused it: ${extractErrorMessage(err)}`
        : `the org could not be reached (${network})`;
  const line = words.replace(/\s+/g, ' ').trim();
  return line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS - 1)}…` : line;
}

/** The org as the audits read it: every request counted. */
export class AuditOrg {
  private sent = 0;
  private readonly timeoutMs: number;

  constructor(
    private readonly transport: AuditTransport,
    options: { timeoutMs?: number } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? AUDIT_TIMEOUT_MS;
  }

  /** The requests sent so far, those refused or unanswered included, as the org counts them: a Tooling one twice. */
  get requests(): number {
    return this.sent;
  }

  /** How long each answer is waited for. */
  get timeout(): number {
    return this.timeoutMs;
  }

  /** One GET, counted, waited for {@link timeout} at most. */
  async get(url: string): Promise<unknown> {
    this.sent += isTooling(url.split('?')[0] ?? url) ? TOOLING_REQUEST_WEIGHT : 1;
    return new TimeoutManager(this.timeoutMs).withTimeout('env:audit', () =>
      this.transport.request({ method: 'GET', url }),
    );
  }

  /** Whether the transport reaches the Metadata API: without it, {@link readMetadata} throws. */
  get readsMetadata(): boolean {
    return this.transport.readMetadata !== undefined;
  }

  /**
   * One `readMetadata` of {@link METADATA_NAMES_PER_CALL} names at most,
   * counted, waited for {@link timeout} at most: the records answered, in a
   * list whatever their number. Throws what the org answered, or that the
   * transport reaches no Metadata API.
   */
  async readMetadata(
    type: string,
    fullNames: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    const read = this.transport.readMetadata?.bind(this.transport);
    if (read === undefined) throw new Error('the Metadata API is not reached from here');
    if (fullNames.length > METADATA_NAMES_PER_CALL) {
      throw new Error(`readMetadata takes ${METADATA_NAMES_PER_CALL} names at most`);
    }
    this.sent++;
    const answer = await new TimeoutManager(this.timeoutMs).withTimeout('env:audit', () =>
      read(type, [...fullNames]),
    );
    return (Array.isArray(answer) ? answer : [answer]).filter(
      (one): one is Record<string, unknown> => typeof one === 'object' && one !== null,
    );
  }

  /** Whether the transport lists metadata: without it, {@link listMetadata} throws. */
  get listsMetadata(): boolean {
    return this.transport.listMetadata !== undefined;
  }

  /**
   * One `listMetadata` of `type`, counted, waited for {@link timeout} at
   * most: the file properties of each component the org holds of it, in a
   * list whatever their number. Throws what the org answered, or that the
   * transport reaches no Metadata API.
   */
  async listMetadata(type: string): Promise<Array<Record<string, unknown>>> {
    const list = this.transport.listMetadata?.bind(this.transport);
    if (list === undefined) throw new Error('the Metadata API is not reached from here');
    this.sent++;
    const answer = await new TimeoutManager(this.timeoutMs).withTimeout('env:audit', () =>
      list(type),
    );
    return (Array.isArray(answer) ? answer : [answer]).filter(
      (one): one is Record<string, unknown> => typeof one === 'object' && one !== null,
    );
  }

  /**
   * This org as a transport of its own, every request counted with the
   * others: the deliverability probe reads through it.
   */
  asTransport(): AuditTransport {
    return { request: (request) => this.get(request.url) };
  }

  /**
   * The rows of a SOQL query, or of a Tooling query, page by page up to
   * `maxPages`. Throws what the org answered, or a page the API never gives.
   */
  async query(
    soql: string,
    options: { tooling?: boolean; maxPages?: number } = {},
  ): Promise<AuditRows> {
    const maxPages = options.maxPages ?? AUDIT_MAX_PAGES;
    const path = options.tooling === true ? '/tooling/query' : '/query';
    let page = pageOf(await this.get(`${path}?q=${encodeURIComponent(soql)}`));
    const records = [...page.records];
    let pages = 1;
    while (!page.done && page.nextRecordsUrl !== undefined && pages < maxPages) {
      // A locator is followed only on the API's own path: never another host.
      if (!page.nextRecordsUrl.startsWith('/services/data/')) break;
      page = pageOf(await this.get(page.nextRecordsUrl));
      records.push(...page.records);
      pages++;
    }
    return { records, truncated: !page.done };
  }
}

/** A page as the API answers one, or the error of an answer it never gives. */
function pageOf(answer: unknown): z.infer<typeof pageSchema> {
  const parsed = pageSchema.safeParse(answer);
  if (!parsed.success) throw new Error('its answer is not one a query gives');
  return parsed.data;
}

/**
 * A field of a row, whatever the case the query named it in: the API answers
 * with the field's own name, `Endpoint__c` for an `endpoint__c` asked.
 */
export function fieldOf(row: Readonly<Record<string, unknown>>, name: string): unknown {
  if (name in row) return row[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === lower) return row[key];
  }
  return undefined;
}

/** A field of a row as text, or undefined when it is empty or not text. */
export function textOf(row: Readonly<Record<string, unknown>>, name: string): string | undefined {
  const value = fieldOf(row, name);
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** A field of a row as a boolean, or undefined when it is not one. */
export function booleanOf(
  row: Readonly<Record<string, unknown>>,
  name: string,
): boolean | undefined {
  const value = fieldOf(row, name);
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * An instant the API gives, `2026-11-21T06:00:00.000+0000`, as an ISO
 * instant in UTC; undefined for one that does not read.
 */
export function instantOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const at = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}
