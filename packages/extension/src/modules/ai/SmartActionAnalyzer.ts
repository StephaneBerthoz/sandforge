import type { Connection } from 'jsforce';
import type {
  OrgOwnObject,
  SmartActionRecommendation,
  SmartActionType,
  OrgRecordCounts,
} from '@sandforge/shared';
import { SAMPLE_DATA_CEILING, SMART_ACTION_OBJECTS, emptyOwnObjects } from '@sandforge/shared';

/**
 * Whether an org holds no more than sample data: under the ceiling on every
 * standard object counted and every one of its own whose records were read.
 */
function holdsSampleDataAtMost(
  counts: OrgRecordCounts,
  own: readonly OrgOwnObject[] = [],
): boolean {
  return (
    Object.values(counts).every((count) => count < SAMPLE_DATA_CEILING) &&
    own.every((object) => object.records === undefined || object.records < SAMPLE_DATA_CEILING)
  );
}

/** Dependencies injected into SmartActionAnalyzer. */
export interface SmartActionAnalyzerDeps {
  /** Retrieves a jsforce Connection for the given org ID. */
  getConnection: (orgId: string) => Promise<Connection>;
  /**
   * The org's own objects with their records (`orgOwnObjects.ts`), read on the
   * target alone. Absent, the five standard objects are all that is counted.
   */
  readOwnObjects?: (orgId: string, conn: Connection) => Promise<OrgOwnObject[]>;
}

/**
 * Org-level analyzer that determines the best next action based on
 * record counts across standard objects, and across the target's own
 * objects when it is given their reader.
 *
 * Operates at the org level and produces a single recommendation:
 * Quick Seed, Clone, Sync, or none.
 */
export class SmartActionAnalyzer {
  private readonly deps: SmartActionAnalyzerDeps;

  /** @param deps - Injected dependencies for org connection access. */
  constructor(deps: SmartActionAnalyzerDeps) {
    this.deps = deps;
  }

  /**
   * Analyze org state and produce a smart action recommendation.
   *
   * Queries record counts on 5 standard objects (Account, Contact,
   * Opportunity, Case, Lead) for the target org, and optionally the
   * source org, then applies decision logic.
   *
   * @param targetOrgId - The target org to analyze.
   * @param sourceOrgId - Optional source org for clone/sync analysis.
   * @returns A recommendation with its action, the key of its reason and the counts read.
   */
  async analyzeOrg(targetOrgId: string, sourceOrgId?: string): Promise<SmartActionRecommendation> {
    const targetConn = await this.deps.getConnection(targetOrgId);
    const [targetCounts, ownObjects] = await Promise.all([
      this.queryRecordCounts(targetConn),
      this.readOwnObjects(targetOrgId, targetConn),
    ]);

    let sourceCounts: OrgRecordCounts | undefined;
    if (sourceOrgId) {
      const sourceConn = await this.deps.getConnection(sourceOrgId);
      sourceCounts = await this.queryRecordCounts(sourceConn);
    }

    return this.decide(targetOrgId, targetCounts, sourceOrgId, sourceCounts, ownObjects);
  }

  /**
   * The target's own objects, or undefined when there is no reader or the org
   * would not answer: the recommendation then reads the standard objects
   * alone, as it did, rather than fail for a read it can do without.
   */
  private async readOwnObjects(
    orgId: string,
    conn: Connection,
  ): Promise<OrgOwnObject[] | undefined> {
    if (!this.deps.readOwnObjects) return undefined;
    try {
      return await this.deps.readOwnObjects(orgId, conn);
    } catch {
      return undefined;
    }
  }

  /**
   * Query record counts for standard objects in parallel.
   *
   * Each query is individually wrapped in try/catch so that a missing
   * object (e.g. custom org without Opportunity) returns 0 instead of
   * crashing the entire analysis.
   *
   * @param conn - The jsforce Connection to query.
   * @returns Record counts keyed by object API name.
   */
  private async queryRecordCounts(conn: Connection): Promise<OrgRecordCounts> {
    const results = await Promise.all(
      SMART_ACTION_OBJECTS.map(async (objectName) => {
        try {
          const result = await conn.query(`SELECT COUNT() FROM ${objectName}`);
          return { objectName, count: result.totalSize };
        } catch {
          return { objectName, count: 0 };
        }
      }),
    );

    const counts: OrgRecordCounts = {};
    for (const { objectName, count } of results) {
      counts[objectName] = count;
    }
    return counts;
  }

  /**
   * Apply decision logic to determine the best action.
   *
   * @param targetOrgId - Target org ID.
   * @param targetCounts - Target org record counts.
   * @param sourceOrgId - Optional source org ID.
   * @param sourceCounts - Optional source org record counts.
   * @param ownObjects - The target's own objects, when they were read.
   * @returns The recommendation.
   */
  private decide(
    targetOrgId: string,
    targetCounts: OrgRecordCounts,
    sourceOrgId?: string,
    sourceCounts?: OrgRecordCounts,
    ownObjects?: OrgOwnObject[],
  ): SmartActionRecommendation {
    const targetTotal = Object.values(targetCounts).reduce((sum: number, c: number) => sum + c, 0);

    const targetToFill = holdsSampleDataAtMost(targetCounts, ownObjects);
    // A source holding sample data at most has nothing a template does not
    // write better: two new Developer Edition orgs get Quick Seed, not a clone
    // of one's sample records into the other.
    const sourceHasData = sourceCounts !== undefined && !holdsSampleDataAtMost(sourceCounts);

    let action: SmartActionType = 'none';
    let reasonKey = '';

    if (targetToFill && sourceHasData && sourceOrgId) {
      action = 'clone';
      reasonKey = 'home.smartAction.reasonClone';
    } else if (targetToFill && targetTotal === 0) {
      action = 'quick-seed';
      reasonKey = 'home.smartAction.reasonEmpty';
    } else if (targetToFill) {
      action = 'quick-seed';
      reasonKey = 'home.smartAction.reasonSampleOnly';
    } else if (sourceHasData && sourceOrgId) {
      action = 'sync';
      reasonKey = 'home.smartAction.reasonSync';
    } else if (emptyOwnObjects(ownObjects ?? []).length > 0) {
      // A developer's org: the standard objects hold a working set, and the
      // objects built for the app hold nothing to try it on.
      action = 'quick-seed';
      reasonKey = 'home.smartAction.reasonOwnEmpty';
    }

    return {
      action,
      reasonKey,
      details: {
        targetOrgId,
        sourceOrgId,
        recordCounts: targetCounts,
        ...(sourceCounts ? { sourceRecordCounts: sourceCounts } : {}),
        ...(ownObjects ? { ownObjects } : {}),
      },
    };
  }
}
