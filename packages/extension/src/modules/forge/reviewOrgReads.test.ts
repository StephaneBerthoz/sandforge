import { describe, expect, it, vi } from 'vitest';

import { READ_AS_SOQL } from '../../core/metadata/readAs.js';
import { ForgeMetadataDiff } from './ForgeMetadataDiff.js';
import { everCreatableSoql, whyNotCreatableOver } from './targetCreators.js';
import {
  DEFINITION_REQUESTS_IN_FLIGHT,
  DEFINITION_REQUESTS_MOST,
  readDefinitionsInComposites,
  reviewComparison,
  reviewOrgReads,
  type ReviewReadConnection,
} from './reviewOrgReads.js';

/** What an org's connection is told to do beside answering. */
interface OrgBehaviour {
  /** What the read of View All Data answers: the permission, a refusal, or no answer at all. */
  viewAllData?: boolean | 'refused' | 'silent';
  /** The fields `FieldDefinition` lists, any object's. */
  defined?: readonly string[];
  /** Whether a Tooling composite never answers. */
  compositeSilent?: boolean;
  /**
   * Whether each query of a composite answers its first listed field alone,
   * saying more pages follow (`done: false`), as a query past the org's
   * batch would.
   */
  firstOfPages?: boolean;
}

/**
 * An org's connection: the read of View All Data, the Tooling API one query a
 * request, and Tooling composites, which run five queries at most as the org
 * does and halt the rest. What each is sent is kept, with the most
 * composites it had in flight at once.
 */
function connectionOf({
  viewAllData = true,
  defined = [],
  compositeSilent,
  firstOfPages,
}: OrgBehaviour = {}) {
  const queried: string[] = [];
  const tooled: string[] = [];
  const composites: string[][] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const listed = new Set(defined.map((name) => name.toLowerCase()));
  const conn: ReviewReadConnection = {
    version: '66.0',
    query: async (soql) => {
      queried.push(soql);
      if (viewAllData === 'silent') return new Promise(() => undefined);
      if (viewAllData === 'refused') {
        throw Object.assign(new Error("sObject type 'UserPermissionAccess' is not supported."), {
          errorCode: 'INVALID_TYPE',
        });
      }
      return { records: [{ PermissionsViewAllData: viewAllData }] };
    },
    tooling: {
      query: async (soql) => {
        tooled.push(soql);
        return { done: true, records: [{ QualifiedApiName: 'Region__c' }] };
      },
    },
    request: async ({ url, body }) => {
      expect(url).toBe('/tooling/composite');
      const { compositeRequest } = JSON.parse(body) as {
        compositeRequest: Array<{ url: string; referenceId: string }>;
      };
      const soqls = compositeRequest.map(({ url: sub }) =>
        decodeURIComponent(sub.slice(sub.indexOf('?q=') + 3)),
      );
      composites.push(soqls);
      if (compositeSilent) return new Promise(() => undefined);
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return {
        compositeResponse: compositeRequest.map(({ referenceId }, index) => {
          if (index >= 5) {
            return {
              referenceId,
              httpStatusCode: 400,
              body: [{ errorCode: 'PROCESSING_HALTED', message: 'Limit reached.' }],
            };
          }
          const names = /QualifiedApiName IN \((.*)\)$/
            .exec(soqls[index])?.[1]
            .split(', ')
            .map((quoted) => quoted.slice(1, -1));
          const records = (names ?? [])
            .filter((name) => listed.has(name.toLowerCase()))
            .map((name) => ({ QualifiedApiName: name }));
          return {
            referenceId,
            httpStatusCode: 200,
            body:
              firstOfPages === true && records.length > 1
                ? { done: false, totalSize: records.length, records: records.slice(0, 1) }
                : { done: true, totalSize: records.length, records },
          };
        }),
      };
    },
  };
  return {
    conn,
    queried,
    tooled,
    composites,
    mostInFlight: () => mostInFlight,
  };
}

const field = (name: string) => ({ name, type: 'string', createable: true });

