/**
 * The places of a sandbox that still name its production: the Named
 * Credentials, the Remote Sites, and the fields of Custom Metadata Types or
 * Custom Settings the file names. A copy of production holds production's
 * endpoints, and what runs there calls them until someone points them away.
 * Read and nothing written: Setup, `sf` or a deployment puts them right.
 *
 * **Production's hosts.** From a sandbox's host,
 * `acme--uat.sandbox.my.salesforce.com`, production's My Domain is `acme`:
 * `acme.my.salesforce.com` is deduced as `SandboxRefreshDetector` deduces a
 * sandbox of a production, and so are `acme.lightning.force.com` and
 * `acme.my.site.com`, the other hosts enhanced domains give it; a wrong one
 * of these only misses a place, which the answer's host list shows. To them
 * the audit adds `login.salesforce.com`, where production orgs sign in, and
 * the file's `productionHosts`. A host of another form — a scratch org's, a
 * Developer Edition's, a sandbox's before enhanced domains — deduces
 * nothing, and the answer says so: only `login.salesforce.com` and the
 * file's hosts are compared then. A host names itself alone: `erp.acme.com`
 * is not `api.erp.acme.com`.
 *
 * **Never a query nor a credential.** An endpoint may carry a key in its
 * query (`?key=…`), a token in its fragment, a user and a password in its
 * authority (`user:pass@`). A URL is named by its scheme, its host and its
 * path alone ({@link auditUrlOf}), and a value that does not read as a URL is
 * never named at all: whatever an audit says, answers or writes holds no more
 * of it. A Custom Metadata field read on a scratch org held such a key in
 * clear.
 *
 * Tooling `NamedCredential` (`DeveloperName`, `Endpoint`) and Tooling
 * `RemoteProxy` (`SiteName`, `EndpointUrl`, `IsActive`) were read on a scratch
 * org; `ApexDevNet` is a Remote Site every org holds. A Remote Site that is
 * not active lets no callout through and is not named.
 *
 * **What Tooling does not answer.** A Named Credential of the newer kind
 * leaves its authentication to an External Credential and keeps its URL
 * among its parameters (`namedCredentialParameters`, the one of type `Url`);
 * one whose Tooling row answers no `Endpoint` is read again by `readMetadata`,
 * which answers either kind. An outbound message keeps its endpoint in its
 * metadata alone, and a sandbox keeps production's. Tooling
 * `WorkflowOutboundMessage` counts the messages (`Id`, `Name`), but its
 * `Name` is the label Setup shows, `SF Probe OM` on a scratch org for the
 * message `Lead.SF_Probe_OM`, and it answers the API name (`FullName`) one
 * row at a time alone: each message is named by the Metadata API's
 * `listMetadata`, `<Object>.<Name>`, matched to its Tooling row by id, and
 * its endpoint read by `readMetadata`, ten names a call,
 * {@link OUTBOUND_MESSAGES_READ_MOST} at most. Each one whose endpoint could
 * not be read is counted and named in `unread`, by its API name or else its
 * label, with why: never taken for one that names no production host.
 * Masking, a replay, a rewind or a users apply fire these messages as they
 * write: what goes out of the sandbox is the endpoint's.
 *
 * It costs three requests, a listing when the org holds an outbound message,
 * a `readMetadata` call for each ten names Tooling answers no endpoint for,
 * and one for each object the file's fields are of.
 */

import type { EnvAuditEndpoint, EnvAuditResult } from '@sandforge/shared';
import { TOOLING_REQUEST_WEIGHT } from '../../core/precheck/orgKindLive.js';
import {
  METADATA_NAMES_PER_CALL,
  booleanOf,
  fieldOf,
  textOf,
  unreadReasonOf,
  type AuditOrg,
} from './auditOrg.js';

/** The outbound messages an audit reads the endpoint of, at most: ten a `readMetadata` call. */
export const OUTBOUND_MESSAGES_READ_MOST = 100;

/** The Named Credentials without an endpoint whose metadata an audit reads, at most. */
export const NAMED_CREDENTIALS_READ_AGAIN_MOST = 50;

/** The names a line of what was not read names for one reason before it counts the others. */
const UNREAD_NAMES_SAID = 10;

/** Where production orgs sign in. */
export const LOGIN_HOST = 'login.salesforce.com';

/** A sandbox's host under enhanced domains: production's My Domain, two dashes, the sandbox's name. */
const SANDBOX_HOST =
  /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)--([a-z0-9]+)\.sandbox\.my\.salesforce\.com$/;

/** The scheme, the host and the path of a URL as the answer's schema takes them. */
const AUDIT_URL = /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/;

