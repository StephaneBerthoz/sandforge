import { describe, it, expect, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { OWN_OBJECT_COUNT_BOUND, SAMPLE_DATA_CEILING, type OrgOwnObject } from '@sandforge/shared';
import { SmartActionAnalyzer } from './SmartActionAnalyzer';
import type { SmartActionAnalyzerDeps } from './SmartActionAnalyzer';

/** Creates a mock jsforce Connection that returns configured counts. */
function createMockConnection(counts: Record<string, number>): Connection {
  return {
    query: vi.fn().mockImplementation((soql: string) => {
      for (const [obj, count] of Object.entries(counts)) {
        if (soql.includes(obj)) {
          return Promise.resolve({ totalSize: count, done: true, records: [] });
        }
      }
      return Promise.resolve({ totalSize: 0, done: true, records: [] });
    }),
  } as unknown as Connection;
}

/** Creates a mock connection that throws on specific objects. */
function createFailingConnection(failOn: string[]): Connection {
  return {
    query: vi.fn().mockImplementation((soql: string) => {
      for (const obj of failOn) {
        if (soql.includes(obj)) {
          return Promise.reject(new Error(`Object ${obj} does not exist`));
        }
      }
      return Promise.resolve({ totalSize: 0, done: true, records: [] });
    }),
  } as unknown as Connection;
}

describe('SmartActionAnalyzer', () => {
  it('should recommend quick-seed when target is empty and no source', async () => {
    const emptyCounts = { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 };
    const mockConn = createMockConnection(emptyCounts);
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(mockConn),
    };

    const analyzer = new SmartActionAnalyzer(deps);
    const result = await analyzer.analyzeOrg('target-org-1');

    expect(result.action).toBe('quick-seed');
    expect(result.reasonKey).toBe('home.smartAction.reasonEmpty');
    expect(result.details.targetOrgId).toBe('target-org-1');
    expect(result.details.recordCounts).toEqual(emptyCounts);
  });

  it('should recommend clone when source has data and target is empty', async () => {
    const emptyCounts = { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 };
    const sourceCounts = { Account: 150, Contact: 300, Opportunity: 50, Case: 10, Lead: 200 };

    const targetConn = createMockConnection(emptyCounts);
    const sourceConn = createMockConnection(sourceCounts);

    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockImplementation((orgId: string) => {
        if (orgId === 'target-org') return Promise.resolve(targetConn);
        return Promise.resolve(sourceConn);
      }),
    };

    const analyzer = new SmartActionAnalyzer(deps);
    const result = await analyzer.analyzeOrg('target-org', 'source-org');

    expect(result.action).toBe('clone');
    expect(result.reasonKey).toBe('home.smartAction.reasonClone');
    expect(result.details.sourceOrgId).toBe('source-org');
    // The panel says why from what was counted, in both orgs.
    expect(result.details.sourceRecordCounts).toEqual(sourceCounts);
  });

  it('should recommend sync when both orgs have data', async () => {
    const targetCounts = { Account: 50, Contact: 100, Opportunity: 10, Case: 5, Lead: 30 };
    const sourceCounts = { Account: 200, Contact: 400, Opportunity: 80, Case: 20, Lead: 150 };

    const targetConn = createMockConnection(targetCounts);
    const sourceConn = createMockConnection(sourceCounts);

    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockImplementation((orgId: string) => {
        if (orgId === 'target-org') return Promise.resolve(targetConn);
        return Promise.resolve(sourceConn);
      }),
    };

    const analyzer = new SmartActionAnalyzer(deps);
    const result = await analyzer.analyzeOrg('target-org', 'source-org');

    expect(result.action).toBe('sync');
    expect(result.reasonKey).toBe('home.smartAction.reasonSync');
  });

  it('should return none when target has data and no source provided', async () => {
    const targetCounts = { Account: 50, Contact: 100, Opportunity: 10, Case: 5, Lead: 30 };
    const mockConn = createMockConnection(targetCounts);

    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(mockConn),
    };

    const analyzer = new SmartActionAnalyzer(deps);
    const result = await analyzer.analyzeOrg('target-org');

    expect(result.action).toBe('none');
    expect(result.reasonKey).toBe('');
    expect(result.details.sourceRecordCounts).toBeUndefined();
  });

  it('sends no score and no English reason: the panel says why from the counts', async () => {
    // A fixed number per rule read as a measured "90% confidence", and the
    // English reason stayed English in every language.
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(createMockConnection({})),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('target-org');

    expect(Object.keys(result).sort()).toEqual(['action', 'details', 'reasonKey']);
  });

  it('recommends Quick Seed to an org holding only sample data, as a new Developer Edition does', async () => {
    // A newly signed-up Developer Edition's sample data: 13 accounts, about
    // twenty contacts, thirty opportunities, twenty-odd cases and leads.
    const sampleCounts = { Account: 13, Contact: 20, Opportunity: 31, Case: 26, Lead: 22 };
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(createMockConnection(sampleCounts)),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-edition');

    expect(result.action).toBe('quick-seed');
    expect(result.reasonKey).toBe('home.smartAction.reasonSampleOnly');
    expect(result.details.targetOrgId).toBe('dev-edition');
  });

  it('recommends nothing to an org holding a working set of any one object', async () => {
    const counts = {
      Account: 13,
      Contact: 20,
      Opportunity: 31,
      Case: SAMPLE_DATA_CEILING,
      Lead: 22,
    };
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(createMockConnection(counts)),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('busy-org');

    expect(result.action).toBe('none');
  });

  it('recommends Quick Seed, not a clone, between two orgs that both hold sample data only', async () => {
    const sampleCounts = { Account: 13, Contact: 20, Opportunity: 31, Case: 26, Lead: 22 };
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(createMockConnection(sampleCounts)),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('target-de', 'source-de');

    expect(result.action).toBe('quick-seed');
  });

  it('recommends cloning into an org holding sample data from a source with real data', async () => {
    const targetConn = createMockConnection({
      Account: 13,
      Contact: 20,
      Opportunity: 31,
      Case: 26,
      Lead: 22,
    });
    const sourceConn = createMockConnection({
      Account: 900,
      Contact: 2000,
      Opportunity: 400,
      Case: 300,
      Lead: 120,
    });
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi
        .fn()
        .mockImplementation((orgId: string) =>
          Promise.resolve(orgId === 'target-de' ? targetConn : sourceConn),
        ),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('target-de', 'uat');

    expect(result.action).toBe('clone');
    expect(result.details.sourceOrgId).toBe('uat');
  });

  it('should handle query failures gracefully (count = 0 for failed objects)', async () => {
    const failConn = createFailingConnection(['Opportunity', 'Case']);
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(failConn),
    };

    const analyzer = new SmartActionAnalyzer(deps);
    const result = await analyzer.analyzeOrg('target-org');

    expect(result.action).toBe('quick-seed');
    expect(result.details.recordCounts['Opportunity']).toBe(0);
    expect(result.details.recordCounts['Case']).toBe(0);
  });
});

