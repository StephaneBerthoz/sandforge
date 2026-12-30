/**
 * A target org in miniature, shaped as the jsforce connection the panel's
 * hosts get (`getJsforceConnection`), for the tests of a removal's sweep told
 * what ties a record to the run: records with their lookups, each object's
 * fields and child relationships by describe, and what the org does as a
 * record goes — it takes along what hangs from it in cascade, clears a lookup
 * that only names it, and refuses its delete while a restricting lookup names
 * it (`Case.AssetId`, `DELETE_FAILED`, as an org answers). Deleted records go to a
 * recycle bin a query reads with `scanAll`, as it reads the archived rows
 * (`IsArchived`), which a plain query leaves out.
 *
 * It answers the statements a removal and a sweep send: `SELECT <fields> |
 * COUNT() FROM <object>`, a WHERE of `IN (…)`, `=`, `!=`, `>=`, `<=`, `>` and
 * `<` terms under AND, OR and parentheses, then `ORDER BY Id` and `LIMIT`; an id compares by its
 * first fifteen characters, a polymorphic lookup's too. A column the object
 * does not have is refused as the org refuses it (`INVALID_FIELD`, "No such
 * column"), one of the record a lookup names (`Account.LastModifiedDate`)
 * asked for that lookup: a read that asks for one the real object lacks fails here as it
 * failed on a real org (a feed item keeps no `LastModifiedById`). Its counts
 * also go five to a `/composite` (`compositeOver`).
 *
 * Asked whether the user it is read as holds View All Data, it answers yes
 * unless told (`session`), and serves every row either way.
 *
 * Every read and every write is noted in order (`events`), as a write path's
 * order test counts them.
 *
 * Its shapes give an object columns the real one may lack: every object keeps
 * {@link TIED_DEFAULT_FIELDS} unless told. So once its own refusals are
 * passed, a read and an update ask the real org's describes
 * (`realDescribes.ts`) whether the org would take them: it refuses as the org
 * does, and gives an object it was told no columns of those of its defaults
 * the real one keeps. Told to survey (`describes`, or the run's mode), it
 * gives them all, counts what the org would refuse and answers all the same.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { compositeOver } from './compositeOver.js';
import {
  asTheOrg,
  readRefusal,
  realColumns,
  realDescribesMode,
  writeAsTheOrg,
  type RealDescribesOptions,
} from './realDescribes.js';

/** The column a read names, or the lookup whose record it names it through. */
function lookupOf(column: string): string {
  return column.includes('.') ? `${column.split('.')[0]}Id` : column;
}

/** The terms of a condition that `by` joins outside any parenthesis or quote. */
function termsOf(condition: string, by: ' AND ' | ' OR '): string[] {
  const terms = [''];
  let depth = 0;
  let quoted = false;
  for (let at = 0; at < condition.length; at++) {
    const char = condition[at];
    if (char === "'") quoted = !quoted;
    if (!quoted && char === '(') depth++;
    if (!quoted && char === ')') depth--;
    if (depth === 0 && !quoted && condition.startsWith(by, at)) {
      terms.push('');
      at += by.length - 1;
    } else {
      terms[terms.length - 1] += char;
    }
  }
  return terms;
}

/** A record of the fake org. */
export type TiedRow = Record<string, unknown> & { Id: string };

/** A child relationship, as a describe lists it. */
export interface TiedChild {
  childSObject: string;
  field: string;
  cascadeDelete?: boolean;
  restrictedDelete?: boolean;
}

/** What an object is: its lookups, by field, to the objects each names; and its children. */
export interface TiedShape {
  references?: Record<string, readonly string[]>;
  children?: readonly TiedChild[];
  /** Columns it keeps beside its lookups; {@link TIED_DEFAULT_FIELDS} unless told. */
  fields?: readonly string[];
}