/** A host name, as a place is matched against production's by. */
const HOST_NAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Why a host is production's. */
export type ProductionWhy = EnvAuditEndpoint['why'];

/** Why a host is production's, in words. */
export const ENDPOINT_WHY_WORDS: Readonly<Record<ProductionWhy, string>> = {
  listed: 'a production host the file lists',
  myDomain: "production's My Domain",
  lightning: "production's Lightning host",
  site: "production's sites host",
  login: 'where production orgs sign in',
};

/** What each place is, in words. */
export const ENDPOINT_SOURCE_WORDS: Readonly<Record<EnvAuditEndpoint['source'], string>> = {
  namedCredential: 'Named Credential',
  remoteSite: 'Remote Site',
  outboundMessage: 'Outbound message',
  field: 'Field',
};

/** A host of production, and why it is one. */
export interface ProductionHost {
  host: string;
  why: ProductionWhy;
}

/** Production's hosts, and why none was deduced when none was. */
export interface ProductionHosts {
  hosts: ProductionHost[];
  notDeduced?: string;
}

/**
 * The hosts of production the org's endpoints are compared against: those
 * deduced from a sandbox's host, `login.salesforce.com`, and the file's.
 * Narrower than the My Domain `orgHost.ts` names a sandbox by, which
 * reads a host before enhanced domains too: production's hosts are deduced
 * from the one form whose production hosts enhanced domains fix.
 *
 * @param host - The host the org answered on.
 * @param listed - The file's `productionHosts`.
 */
export function productionHostsOf(
  host: string | undefined,
  listed: readonly string[] = [],
): ProductionHosts {
  const hosts: ProductionHost[] = [];
  const add = (one: string, why: ProductionWhy): void => {
    const key = one.toLowerCase().replace(/\.$/, '');
    if (!hosts.some((known) => known.host === key)) hosts.push({ host: key, why });
  };
  const match = host !== undefined ? SANDBOX_HOST.exec(host.toLowerCase()) : null;
  let notDeduced: string | undefined;
  if (match?.[1] !== undefined) {
    const domain = match[1];
    add(`${domain}.my.salesforce.com`, 'myDomain');
    add(`${domain}.lightning.force.com`, 'lightning');
    add(`${domain}.my.site.com`, 'site');
  } else {
    notDeduced =
      host === undefined
        ? "the org's host is not known: production's own hosts are not deduced"
        : `${host} is no sandbox's host of the form <domain>--<sandbox>.sandbox.my.salesforce.com: ` +
          "production's own hosts are not deduced";
  }
  add(LOGIN_HOST, 'login');
  for (const one of listed) add(one, 'listed');
  return { hosts, ...(notDeduced !== undefined ? { notDeduced } : {}) };
}

/**
 * A URL as an audit names it — its scheme, its host, its port when it has
 * one, and its path —, and its host; undefined for a value that does not read
 * as a URL with a host, which is then never named. The query, the fragment,
 * the user and the password are left out, whatever they hold.
 */
export function auditUrlOf(raw: string): { url: string; host: string } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!HOST_NAME.test(host)) return undefined;
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  const authority = parsed.port !== '' ? `${host}:${parsed.port}` : host;
  const path = parsed.pathname.startsWith('/') ? parsed.pathname : '/';
  const url = `${scheme}://${authority}${path}`;
  if (AUDIT_URL.test(url)) return { url, host };
  // A path the answer cannot hold is left out: the host is what is named.
  const bare = `${scheme}://${authority}/`;
  return AUDIT_URL.test(bare) ? { url: bare, host } : undefined;
}

/** A place read, before it is matched against production's hosts. */
interface PlaceRead {
  source: EnvAuditEndpoint['source'];
  name: string;
  raw: string;
}

/** The fields the file names, by the object they are of, each object once whatever its case. */
export function fieldsByObject(
  fields: readonly string[],
): Array<{ object: string; fields: string[] }> {
  const out: Array<{ object: string; fields: string[] }> = [];
  for (const field of fields) {
    const at = field.indexOf('.');
    if (at <= 0) continue;
    const object = field.slice(0, at);
    const name = field.slice(at + 1);
    const known = out.find((one) => one.object.toLowerCase() === object.toLowerCase());
    if (known === undefined) out.push({ object, fields: [name] });
    else if (!known.fields.some((one) => one.toLowerCase() === name.toLowerCase())) {
      known.fields.push(name);
    }
  }
  return out;
}

/** A name an object's API name and its fields may hold, checked before it goes into a query. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** An outbound message's full name, `<Object>.<Name>`, as `readMetadata` reads it. */
const OUTBOUND_FULL_NAME = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;

