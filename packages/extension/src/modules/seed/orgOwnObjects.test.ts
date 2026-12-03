import { describe, it, expect, vi } from 'vitest';
import { OWN_OBJECT_COUNT_BOUND, OWN_OBJECTS_COUNTED } from '@sandforge/shared';

import type { Connection } from 'jsforce';
import {
  ownObjectsOf,
  ownObjectsOrgOf,
  readOrgOwnObjects,
  type GlobalObjectEntry,
  type OwnObjectsOrg,
} from './orgOwnObjects';

/** An object of the global describe, as an org lists one of its own custom objects. */
function custom(name: string, flags: Partial<GlobalObjectEntry> = {}): GlobalObjectEntry {
  return {
    name,
    label: name.replace(/__c$/, ''),
    custom: true,
    createable: true,
    queryable: true,
    customSetting: false,
    ...flags,
  };
}

/** An org that describes `sobjects`, gives `namespace`, and answers each count from `rows`. */
function orgOf(
  sobjects: GlobalObjectEntry[],
  rows: Record<string, number | Error>,
  namespace: string | null = null,
): OwnObjectsOrg & { statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    describeGlobal: vi.fn(async () => ({ sobjects })),
    query: vi.fn(async () => ({ records: [{ NamespacePrefix: namespace }] })),
    counts: vi.fn(async (asked: readonly string[]) => {
      statements.push(...asked);
      return asked.map((statement) => {
        const object = /FROM (\w+)/.exec(statement)?.[1] ?? '';
        const answer = rows[object] ?? 0;
        return answer instanceof Error ? { reason: answer.message } : answer;
      });
    }),
  };
}

describe('ownObjectsOf', () => {
  it("keeps the org's custom objects a user can create and query, in name order", () => {
    const own = ownObjectsOf([
      custom('Payment__c'),
      { name: 'Account', label: 'Account', custom: false, createable: true, queryable: true },
      custom('Invoice__c'),
    ]);

    expect(own).toEqual([
      { apiName: 'Invoice__c', label: 'Invoice' },
      { apiName: 'Payment__c', label: 'Payment' },
    ]);
  });

  it("leaves out a managed package's objects, custom settings, and what no user creates or queries", () => {
    const own = ownObjectsOf([
      custom('vlocity_cmt__Party__c'),
      custom('Config__c', { customSetting: true }),
      custom('Locked__c', { createable: false }),
      custom('Hidden__c', { queryable: false }),
      custom('Invoice__c'),
    ]);

    expect(own.map((object) => object.apiName)).toEqual(['Invoice__c']);
  });

  it('leaves out the custom kinds no seed writes as records: events, big, external objects and metadata types', () => {
    const own = ownObjectsOf([
      custom('Order_Placed__e'),
      custom('Archive__b'),
      custom('Remote__x'),
      custom('Setting__mdt'),
      custom('Invoice__ChangeEvent'),
      custom('Invoice__Share'),
      custom('Invoice__c'),
    ]);

    expect(own.map((object) => object.apiName)).toEqual(['Invoice__c']);
  });

  it("keeps the objects of the org's own namespace, which a namespaced scratch org gives them", () => {
    const own = ownObjectsOf([custom('acme__Invoice__c'), custom('other__Party__c')], 'acme');

    expect(own.map((object) => object.apiName)).toEqual(['acme__Invoice__c']);
  });
});

