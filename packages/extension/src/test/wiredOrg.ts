/**
 * Orgs of rows (`SlicedOrg`) answered over the wire: at the transport of
 * jsforce, where every request of every connection ends up, whoever made it.
 *
 * A fake connection counts what goes through it, and a command that opens
 * five of them, checks one, or runs `sf` first sends requests no fake
 * connection sees. Asked for 40 requests at most, a masking said it had sent
 * 35 of them and the org had received 79. Here the process under test loads
 * its org through a fake `sf` ({@link fakeSf}), makes its own connections,
 * and what reached the org is counted from what it received
 * ({@link WiredOrg.counted}), as Salesforce counts it: a Tooling request
 * twice, a composite batch as many as it holds, the identity URL on the login
 * host not at all, each `sf` command once.
 *
 * What it answers beside the rows: who the session is, the Organization
 * record, `/limits`, the lists of what an org runs — nothing but the rules
 * and rows it is told of —, a line of anonymous Apex that sends no email, and
 * the clock over SOAP. An address it does not know is refused `NOT_FOUND`.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type { Transport } from 'jsforce/lib/transport';

import { conditionSent } from './memoryRemovalOrg.js';
import { asOneOrg, type SlicedOrg } from './slicedOrg.js';
import { noFieldClassified } from './noFieldClassified.js';

/** The instance a wired org answers on. */
export const WIRED_INSTANCE = 'https://example.my.salesforce.com';
const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const identityUrlOf = (orgId: string): string =>
  `https://test.salesforce.com/id/${orgId}/${USER_ID}`;

/** An org by its alias of `sf`: where it answers, and its own id. */
export interface WiredAddress {
  instanceUrl: string;
  orgId: string;
}

/** Where a wired org answers when it is told nothing. */
const WIRED_ADDRESS: WiredAddress = { instanceUrl: WIRED_INSTANCE, orgId: ORG_ID };

/** One request as it reached the org. */
export interface WiredRequest {
  method: string;
  /** Its path from the version's root, its query left out: `/query`, `/sobjects/Contact/describe`. */
  path: string;
  /** The statement it asks, of a read; the body it sends, of another. */
  what?: string;
  /** What the org counts it. */
  cost: number;
}