describe("SmartActionAnalyzer — the org's own objects", () => {
  const working = { Account: 80, Contact: 200, Opportunity: 60, Case: 50, Lead: 90 };
  const sample = { Account: 13, Contact: 20, Opportunity: 31, Case: 26, Lead: 22 };

  /** Deps over one org holding `counts`, whose own objects read as `own`. */
  function depsOf(
    counts: Record<string, number>,
    own: OrgOwnObject[] | Error,
  ): SmartActionAnalyzerDeps & { readOwnObjects: ReturnType<typeof vi.fn> } {
    return {
      getConnection: vi.fn().mockResolvedValue(createMockConnection(counts)),
      readOwnObjects: vi.fn(async () => {
        if (own instanceof Error) throw own;
        return own;
      }),
    };
  }

  it("counts the target's own objects beside the five standard ones, and hands them to the panel", async () => {
    const own: OrgOwnObject[] = [
      { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
      { apiName: 'Payment__c', label: 'Payment', records: 12 },
    ];
    const deps = depsOf(sample, own);

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org');

    expect(deps.readOwnObjects).toHaveBeenCalledWith('dev-org', expect.anything());
    expect(result.details.ownObjects).toEqual(own);
    expect(result.action).toBe('quick-seed');
  });

  it('recommends filling an org whose standard objects hold a working set and whose own objects hold none', async () => {
    const deps = depsOf(working, [
      { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
      { apiName: 'Payment__c', label: 'Payment', records: 12 },
    ]);

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org');

    expect(result.action).toBe('quick-seed');
    expect(result.reasonKey).toBe('home.smartAction.reasonOwnEmpty');
  });

  it('recommends nothing to an org holding sample data of the standard objects and a working set of its own', async () => {
    const deps = depsOf(sample, [
      { apiName: 'Invoice__c', label: 'Invoice', records: OWN_OBJECT_COUNT_BOUND },
    ]);

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org');

    expect(result.action).toBe('none');
  });

  it('takes an object whose records were not counted for neither empty nor full', async () => {
    const deps = depsOf(working, [{ apiName: 'Invoice__c', label: 'Invoice' }]);

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org');

    expect(result.action).toBe('none');
  });

  it('keeps a sync between two working orgs before the fill of own objects', async () => {
    const deps: SmartActionAnalyzerDeps = {
      getConnection: vi.fn().mockResolvedValue(createMockConnection(working)),
      readOwnObjects: vi.fn(async () => [{ apiName: 'Invoice__c', label: 'Invoice', records: 0 }]),
    };

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org', 'uat');

    expect(result.action).toBe('sync');
  });

  it('recommends from the standard objects alone when the own objects cannot be read, naming none', async () => {
    const deps = depsOf(sample, new Error('REQUEST_LIMIT_EXCEEDED'));

    const result = await new SmartActionAnalyzer(deps).analyzeOrg('dev-org');

    expect(result.action).toBe('quick-seed');
    expect(result.reasonKey).toBe('home.smartAction.reasonSampleOnly');
    expect(result.details.ownObjects).toBeUndefined();
  });
});