/** The columns an object keeps unless told otherwise. */
export const TIED_DEFAULT_FIELDS: readonly string[] = [
  'Id',
  'Name',
  'CreatedById',
  'CreatedDate',
  'LastModifiedDate',
  'LastModifiedById',
  'SystemModstamp',
];

/** A 15- or 18-character id, as the org compares two: by its first fifteen characters. */
const ID_LIKE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

function sameValue(held: unknown, asked: string): boolean {
  if (typeof held === 'string' && ID_LIKE.test(held) && ID_LIKE.test(asked)) {
    return held.slice(0, 15) === asked.slice(0, 15);
  }
  if (asked === 'true' || asked === 'false') return held === (asked === 'true');
  return held === asked;
}

/** A step of what the org was asked, as an order test counts it. */
export type TiedEvent = 'reads' | 'write';

/** What a test reads of the org, and changes in it. */
export interface TiedOrgState {
  rows: Map<string, TiedRow[]>;
  bin: Map<string, TiedRow[]>;
  deletes: Array<{ object: string; ids: string[] }>;
  queries: string[];
  events: TiedEvent[];
  /** What a delete does to other records beside what the shapes say: a roll-up restamping its parent. */
  hooks: { onDestroy?: (object: string, row: TiedRow) => void };
  /** The user it is read as: one who holds View All Data unless a test says not. */
  session: { viewAllData: boolean };
  /** The subrequests of each composite sent. */
  composites: number[];
  add(object: string, ...rows: TiedRow[]): void;
  shape(object: string, shape: TiedShape): void;
  ids(object: string): string[];
  row(object: string, recordId: string): TiedRow | undefined;
}

/** The org, its connection as a host gets it, and what a test reads of it. */
export type TiedTargetOrg = TiedOrgState & { conn: ReturnType<typeof connOf> };

/** How a tied org is set up. */
export interface TiedOrgOptions {
  /**
   * What it does with a read or an update the real org's describes refuse:
   * refuses it too, unless told to survey, here or for the whole run
   * (`realDescribesMode`).
   */
  describes?: RealDescribesOptions;
}