/**
 * A comparison whose source has, on each object, `extra` beside `Name`, and
 * whose target has `Name` alone: each of them a field the target's describe
 * leaves out.
 */
function diffOf(extra: readonly string[]): ForgeMetadataDiff {
  return new ForgeMetadataDiff({
    describeObject: async (orgId) => ({
      fields: orgId === 'src' ? [field('Name'), ...extra.map(field)] : [field('Name')],
    }),
  });
}

/** A hundred custom objects, the most Review compares. */
const HUNDRED = Array.from({ length: 100 }, (_, n) => `Obj${String(n).padStart(3, '0')}__c`);

/** Waits `ms` milliseconds. */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('what Review reads of the two orgs beside their describes', () => {
  it('reads how the source is read in one query of the source alone', async () => {
    const source = connectionOf({ viewAllData: false });
    const target = connectionOf();
    const reads = reviewOrgReads(async (orgId) => (orgId === 'src' ? source.conn : target.conn));

    expect(await reads.readAsOf('src')).toEqual({ viewAllData: false });
    expect(source.queried).toEqual([READ_AS_SOQL]);
    expect(target.queried).toEqual([]);
  });

  it('says permissions not read, and never throws, when the org refuses the read or cannot be reached', async () => {
    const refused = reviewOrgReads(async () => connectionOf({ viewAllData: 'refused' }).conn);
    expect(await refused.readAsOf('src')).toEqual({
      unread: "INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.",
    });

    const unreached = reviewOrgReads(async () => {
      throw new Error('No authorization information found for SRC');
    });
    expect(await unreached.readAsOf('src')).toEqual({
      unread: 'No authorization information found for SRC',
    });
  });

  it('asks FieldDefinition of the org it is given, through its Tooling API, as the org pages it', async () => {
    const source = connectionOf();
    const target = connectionOf();
    const reads = reviewOrgReads(async (orgId) => (orgId === 'src' ? source.conn : target.conn));

    const page = await reads
      .definitionsOf('tgt')
      .tooling('SELECT QualifiedApiName FROM FieldDefinition');

    expect(page).toEqual({ done: true, records: [{ QualifiedApiName: 'Region__c' }] });
    expect(target.tooled).toEqual(['SELECT QualifiedApiName FROM FieldDefinition']);
    expect(source.tooled).toEqual([]);
  });

  it('compares the two orgs with the target’s FieldDefinition, says how the source is read beside, and counts what it sent each', async () => {
    // Deployed in the target and hidden from the user the clone writes as,
    // a field was said "Deploy the field"; read without View All Data, the
    // source was counted as if whole.
    const source = connectionOf({ viewAllData: false });
    const target = connectionOf({ defined: ['Region__c'] });

    const compared = await reviewComparison(
      diffOf(['Region__c']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare();

    expect(compared.readAs).toEqual({ viewAllData: false });
    expect(compared.diffs.map(({ fieldApiName, issue }) => [fieldApiName, issue])).toEqual([
      ['Region__c', 'hidden'],
    ]);
    expect(target.composites).toHaveLength(1);
    expect(source.composites).toEqual([]);
    expect(compared.requests).toEqual({ source: 1, target: 1 });
  });

  it('says unclassified, with the series path’s reason, the fields of an answer that says more pages follow, never one missing', async () => {
    // Its first page lists A__c alone: taken as the whole, B__c, deployed in
    // the target, was said missing, and the tab said "Deploy the field".
    const source = connectionOf();
    const target = connectionOf({ defined: ['A__c', 'B__c'], firstOfPages: true });

    const compared = await reviewComparison(
      diffOf(['A__c', 'B__c']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare();

    expect(target.composites).toHaveLength(1);
    expect(
      compared.diffs.map(({ fieldApiName, issue, orgError }) => [fieldApiName, issue, orgError]),
    ).toEqual([
      ['A__c', 'unclassified', 'FieldDefinition answered more than one page'],
      ['B__c', 'unclassified', 'FieldDefinition answered more than one page'],
    ]);
    expect(compared.diffs.map(({ orgErrorCode }) => orgErrorCode)).toEqual([
      'MORE_PAGES',
      'MORE_PAGES',
    ]);
  });

  it('counts among what it sent the target the EntityDefinition read of who may create an object closed there', async () => {
    // The line said "Compared in 2 requests" where three had gone: the read
    // of who may create the object the target user may not was left out.
    const source = connectionOf();
    const target = connectionOf();
    const entityReads: string[] = [];
    const diff = new ForgeMetadataDiff({
      describeObject: async (orgId, objectApiName) =>
        orgId === 'tgt' && objectApiName === 'Invoice'
          ? { createable: false, fields: [field('Name')] }
          : {
              createable: true,
              fields: orgId === 'src' ? [field('Name'), field('Region__c')] : [field('Name')],
            },
      whyNotCreatable: whyNotCreatableOver(
        async (_orgId, soql) => {
          entityReads.push(soql);
          return { records: [{ QualifiedApiName: 'Invoice', IsEverCreatable: true }], requests: 1 };
        },
        async () => ({ coverable: new Set(['invoice']), modifyAllData: true }),
      ),
    });

    const compared = await reviewComparison(
      diff,
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account', 'Invoice'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare();

    expect(entityReads).toEqual([everCreatableSoql(['Invoice'])]);
    expect(target.composites).toHaveLength(1);
    expect(compared.diffs.map(({ objectApiName, issue }) => [objectApiName, issue])).toEqual([
      ['Account', 'missing'],
      ['Invoice', 'object_not_createable'],
    ]);
    expect(compared.requests).toEqual({ source: 1, target: 2 });
  });

  it('asks FieldDefinition of a hundred objects in Tooling composites of five, two in flight at most, none alone', async () => {
    // A source with several currencies against a target with one: every
    // object of the graph has a CurrencyIsoCode the target lacks. Asked one
    // object a request, one after the other, the hundred requests outlasted
    // the comparison's minute and the whole Metadata row failed.
    const source = connectionOf();
    const target = connectionOf();

    const compared = await reviewComparison(
      diffOf(['CurrencyIsoCode']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: HUNDRED },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare();

    expect(target.composites).toHaveLength(20);
    expect(target.composites.every((soqls) => soqls.length === 5)).toBe(true);
    expect(target.mostInFlight()).toBe(DEFINITION_REQUESTS_IN_FLIGHT);
    expect(target.tooled).toEqual([]);
    expect(compared.diffs).toHaveLength(100);
    expect(new Set(compared.diffs.map(({ issue }) => issue))).toEqual(new Set(['missing']));
    expect(compared.requests).toEqual({ source: 1, target: 20 });
  });

  it('past its time, sends FieldDefinition no more and says each field not read unclassified with why, the comparison answered', async () => {
    const source = connectionOf();
    const target = connectionOf({ compositeSilent: true });

    const compared = await reviewComparison(
      diffOf(['CurrencyIsoCode']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: HUNDRED },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
      { definitionsWithinMs: 200, readAsWithinMs: 5_000 },
    ).compare();
    const sentByThen = target.composites.length;
    await pause(50);

    expect(compared.diffs).toHaveLength(100);
    for (const diff of compared.diffs) {
      expect(diff).toMatchObject({
        issue: 'unclassified',
        severity: 'warning',
        orgError: 'not read within 0.2 s',
        // SandForge's own reason, by its code, for the page to say it in its language.
        orgErrorCode: 'NOT_READ_WITHIN',
        orgErrorLimit: 0.2,
      });
    }
    // Those in flight as the time ran out, never answered, and none after.
    expect(sentByThen).toBeLessThanOrEqual(DEFINITION_REQUESTS_IN_FLIGHT);
    expect(target.composites).toHaveLength(sentByThen);
    expect(compared.requests).toEqual({ source: 1, target: sentByThen });
  });

  it(`sends FieldDefinition ${DEFINITION_REQUESTS_MOST} composites at most, and says why of each statement past them`, async () => {
    const statements = Array.from({ length: DEFINITION_REQUESTS_MOST * 5 + 3 }, (_, n) => ({
      soql: `SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Obj${n}__c' AND QualifiedApiName IN ('Due__c')`,
      taken: false,
      reason: undefined as string | undefined,
      unread: undefined as unknown,
    }));
    let composites = 0;

    const sent = await readDefinitionsInComposites(
      statements.map((statement) => ({
        soql: statement.soql,
        take: () => {
          statement.taken = true;
        },
        refused: (reason, unread) => {
          statement.reason = reason;
          statement.unread = unread;
        },
      })),
      async (soqls) => {
        composites++;
        return soqls.map(() => ({ records: [] }));
      },
    );

    expect(sent).toBe(DEFINITION_REQUESTS_MOST);
    expect(composites).toBe(DEFINITION_REQUESTS_MOST);
    expect(statements.filter(({ taken }) => taken)).toHaveLength(DEFINITION_REQUESTS_MOST * 5);
    expect(statements.filter(({ taken }) => !taken).map(({ reason }) => reason)).toEqual([
      `not read: past the ${DEFINITION_REQUESTS_MOST} requests a comparison sends FieldDefinition`,
      `not read: past the ${DEFINITION_REQUESTS_MOST} requests a comparison sends FieldDefinition`,
      `not read: past the ${DEFINITION_REQUESTS_MOST} requests a comparison sends FieldDefinition`,
    ]);
    expect(statements.filter(({ taken }) => !taken).map(({ unread }) => unread)).toEqual(
      Array.from({ length: 3 }, () => ({
        code: 'PAST_THE_MOST',
        limit: DEFINITION_REQUESTS_MOST,
      })),
    );
  });

  it('says a refusal of the org in its own words, with no code of SandForge', async () => {
    const source = connectionOf();
    const target = connectionOf();
    target.conn.request = async () => ({
      compositeResponse: [
        {
          referenceId: 'q0',
          httpStatusCode: 400,
          body: [{ errorCode: 'INSUFFICIENT_ACCESS', message: 'View Setup is required' }],
        },
      ],
    });

    const compared = await reviewComparison(
      diffOf(['Region__c']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare();

    expect(compared.diffs).toEqual([
      expect.objectContaining({
        issue: 'unclassified',
        orgError: 'INSUFFICIENT_ACCESS: View Setup is required',
      }),
    ]);
    expect(compared.diffs[0]).not.toHaveProperty('orgErrorCode');
  });

  it('gives its code to a statement the org halted that the deadline then kept from going again', async () => {
    // Sent, halted by the org, then refused by the read itself as the time
    // ran out: taken for the org's refusal, its reason went to the page in
    // English, "not read within 40 s" in a French sentence.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const start = Date.now();
      const statements = Array.from({ length: 5 }, (_, n) => ({
        soql: `SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Obj${n}__c' AND QualifiedApiName IN ('Due__c')`,
        taken: false,
        reason: undefined as string | undefined,
        unread: undefined as unknown,
      }));
      let composites = 0;

      await readDefinitionsInComposites(
        statements.map((statement) => ({
          soql: statement.soql,
          take: () => {
            statement.taken = true;
          },
          refused: (reason, unread) => {
            statement.reason = reason;
            statement.unread = unread;
          },
        })),
        async (soqls) => {
          composites++;
          // The org runs the first and halts the rest; its answer comes past the deadline.
          vi.setSystemTime(start + 41_000);
          return soqls.map((_, index) =>
            index === 0
              ? { records: [] }
              : { refused: 'PROCESSING_HALTED: Limit reached.', halted: true as const },
          );
        },
        {
          by: {
            at: start + 40_000,
            late: 'not read within 40 s',
            unread: { code: 'NOT_READ_WITHIN', limit: 40 },
          },
        },
      );

      expect(composites).toBe(1);
      expect(statements[0]?.taken).toBe(true);
      expect(statements.slice(1).map(({ reason, unread }) => ({ reason, unread }))).toEqual(
        Array.from({ length: 4 }, () => ({
          reason: 'not read within 40 s',
          unread: { code: 'NOT_READ_WITHIN', limit: 40 },
        })),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends FieldDefinition nothing once the caller has stopped the comparison, and says why of each field', async () => {
    const source = connectionOf();
    const target = connectionOf({ defined: ['Region__c'] });
    const stop = new AbortController();
    stop.abort();

    const compared = await reviewComparison(
      diffOf(['Region__c']),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    ).compare(stop.signal);

    expect(target.composites).toEqual([]);
    expect(compared.diffs).toEqual([
      expect.objectContaining({
        fieldApiName: 'Region__c',
        issue: 'unclassified',
        orgError: 'not read: the comparison was stopped',
        orgErrorCode: 'STOPPED',
      }),
    ]);
    expect(compared.diffs[0]).not.toHaveProperty('orgErrorLimit');
  });

  it('holds a comparison no longer than its bound for a source that does not answer, and says its permissions not read', async () => {
    const source = connectionOf({ viewAllData: 'silent' });
    const target = connectionOf();

    const compared = await reviewComparison(
      diffOf([]),
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
      { definitionsWithinMs: 5_000, readAsWithinMs: 30 },
    ).compare();

    expect(compared.diffs).toEqual([]);
    expect(compared.readAs).toEqual({
      unread: 'no answer within 0.03 s',
      code: 'NO_ANSWER_WITHIN',
      limit: 0.03,
    });
    expect(compared.requests).toEqual({ source: 1, target: 0 });
  });

  it('gives how the source is read when the comparison fails, once read', async () => {
    const source = connectionOf({ viewAllData: false });
    const target = connectionOf();
    const failing = {
      compare: () => Promise.reject(new Error('Describe failed on Account')),
    };

    const review = reviewComparison(
      failing,
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    );

    await expect(review.compare()).rejects.toThrow('Describe failed on Account');
    expect(await review.readAs()).toEqual({ viewAllData: false });
    expect(source.queried).toEqual([READ_AS_SOQL]);
  });

  it('counts under an error the EntityDefinition read the comparison had sent as it stopped, unanswered', async () => {
    // Counted once the read and the facts were back, the request was left
    // out of the line of a comparison whose time ran out during it.
    const source = connectionOf();
    const target = connectionOf();
    let asked = (): void => undefined;
    const entitySent = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const diff = new ForgeMetadataDiff({
      describeObject: async (orgId) =>
        orgId === 'tgt' ? { createable: false, fields: [] } : { createable: true, fields: [] },
      whyNotCreatable: whyNotCreatableOver(
        () => {
          asked();
          return new Promise(() => undefined);
        },
        () => new Promise(() => undefined),
      ),
    });
    const review = reviewComparison(
      diff,
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Invoice'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    );

    void review.compare();
    await entitySent;

    expect(await review.failed()).toEqual({
      readAs: { viewAllData: true },
      requests: { source: 1, target: 1 },
    });
  });

  it('gives, when the comparison fails, how the source is read and the requests it sent each org by then', async () => {
    // A comparison that failed or ran out of time said nothing of the
    // composites and the query it had sent.
    const source = connectionOf({ viewAllData: false });
    const target = connectionOf();
    const failing = {
      compare: async (
        _source: string,
        _target: string,
        _objects: string[],
        reads: Parameters<ForgeMetadataDiff['compare']>[3],
      ): Promise<never> => {
        await reads?.definitions?.readAll?.([
          {
            soql: "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__c')",
            take: () => undefined,
            refused: () => undefined,
          },
        ]);
        throw new Error('Describe failed on Contact');
      },
    };

    const review = reviewComparison(
      failing,
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account', 'Contact'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    );

    await expect(review.compare()).rejects.toThrow('Describe failed on Contact');
    expect(await review.failed()).toEqual({
      readAs: { viewAllData: false },
      requests: { source: 1, target: 1 },
    });
  });
});