/** A record's id, in 15 characters or 18, by which a Tooling row and a listing name one component. */
const RECORD_ID = /^[0-9A-Za-z]{15}(?:[0-9A-Za-z]{3})?$/;

/**
 * The requests the endpoints audit sends, at fewest and at most: three
 * queries of the Tooling API, which the org counts twice, and one an object of
 * the file's fields; at most, besides, the
 * listing of the outbound messages' names, a `readMetadata` call a ten of
 * them, and one a ten Named Credentials Tooling answers no endpoint for.
 */
export function endpointsRequestsOf(fields: readonly string[] = []): {
  fewest: number;
  most: number;
} {
  const fewest = 3 * TOOLING_REQUEST_WEIGHT + fieldsByObject(fields).length;
  const most =
    fewest +
    1 +
    Math.ceil(OUTBOUND_MESSAGES_READ_MOST / METADATA_NAMES_PER_CALL) +
    Math.ceil(NAMED_CREDENTIALS_READ_AGAIN_MOST / METADATA_NAMES_PER_CALL);
  return { fewest, most };
}

/** The names whose endpoint was not read, by why, in the order each why first came. */
class NotRead {
  private readonly byWhy = new Map<string, string[]>();
  private count = 0;

  add(name: string, why: string): void {
    const names = this.byWhy.get(why) ?? [];
    names.push(name);
    this.byWhy.set(why, names);
    this.count++;
  }

  /** `<what>: N whose endpoint was not read — names: why; …`, or nothing when every one was. */
  words(what: string): string | undefined {
    if (this.count === 0) return undefined;
    const parts = [...this.byWhy].map(([why, names]) => {
      const said = names.slice(0, UNREAD_NAMES_SAID).join(', ');
      const more = names.length - UNREAD_NAMES_SAID;
      return `${said}${more > 0 ? ` and ${more} more` : ''}: ${why}`;
    });
    return `${what}: ${this.count} whose endpoint was not read — ${parts.join('; ')}`;
  }
}