describe('readOrgOwnObjects', () => {
  it('counts the records of each object by a read bounded at the ceiling, never by a whole count', async () => {
    const org = orgOf([custom('Invoice__c'), custom('Payment__c')], {
      Invoice__c: 0,
      Payment__c: 12,
    });

    const own = await readOrgOwnObjects(org);

    expect(own).toEqual([
      { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
      { apiName: 'Payment__c', label: 'Payment', records: 12 },
    ]);
    expect(org.statements).toEqual([
      `SELECT Id FROM Invoice__c LIMIT ${OWN_OBJECT_COUNT_BOUND}`,
      `SELECT Id FROM Payment__c LIMIT ${OWN_OBJECT_COUNT_BOUND}`,
    ]);
  });

  it('lists an object the org refused to count without its records: not as an empty one', async () => {
    const org = orgOf([custom('Invoice__c'), custom('Payment__c')], {
      Invoice__c: new Error('INSUFFICIENT_ACCESS'),
      Payment__c: 0,
    });

    const own = await readOrgOwnObjects(org);

    expect(own).toEqual([
      { apiName: 'Invoice__c', label: 'Invoice' },
      { apiName: 'Payment__c', label: 'Payment', records: 0 },
    ]);
  });

  it('counts the first objects in name order only, and lists the others without their records', async () => {
    const names = Array.from(
      { length: OWN_OBJECTS_COUNTED + 2 },
      (_, i) => `Obj${String(i).padStart(3, '0')}__c`,
    );
    const org = orgOf(names.map((name) => custom(name)).reverse(), {});

    const own = await readOrgOwnObjects(org);

    expect(org.statements).toHaveLength(OWN_OBJECTS_COUNTED);
    expect(own).toHaveLength(OWN_OBJECTS_COUNTED + 2);
    expect(own[OWN_OBJECTS_COUNTED - 1].records).toBe(0);
    expect(own[OWN_OBJECTS_COUNTED]).toEqual({
      apiName: names[OWN_OBJECTS_COUNTED],
      label: names[OWN_OBJECTS_COUNTED].replace(/__c$/, ''),
    });
  });

  it("reads the org's namespace, and counts its own objects named with it", async () => {
    const org = orgOf([custom('acme__Invoice__c'), custom('other__Party__c')], {}, 'acme');

    const own = await readOrgOwnObjects(org);

    expect(own).toEqual([{ apiName: 'acme__Invoice__c', label: 'acme__Invoice', records: 0 }]);
  });

  it('leaves every namespaced object out when the org will not say its namespace', async () => {
    const org = orgOf([custom('acme__Invoice__c'), custom('Invoice__c')], {});
    vi.mocked(org.query).mockRejectedValueOnce(new Error('INVALID_TYPE'));

    const own = await readOrgOwnObjects(org);

    expect(own.map((object) => object.apiName)).toEqual(['Invoice__c']);
  });

  it('sends no count to an org without objects of its own', async () => {
    const org = orgOf([{ name: 'Account', label: 'Account', custom: false, createable: true }], {});

    expect(await readOrgOwnObjects(org)).toEqual([]);
    expect(org.counts).not.toHaveBeenCalled();
  });
});

describe('ownObjectsOrgOf', () => {
  it("reads a jsforce connection's describe, namespace and rows, each statement answered in its order", async () => {
    const queried: string[] = [];
    const conn = {
      version: '66.0',
      describeGlobal: vi.fn(async () => ({
        sobjects: [custom('Invoice__c'), custom('Payment__c')],
      })),
      // An answer that is no composite's: the reads go one call each.
      request: vi.fn(async () => ({})),
      query: vi.fn(async (soql: string) => {
        queried.push(soql);
        if (soql.includes('Organization')) {
          return { totalSize: 1, done: true, records: [{ NamespacePrefix: null }] };
        }
        const rows = soql.includes('Payment__c') ? 3 : 0;
        return {
          totalSize: rows,
          done: true,
          records: Array.from({ length: rows }, (_, i) => ({ Id: `row${i}` })),
        };
      }),
      queryMore: vi.fn(),
    } as unknown as Connection;

    const own = await readOrgOwnObjects(ownObjectsOrgOf(conn));

    expect(own).toEqual([
      { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
      { apiName: 'Payment__c', label: 'Payment', records: 3 },
    ]);
    expect(queried).toContain(`SELECT Id FROM Payment__c LIMIT ${OWN_OBJECT_COUNT_BOUND}`);
  });
});