function connOf(
  org: TiedOrgState,
  shapes: Map<string, TiedShape>,
  user: string,
  describes: RealDescribesOptions,
) {
  /**
   * The columns an object keeps beside its lookups: as told, or the defaults,
   * those of them the real object keeps when it refuses as the org does — the
   * mode it refuses in, whether a test or the run set it.
   */
  const columnsOf = (object: string): readonly string[] =>
    shapes.get(object)?.fields ??
    (realDescribesMode(describes) === 'refuse'
      ? realColumns(object, TIED_DEFAULT_FIELDS, describes.functions)
      : TIED_DEFAULT_FIELDS);
  const fieldsOf = (object: string): string[] => {
    const shape = shapes.get(object) ?? {};
    return [...columnsOf(object), ...Object.keys(shape.references ?? {})];
  };
  const answer = (soql: string, scanAll: boolean) => {
    const parts = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?( ORDER BY Id)?(?: LIMIT (\d+))?$/.exec(
      soql,
    );
    if (!parts) throw new Error(`MALFORMED_QUERY: ${soql}`);
    const [, columns, object, where, ordered, limit] = parts;
    // The one row the org always answers, of the session's user: a test's own, where it added one.
    if (
      soql === 'SELECT PermissionsViewAllData FROM UserPermissionAccess' &&
      !org.rows.has(object)
    ) {
      const records = [{ PermissionsViewAllData: org.session.viewAllData }];
      return { totalSize: 1, done: true, records };
    }
    if (!org.rows.has(object)) {
      throw Object.assign(new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`), {
        errorCode: 'INVALID_TYPE',
      });
    }
    const known = new Set([...fieldsOf(object), 'IsDeleted']);
    const names = columns === 'COUNT()' ? [] : columns.split(', ');
    for (const name of names) {
      if (!known.has(lookupOf(name))) {
        throw Object.assign(
          new Error(`INVALID_FIELD: No such column '${name}' on entity '${object}'.`),
          { errorCode: 'INVALID_FIELD' },
        );
      }
    }
    let kept: TiedRow[] = [
      ...(org.rows.get(object) ?? []).filter((row) => scanAll || row.IsArchived !== true),
      ...(scanAll ? (org.bin.get(object) ?? []).map((row) => ({ ...row, IsDeleted: true })) : []),
    ];
    const filters: string[] = [];
    /** Whether a row meets `condition`; its columns are noted, and one the object lacks refused, once. */
    const meets = (condition: string): ((row: TiedRow) => boolean) => {
      for (const by of [' OR ', ' AND '] as const) {
        const terms = termsOf(condition, by);
        if (terms.length === 1) continue;
        const each = terms.map(meets);
        return by === ' OR '
          ? (row) => each.some((met) => met(row))
          : (row) => each.every((met) => met(row));
      }
      const inside = /^\((.*)\)$/.exec(condition);
      if (inside) return meets(inside[1]);
      const inList = /^(\w+) (NOT )?IN \((.*)\)$/.exec(condition);
      const compared = /^(\w+) (=|!=|>=|<=|>|<) (.+)$/.exec(condition);
      const field = inList?.[1] ?? compared?.[1];
      if (field === undefined) throw new Error(`MALFORMED_QUERY: ${condition}`);
      filters.push(field);
      if (inList) {
        const values = inList[3].split(', ').map((quoted) => quoted.slice(1, -1));
        const listed = inList[2] === undefined;
        return (row) => values.some((value) => sameValue(row[field], value)) === listed;
      }
      const [, , op, raw] = compared!;
      if (!known.has(field)) {
        throw Object.assign(
          new Error(`INVALID_FIELD: No such column '${field}' on entity '${object}'.`),
          { errorCode: 'INVALID_FIELD' },
        );
      }
      const quoted = raw.startsWith("'") ? raw.slice(1, -1) : undefined;
      return (row) => {
        const held = row[field];
        if (op === '!=' && raw === 'null') return held !== null && held !== undefined;
        if (op === '!=') return !sameValue(held, quoted ?? raw);
        if (op === '=')
          return sameValue(held ?? (field === 'IsDeleted' ? false : held), quoted ?? raw);
        if (op === '>') return String(held) > (quoted ?? raw);
        const time = Date.parse(String(held));
        if (op === '<') return time < Date.parse(raw);
        return op === '>=' ? time >= Date.parse(raw) : time <= Date.parse(raw);
      };
    };
    if (where) kept = kept.filter(meets(where));
    // Asked once its own refusals are passed: what the survey counts is what it let through.
    const refusal = readRefusal(
      { object, select: names, where: filters, orderBy: ordered ? ['Id'] : [] },
      describes.functions,
    );
    const real = asTheOrg(refusal, describes, {
      fake: 'tied',
      byDefault:
        shapes.get(object)?.fields === undefined &&
        refusal?.fields.every((field) => TIED_DEFAULT_FIELDS.includes(field)),
    });
    if (real) throw real;
    if (ordered) kept.sort((a, b) => a.Id.localeCompare(b.Id));
    if (limit) kept = kept.slice(0, Number(limit));
    if (columns === 'COUNT()') return { totalSize: kept.length, done: true, records: [] };
    return {
      totalSize: kept.length,
      done: true,
      records: kept.map((row) => {
        const read: Record<string, unknown> = {};
        for (const name of names) {
          const [relation, field] = name.split('.');
          if (field === undefined) {
            read[name] = row[name] ?? null;
            continue;
          }
          const named = [...org.rows.values()]
            .flat()
            .find((above) => sameValue(row[lookupOf(name)], above.Id));
          read[relation] = named
            ? { ...(read[relation] as TiedRow | undefined), [field]: named[field] ?? null }
            : null;
        }
        return read;
      }),
    };
  };
  const naming = (child: string, field: string, recordId: string): TiedRow[] =>
    (org.rows.get(child) ?? []).filter((row) => sameValue(row[field], recordId));
  const remove = (object: string, row: TiedRow): void => {
    org.rows.set(
      object,
      (org.rows.get(object) ?? []).filter((r) => r.Id !== row.Id),
    );
    org.bin.set(object, [...(org.bin.get(object) ?? []), row]);
    org.hooks.onDestroy?.(object, row);
    for (const relation of shapes.get(object)?.children ?? []) {
      for (const child of naming(relation.childSObject, relation.field, row.Id)) {
        if (relation.cascadeDelete) remove(relation.childSObject, child);
        else if (!relation.restrictedDelete) child[relation.field] = null;
      }
    }
  };
  const query = async (soql: string, options?: { scanAll?: boolean }) => {
    org.events.push('reads');
    org.queries.push(soql);
    return answer(soql, options?.scanAll === true);
  };
  const composite = compositeOver(query);
  return {
    limitInfo: undefined,
    version: composite.version,
    request: async (request: { method?: string; url: string; body?: string }) => {
      const before = composite.calls.length;
      const answered = await composite.request(request);
      org.composites.push(...composite.calls.slice(before));
      return answered;
    },
    query,
    describe: async (object: string) => {
      org.events.push('reads');
      if (!org.rows.has(object)) {
        throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
      }
      const shape = shapes.get(object) ?? {};
      return {
        name: object,
        label: object,
        queryable: true,
        deletable: true,
        createable: true,
        updateable: true,
        fields: [
          ...columnsOf(object).map((name) => ({
            name,
            label: name,
            type: name.endsWith('ById') ? 'reference' : name === 'Id' ? 'id' : 'string',
            ...(name.endsWith('ById') ? { referenceTo: ['User'] } : {}),
            ...(name === 'Name' ? { nameField: true } : {}),
          })),
          ...Object.entries(shape.references ?? {}).map(([name, referenceTo]) => ({
            name,
            label: name,
            type: 'reference',
            referenceTo: [...referenceTo],
          })),
        ],
        childRelationships: [...(shape.children ?? [])],
      };
    },
    describeGlobal: async () => {
      org.events.push('reads');
      return {
        sobjects: [...org.rows].map(([name, [row]]) => ({
          name,
          label: name,
          // Told by the ids of its rows; an object without any gives none.
          keyPrefix: row?.Id.slice(0, 3) ?? null,
          queryable: true,
          deletable: true,
          createable: true,
          layoutable: true,
        })),
      };
    },
    identity: async () => ({ user_id: user }),
    soap: {
      getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
      getUserInfo: async () => ({ userId: user }),
    },
    sobject: (object: string) => ({
      destroy: async (ids: string[]) => {
        org.events.push('write');
        org.deletes.push({ object, ids: [...ids] });
        return ids.map((recordId) => {
          const row = (org.rows.get(object) ?? []).find((r) => r.Id === recordId);
          if (!row) {
            return {
              id: recordId,
              success: false,
              errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }],
            };
          }
          const holders = (shapes.get(object)?.children ?? [])
            .filter((relation) => relation.restrictedDelete)
            .flatMap((relation) => naming(relation.childSObject, relation.field, recordId));
          if (holders.length > 0) {
            return {
              id: recordId,
              success: false,
              errors: [
                {
                  statusCode: 'DELETE_FAILED',
                  message: `Your attempt to delete ${String(row.Name)} could not be completed because it is associated with the following cases.: ${holders.length}`,
                },
              ],
            };
          }
          remove(object, row);
          return { id: recordId, success: true, errors: [] };
        });
      },
      update: async (records: Array<Record<string, unknown>>) => {
        org.events.push('write');
        return records.map((record) => {
          const row = (org.rows.get(object) ?? []).find((r) => r.Id === record.Id);
          if (!row) return { id: record.Id, success: false, errors: [] };
          // Asked once the row is found, just before the write: a row it does
          // not hold is its own refusal, which the survey does not count.
          const refused = writeAsTheOrg(object, 'update', record, describes, { fake: 'tied' });
          if (refused) return { id: record.Id, success: false, errors: [refused] };
          Object.assign(row, record, {
            LastModifiedDate: new Date().toISOString(),
            LastModifiedById: user,
          });
          return { id: record.Id, success: true, errors: [] };
        });
      },
    }),
  };
}

/** What {@link addSyncedQuote} put in the org: the run's records, per object, and the copy. */
export interface SyncedQuote {
  created: Array<{ objectApiName: string; ids: string[] }>;
  /** The quote line the platform copied from the run's line item. */
  copy: string;
}

/**
 * What a run left under a quote it synced with its opportunity: an opportunity
 * and a quote with a line each, and the quote line the platform copied from
 * the run's line item as it went in, created as the run's user.
 */
export function addSyncedQuote(org: TiedOrgState, user: string, at: string): SyncedQuote {
  const row = (Id: string, lookups: Record<string, string>): TiedRow => ({
    Id,
    Name: Id,
    CreatedById: user,
    CreatedDate: at,
    LastModifiedDate: at,
    LastModifiedById: user,
    SystemModstamp: at,
    ...lookups,
  });
  const opportunity = '006000000000001AAA';
  const quote = '0Q0000000000001AAA';
  const lineItem = '00k000000000001AAA';
  const runLine = '0QL000000000001AAA';
  const copy = '0QL000000000002AAA';
  org.shape('Opportunity', {
    references: { SyncedQuoteId: ['Quote'] },
    children: [
      { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
      { childSObject: 'Quote', field: 'OpportunityId', cascadeDelete: true },
    ],
  });
  org.shape('Quote', {
    references: { OpportunityId: ['Opportunity'] },
    children: [{ childSObject: 'QuoteLineItem', field: 'QuoteId', cascadeDelete: true }],
  });
  org.shape('OpportunityLineItem', { references: { OpportunityId: ['Opportunity'] } });
  org.shape('QuoteLineItem', {
    references: { QuoteId: ['Quote'], OpportunityLineItemId: ['OpportunityLineItem'] },
  });
  org.add('Opportunity', row(opportunity, { SyncedQuoteId: quote }));
  org.add('Quote', row(quote, { OpportunityId: opportunity }));
  org.add('OpportunityLineItem', row(lineItem, { OpportunityId: opportunity }));
  const line = { QuoteId: quote, OpportunityLineItemId: lineItem };
  org.add('QuoteLineItem', row(runLine, line), row(copy, line));
  return {
    created: [
      { objectApiName: 'Opportunity', ids: [opportunity] },
      { objectApiName: 'Quote', ids: [quote] },
      { objectApiName: 'OpportunityLineItem', ids: [lineItem] },
      { objectApiName: 'QuoteLineItem', ids: [runLine] },
    ],
    copy,
  };
}

/**
 * An empty fake org whose session writes as `user`.
 */
export function tiedTargetOrg(user: string, options: TiedOrgOptions = {}): TiedTargetOrg {
  const shapes = new Map<string, TiedShape>();
  const org: TiedOrgState = {
    rows: new Map(),
    bin: new Map(),
    deletes: [],
    queries: [],
    events: [],
    hooks: {},
    session: { viewAllData: true },
    composites: [],
    add(object, ...rows) {
      org.rows.set(object, [...(org.rows.get(object) ?? []), ...rows]);
    },
    shape(object, shape) {
      shapes.set(object, { ...shapes.get(object), ...shape });
      if (!org.rows.has(object)) org.rows.set(object, []);
    },
    ids(object) {
      return (org.rows.get(object) ?? []).map((row) => row.Id);
    },
    row(object, recordId) {
      return (org.rows.get(object) ?? []).find((row) => row.Id === recordId);
    },
  };
  return { ...org, conn: connOf(org, shapes, user, options.describes ?? {}) };
}