/** A field of a metadata record, whatever its case, as a list: jsforce gives one item alone. */
function listOfField(record: Readonly<Record<string, unknown>>, name: string): unknown[] {
  const value = fieldOf(record, name);
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

/**
 * A Named Credential's endpoint as its metadata holds it: the older kind's
 * `endpoint`, the newer kind's parameter of type `Url`.
 */
export function namedCredentialEndpointOf(
  record: Readonly<Record<string, unknown>>,
): string | undefined {
  const endpoint = textOf(record, 'endpoint');
  if (endpoint !== undefined) return endpoint;
  for (const parameter of listOfField(record, 'namedCredentialParameters')) {
    if (typeof parameter !== 'object' || parameter === null) continue;
    const row = parameter as Record<string, unknown>;
    if (textOf(row, 'parameterType')?.toLowerCase() !== 'url') continue;
    const value = textOf(row, 'parameterValue');
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Read `names` by `readMetadata`, ten a call, and hand each record found to
 * `take`; a name the org returned nothing for, or whose call it refused, is
 * said in `notRead`.
 */
async function readByMetadata(
  org: AuditOrg,
  type: string,
  names: readonly string[],
  notRead: NotRead,
  take: (name: string, record: Readonly<Record<string, unknown>>) => void,
): Promise<void> {
  if (names.length > 0 && !org.readsMetadata) {
    for (const name of names) notRead.add(name, 'the Metadata API is not reached from here');
    return;
  }
  for (let at = 0; at < names.length; at += METADATA_NAMES_PER_CALL) {
    const chunk = names.slice(at, at + METADATA_NAMES_PER_CALL);
    let records: Array<Record<string, unknown>>;
    try {
      records = await org.readMetadata(type, chunk);
    } catch (err: unknown) {
      const why = unreadReasonOf(err, org.timeout);
      for (const name of chunk) notRead.add(name, why);
      continue;
    }
    for (const name of chunk) {
      const record = records.find(
        (one) => textOf(one, 'fullName')?.toLowerCase() === name.toLowerCase(),
      );
      if (record === undefined) notRead.add(name, 'the Metadata API returned none of that name');
      else take(name, record);
    }
  }
}

/**
 * The outbound messages of the org, as `<Object>.<Name>`: counted from
 * Tooling, {@link OUTBOUND_MESSAGES_READ_MOST} at most, each named as the
 * Metadata API's listing names the component of its id. What could not be
 * counted is said in `unread`; a message the listing does not name, by the
 * label Tooling gives it, in `notRead`.
 */
async function listOutboundMessages(
  org: AuditOrg,
  unread: string[],
  notRead: NotRead,
): Promise<string[]> {
  let rows: Array<Record<string, unknown>>;
  let truncated: boolean;
  try {
    const answer = await org.query('SELECT Id, Name FROM WorkflowOutboundMessage', {
      tooling: true,
    });
    rows = answer.records.filter((row) => textOf(row, 'Name') !== undefined);
    truncated = answer.truncated;
  } catch (err: unknown) {
    unread.push(`outbound messages: ${unreadReasonOf(err, org.timeout)}`);
    return [];
  }
  if (rows.length > OUTBOUND_MESSAGES_READ_MOST || truncated) {
    const there = truncated ? `more than ${rows.length}` : `${rows.length}`;
    const left = truncated
      ? 'the others'
      : `the ${rows.length - OUTBOUND_MESSAGES_READ_MOST} others`;
    unread.push(
      `outbound messages: ${there} were there, the first ${OUTBOUND_MESSAGES_READ_MOST} read: ` +
        `${left} were not`,
    );
    rows = rows.slice(0, OUTBOUND_MESSAGES_READ_MOST);
  }
  if (rows.length === 0) return [];
  // Tooling's `Name` is the label, never a name `readMetadata` takes: the
  // listing names every message of the org in one request.
  const fullNameOf = new Map<string, string>();
  let unlisted: string | undefined;
  if (!org.listsMetadata) unlisted = 'the Metadata API is not reached from here';
  else {
    try {
      for (const one of await org.listMetadata('WorkflowOutboundMessage')) {
        const id = textOf(one, 'id') ?? '';
        const fullName = textOf(one, 'fullName');
        if (RECORD_ID.test(id) && fullName !== undefined) fullNameOf.set(id.slice(0, 15), fullName);
      }
    } catch (err: unknown) {
      unlisted = `its API name could not be listed: ${unreadReasonOf(err, org.timeout)}`;
    }
  }
  const names: string[] = [];
  for (const row of rows) {
    const label = textOf(row, 'Name') ?? '';
    if (unlisted !== undefined) {
      notRead.add(label, unlisted);
      continue;
    }
    const id = textOf(row, 'Id') ?? '';
    const fullName = RECORD_ID.test(id) ? fullNameOf.get(id.slice(0, 15)) : undefined;
    if (fullName === undefined) {
      notRead.add(label, 'the Metadata API lists no outbound message of its id');
      continue;
    }
    if (!OUTBOUND_FULL_NAME.test(fullName)) {
      notRead.add(fullName, 'not a name the Metadata API reads');
      continue;
    }
    if (!names.some((one) => one.toLowerCase() === fullName.toLowerCase())) names.push(fullName);
  }
  return names;
}

/**
 * The places of the org that still name production. Never throws: a part
 * the org refuses is said in `unread`, the others read.
 *
 * @param input.host - The host the org answered on.
 * @param input.productionHosts - The file's `productionHosts`.
 * @param input.fields - The file's `fields`, `Object.Field`.
 * @param input.outboundMessages - The outbound messages to read, as
 *   `<Object>.<Name>`: those a run's automation names. Absent, every one of
 *   the org is listed from Tooling first.
 */
export async function readEndpoints(
  org: AuditOrg,
  input: {
    host?: string;
    productionHosts?: readonly string[];
    fields?: readonly string[];
    outboundMessages?: readonly string[];
  },
): Promise<NonNullable<EnvAuditResult['endpoints']>> {
  const production = productionHostsOf(input.host, input.productionHosts ?? []);
  const places: PlaceRead[] = [];
  const unread: string[] = [];
  const truncatedWords = (what: string): string =>
    `${what}: more than the pages read were there, and those past them were not read`;

  try {
    const named = await org.query('SELECT DeveloperName, Endpoint FROM NamedCredential', {
      tooling: true,
    });
    const noEndpoint: string[] = [];
    for (const row of named.records) {
      const name = textOf(row, 'DeveloperName');
      const raw = textOf(row, 'Endpoint');
      if (name === undefined) continue;
      if (raw !== undefined) places.push({ source: 'namedCredential', name, raw });
      else if (API_NAME.test(name)) noEndpoint.push(name);
    }
    // One of the newer kind may answer no endpoint here: its metadata holds it.
    const notRead = new NotRead();
    const readAgain = noEndpoint.slice(0, NAMED_CREDENTIALS_READ_AGAIN_MOST);
    await readByMetadata(org, 'NamedCredential', readAgain, notRead, (name, record) => {
      const raw = namedCredentialEndpointOf(record);
      if (raw !== undefined) places.push({ source: 'namedCredential', name, raw });
      else notRead.add(name, 'neither its Tooling row nor its metadata holds one');
    });
    for (const name of noEndpoint.slice(NAMED_CREDENTIALS_READ_AGAIN_MOST)) {
      notRead.add(name, `past the ${NAMED_CREDENTIALS_READ_AGAIN_MOST} whose metadata is read`);
    }
    const words = notRead.words('Named Credentials');
    if (words !== undefined) unread.push(words);
    if (named.truncated) unread.push(truncatedWords('Named Credentials'));
  } catch (err: unknown) {
    unread.push(`Named Credentials: ${unreadReasonOf(err, org.timeout)}`);
  }

  try {
    const sites = await org.query('SELECT SiteName, EndpointUrl, IsActive FROM RemoteProxy', {
      tooling: true,
    });
    for (const row of sites.records) {
      const name = textOf(row, 'SiteName');
      const raw = textOf(row, 'EndpointUrl');
      if (booleanOf(row, 'IsActive') === false) continue;
      if (name !== undefined && raw !== undefined) places.push({ source: 'remoteSite', name, raw });
    }
    if (sites.truncated) unread.push(truncatedWords('Remote Sites'));
  } catch (err: unknown) {
    unread.push(`Remote Sites: ${unreadReasonOf(err, org.timeout)}`);
  }

  {
    const notRead = new NotRead();
    let messages: string[];
    if (input.outboundMessages !== undefined) {
      messages = [];
      for (const name of input.outboundMessages) {
        if (!OUTBOUND_FULL_NAME.test(name)) notRead.add(name, 'not a name the Metadata API reads');
        else if (!messages.some((one) => one.toLowerCase() === name.toLowerCase())) {
          messages.push(name);
        }
      }
      for (const name of messages.slice(OUTBOUND_MESSAGES_READ_MOST)) {
        notRead.add(name, `past the ${OUTBOUND_MESSAGES_READ_MOST} read`);
      }
      messages = messages.slice(0, OUTBOUND_MESSAGES_READ_MOST);
    } else {
      messages = await listOutboundMessages(org, unread, notRead);
    }
    await readByMetadata(org, 'WorkflowOutboundMessage', messages, notRead, (name, record) => {
      const raw = textOf(record, 'endpointUrl');
      if (raw !== undefined) places.push({ source: 'outboundMessage', name, raw });
      else notRead.add(name, 'its metadata holds no endpoint');
    });
    const words = notRead.words('outbound messages');
    if (words !== undefined) unread.push(words);
  }

  for (const { object, fields } of fieldsByObject(input.fields ?? [])) {
    if (!API_NAME.test(object) || !fields.every((field) => API_NAME.test(field))) continue;
    // A Custom Metadata record is named by its DeveloperName, a Custom
    // Setting's by its Name, or its Id when it has none.
    const metadata = object.toLowerCase().endsWith('__mdt');
    const key = metadata ? 'DeveloperName' : 'Name';
    const select = metadata ? ['DeveloperName', ...fields] : ['Id', 'Name', ...fields];
    try {
      const rows = await org.query(`SELECT ${select.join(', ')} FROM ${object}`, { maxPages: 1 });
      for (const row of rows.records) {
        const record = textOf(row, key) ?? textOf(row, 'Id') ?? '?';
        for (const field of fields) {
          const raw = fieldOf(row, field);
          if (typeof raw !== 'string' || raw.trim() === '') continue;
          places.push({ source: 'field', name: `${object}.${record}.${field}`, raw });
        }
      }
      if (rows.truncated) {
        unread.push(
          `${object}: more records than one page were there, and those past it were not read — ` +
            'a Custom Setting holds a few: is it one?',
        );
      }
    } catch (err: unknown) {
      unread.push(`${object}: ${unreadReasonOf(err, org.timeout)}`);
    }
  }

  const found: EnvAuditEndpoint[] = [];
  for (const place of places) {
    const named = auditUrlOf(place.raw);
    if (named === undefined) continue;
    const match = production.hosts.find((one) => one.host === named.host);
    if (match === undefined) continue;
    found.push({
      source: place.source,
      name: place.name.slice(0, 400),
      url: named.url,
      host: named.host,
      why: match.why,
    });
  }
  return {
    productionHosts: production.hosts.map((one) => one.host),
    found,
    ...(production.notDeduced !== undefined ? { notDeduced: production.notDeduced } : {}),
    ...(unread.length > 0 ? { unread: unread.join('; ').slice(0, 2_000) } : {}),
  };
}