/** What a request holds that the org reads. */
interface Sent {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** What the org runs beside its rows. */
export interface WiredOrgOptions {
  /** Where it answers, and its own id, where a test reads two. */
  address?: WiredAddress;
  /** The objects that have an active duplicate rule. */
  duplicateRules?: readonly string[];
  /** Whether it is a sandbox, as its record says it. */
  sandbox?: boolean;
  /** The rows other objects answer a statement with, by the object it reads. */
  rowsOf?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
  /** What an object it holds no rows of says of itself, or one it does beside what its rows say. */
  describes?: Readonly<Record<string, Record<string, unknown>>>;
  /** Called with each request before the org answers it. */
  before?: (request: WiredRequest) => void;
}

/**
 * The `sf` CLI as `child_process` runs it, for a `vi.mock` of that module:
 * `org display` names the instance and hides the token, `org auth
 * show-access-token` gives one. Each asks the org once.
 *
 * @param addresses - Where each alias answers; any other answers on {@link WIRED_INSTANCE}.
 */
export function fakeSf(addresses: Readonly<Record<string, WiredAddress>> = {}): {
  ran: string[];
  module: Record<string, unknown>;
} {
  const ran: string[] = [];
  const answerOf = (command: string): string => {
    ran.push(command);
    const alias = /--target-org "?([\w.@-]+)/.exec(command)?.[1] ?? '';
    const { instanceUrl, orgId } = addresses[alias] ?? WIRED_ADDRESS;
    return JSON.stringify({
      result: command.includes('show-access-token')
        ? { accessToken: 'live-session-token' }
        : { id: orgId, instanceUrl, username: 'user@example.com' },
    });
  };
  type Done = (err: Error | null, stdout: string, stderr: string) => void;
  const run = (command: string, done: Done): { pid: number } => {
    const stdout = answerOf(command);
    queueMicrotask(() => done(null, stdout, ''));
    return { pid: 4242 };
  };
  return {
    ran,
    module: {
      execFile: (_file: string, args: readonly string[], _options: unknown, done: Done) =>
        run(args.join(' '), done),
      exec: (command: string, _options: unknown, done: Done) => run(command, done),
    },
  };
}

/** A read's answer of rows, whole. */
const rows = (records: ReadonlyArray<Record<string, unknown>>) => ({
  totalSize: records.length,
  done: true,
  records,
});

/** The answer of the SOAP API to `method`, its results inside. */
function envelopeOf(method: string, results: string): Record<string, unknown> {
  return {
    statusCode: 200,
    headers: { 'content-type': 'text/xml;charset=UTF-8' },
    body:
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
      `<soapenv:Body><${method}Response>${results}</${method}Response></soapenv:Body>` +
      '</soapenv:Envelope>',
  };
}

/** What the org counts a request: see the module's comment. */
function costOf({ url, body }: Sent, instanceUrl: string): number {
  const { host, pathname } = new URL(url);
  if (host !== new URL(instanceUrl).host) return 0;
  if (/\/services\/data\/v[\d.]+\/tooling\//.test(pathname)) return 2;
  if (/\/composite\/batch\/?$/.test(pathname)) {
    return (JSON.parse(String(body)) as { batchRequests: unknown[] }).batchRequests.length;
  }
  return 1;
}

/** See the module's comment. */
export class WiredOrg {
  /** Every request that reached the org, in order. */
  readonly received: WiredRequest[] = [];
  private readonly one: Record<string, (...args: unknown[]) => unknown>;
  private readonly address: WiredAddress;

  /**
   * @param orgs - The objects whose rows it holds, one each.
   * @param options - What it runs beside them; read at each request.
   */
  constructor(
    private readonly orgs: readonly SlicedOrg[],
    readonly options: WiredOrgOptions = {},
  ) {
    this.one = asOneOrg(orgs) as typeof this.one;
    this.address = options.address ?? WIRED_ADDRESS;
  }

  /** What the org counts of the requests received from `from` on. */
  counted(from = 0): number {
    return this.received.slice(from).reduce((sum, { cost }) => sum + cost, 0);
  }

  /**
   * Answer every connection of the process, whoever makes it, until `vi.restoreAllMocks`.
   *
   * @param transport - See {@link answerTogether}.
   */
  answerAll(transport: typeof Transport): void {
    answerTogether(transport, [this]);
  }

  /** Whether a request is for this org: to its instance, or to the login host for who its session is. */
  isFor(url: string): boolean {
    return url.startsWith(`${this.address.instanceUrl}/`) || url.includes(this.address.orgId);
  }

  /** The answer of the one of `orgs` a request is for. */
  static answerOf(orgs: readonly WiredOrg[], sent: Sent): Promise<Record<string, unknown>> {
    const asked = orgs.find((org) => org.isFor(sent.url));
    if (!asked) throw new Error(`No org of the test answers on ${sent.url}`);
    return asked.answer(sent);
  }

  /** Receive a request, count it, and answer it. */
  async answer(sent: Sent): Promise<Record<string, unknown>> {
    const url = new URL(sent.url);
    const path = url.pathname.replace(/^\/services\/data\/v[\d.]+/, '');
    const soql = url.searchParams.get('q') ?? undefined;
    const what = soql ?? (typeof sent.body === 'string' ? sent.body : undefined);
    const request: WiredRequest = {
      method: sent.method,
      path,
      ...(what !== undefined ? { what } : {}),
      cost: costOf(sent, this.address.instanceUrl),
    };
    this.received.push(request);
    this.options.before?.(request);
    if (path.startsWith('/services/Soap/')) return this.soap(String(sent.body));
    const json = (statusCode: number, body: unknown) => ({
      statusCode,
      headers: { 'content-type': 'application/json;charset=UTF-8' },
      body: JSON.stringify(body),
    });
    try {
      return json(200, await this.rest(sent, path, soql));
    } catch (err: unknown) {
      const refused = err as { errorCode?: string; statusCode?: number; message: string };
      const { errorCode, message } = refused;
      if (errorCode === undefined) throw err;
      return json(refused.statusCode ?? 400, [
        { errorCode, message: message.replace(`${errorCode}: `, '') },
      ]);
    }
  }

  /** The calls of the SOAP API: its clock, who the session is, records brought back from the bin. */
  private async soap(body: string): Promise<Record<string, unknown>> {
    const calls = this.one.soap as unknown as Record<
      string,
      (ids?: string[]) => Promise<{ timestamp?: string } & Array<{ success: boolean; id: string }>>
    >;
    const ids = [...body.matchAll(/<ids>(\w+)<\/ids>/g)].map(([, id]) => id);
    if (/<getUserInfo/.test(body)) {
      const { orgId } = this.address;
      return envelopeOf(
        'getUserInfo',
        `<result><userId>${USER_ID}</userId><organizationId>${orgId}</organizationId></result>`,
      );
    }
    const method = /<getServerTimestamp/.test(body) ? 'getServerTimestamp' : 'undelete';
    const answer = await calls[method](ids);
    const results =
      method === 'undelete'
        ? answer
            .map(
              ({ id, success }) =>
                `<result><id>${id}</id><success>${String(success)}</success>${success ? '' : '<errors><message>entity is not in recycle bin</message><statusCode>UNDELETE_FAILED</statusCode></errors>'}</result>`,
            )
            .join('')
        : `<result><timestamp>${String(answer.timestamp)}</timestamp></result>`;
    return envelopeOf(method, results);
  }

  private async rest(sent: Sent, path: string, soql: string | undefined): Promise<unknown> {
    if (path === '' || path === '/') return { identity: identityUrlOf(this.address.orgId) };
    if (path.startsWith('/id/')) {
      const { orgId } = this.address;
      return { id: identityUrlOf(orgId), user_id: USER_ID, organization_id: orgId };
    }
    if (path === '/limits') {
      return {
        DailyApiRequests: { Max: 5_000_000, Remaining: 4_900_000 },
        SingleEmail: { Max: 5_000, Remaining: 5_000 },
        DailyWorkflowEmails: { Max: 100_000, Remaining: 100_000 },
      };
    }
    if (path === '/tooling/executeAnonymous') {
      return { compiled: true, success: true, line: -1, column: -1 };
    }
    if (/^\/(?:tooling\/)?query(?:All)?$/.test(path) && soql !== undefined) {
      return this.query(soql, path.startsWith('/queryAll'), sent.headers);
    }
    if (path.startsWith('/query/')) return this.one.queryMore(new URL(sent.url).pathname);
    if (path === '/sobjects') return this.global();
    if (path === '/composite/batch' || path === '/composite') return this.together(sent, path);
    const described = /^\/sobjects\/(\w+)\/describe$/.exec(path)?.[1];
    if (described !== undefined) return this.describe(described);
    if (path === '/composite/sobjects' && sent.method === 'PATCH') {
      const { records } = JSON.parse(String(sent.body)) as {
        records: Array<Record<string, unknown> & { attributes: { type: string } }>;
      };
      const type = records[0]?.attributes.type;
      const batch = records.map(({ attributes: _attributes, id, ...fields }) => ({
        ...fields,
        Id: fields.Id ?? id,
      }));
      const { update } = this.one.sobject(type) as {
        update: (
          batch: Array<Record<string, unknown>>,
          options: { headers?: Record<string, string> },
        ) => Promise<unknown>;
      };
      return update(batch, { headers: sent.headers });
    }
    // Of an object it holds no rows of, such as an object's field history. A
    // date a delete carries has the org fail it whole, as it did live.
    if (path === '/composite/sobjects' && sent.method === 'DELETE') {
      if (conditionSent(sent)) {
        throw Object.assign(new Error('An unexpected error occurred.'), {
          errorCode: 'UNKNOWN_EXCEPTION',
          statusCode: 500,
        });
      }
      const ids = new URL(sent.url).searchParams.get('ids')?.split(',') ?? [];
      return ids.map((id) => ({ id, success: true, errors: [] }));
    }
    throw Object.assign(new Error(`The requested resource does not exist: ${path}`), {
      errorCode: 'NOT_FOUND',
    });
  }

  /** The objects it holds rows of, as its global describe lists them. */
  private global(): unknown {
    const prefixOf = (org: SlicedOrg): string => String(org.rows[0]?.Id ?? '000').slice(0, 3);
    return {
      sobjects: this.orgs.map((org) => ({
        name: org.objectApiName,
        label: org.objectApiName,
        keyPrefix: prefixOf(org),
        custom: false,
        ...{ createable: true, updateable: true, queryable: true },
        ...{ deletable: true, undeletable: true },
      })),
    };
  }

  /** The answers of the reads a composite, or a batch of them, asks in one call. */
  private async together(sent: Sent, path: string): Promise<unknown> {
    const asked = JSON.parse(String(sent.body)) as {
      batchRequests?: Array<{ method: string; url: string }>;
      compositeRequest?: Array<{ method: string; url: string; referenceId: string }>;
    };
    const answers = [];
    for (const each of asked.batchRequests ?? asked.compositeRequest ?? []) {
      const url = new URL(
        /^\//.test(each.url) ? each.url : `/services/data/${each.url}`,
        this.address.instanceUrl,
      );
      const at = url.pathname.replace(/^\/services\/data\/v[\d.]+/, '');
      let statusCode = 200;
      let result: unknown;
      try {
        result = await this.rest(
          { method: each.method, url: url.href },
          at,
          url.searchParams.get('q') ?? undefined,
        );
      } catch (err: unknown) {
        const { errorCode = 'UNKNOWN_EXCEPTION', message } = err as Error & { errorCode?: string };
        statusCode = 400;
        result = [{ errorCode, message }];
      }
      const referenceId = 'referenceId' in each ? { referenceId: each.referenceId } : {};
      answers.push(
        path === '/composite'
          ? { body: result, httpHeaders: {}, httpStatusCode: statusCode, ...referenceId }
          : { statusCode, result },
      );
    }
    return path === '/composite'
      ? { compositeResponse: answers }
      : { hasErrors: answers.some((each) => each.statusCode !== 200), results: answers };
  }

  private async query(
    soql: string,
    scanAll: boolean,
    headers: Record<string, string> | undefined,
  ): Promise<unknown> {
    const of = / FROM (\w+)/.exec(soql)?.[1] ?? '';
    if (this.orgs.some((org) => org.objectApiName === of)) {
      return this.one.query(soql, { ...(headers ? { headers } : {}), scanAll });
    }
    const given = this.options.rowsOf?.[of];
    if (given) return rows(given);
    // A row for each field of the objects named, none of them classified.
    if (of === 'FieldDefinition') return noFieldClassified(soql);
    if (of === 'Organization') {
      const { sandbox = true } = this.options;
      return rows([
        {
          Id: this.address.orgId,
          Name: 'Example',
          OrganizationType: 'Enterprise Edition',
          IsSandbox: sandbox,
        },
      ]);
    }
    if (of === 'DuplicateRule') {
      return rows(
        (this.options.duplicateRules ?? []).map((SobjectType) => ({
          DeveloperName: `${SobjectType}_Rule`,
          MasterLabel: `${SobjectType} rule`,
          SobjectType,
        })),
      );
    }
    if (of === 'UserPermissionAccess') {
      return rows([{ PermissionsViewEncryptedData: true, PermissionsEmailSingle: true }]);
    }
    return rows([]);
  }

  private async describe(name: string): Promise<unknown> {
    const given = this.options.describes?.[name];
    if (this.orgs.some((org) => org.objectApiName === name)) {
      // Its records go to the recycle bin, as a contact's or an account's do.
      return { undeletable: true, ...((await this.one.describe(name)) as object), ...given };
    }
    if (given) return given;
    return {
      name,
      label: name,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: [{ name: 'Id', label: 'Id', type: 'id', createable: false, updateable: false }],
      recordTypeInfos: [],
      childRelationships: [],
    };
  }
}

/**
 * Answer every connection of the process, each request by the org it is for, until `vi.restoreAllMocks`.
 *
 * @param transport - The `Transport` of jsforce, which the test imports: nothing under `src/` but
 *   the boundary of `core/connection` loads jsforce itself.
 * @param orgs - The orgs that answer.
 */
export function answerTogether(transport: typeof Transport, orgs: readonly WiredOrg[]): void {
  vi.spyOn(transport.prototype, 'httpRequest').mockImplementation(((sent: Sent) =>
    Object.assign(WiredOrg.answerOf(orgs, sent), {
      stream: () => new PassThrough(),
    })) as unknown as Transport['httpRequest']);
}
