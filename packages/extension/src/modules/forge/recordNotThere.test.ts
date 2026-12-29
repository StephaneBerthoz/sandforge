import { describe, expect, it } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { assertRecordThere, discoveryErrorAnswer, recordNotThere } from './recordNotThere.js';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '500AB00000AAAAAAAA',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

function graphOf(root: Partial<ForgeGraphNode>): Pick<ForgeGraph, 'nodes'> {
  return {
    nodes: [
      {
        objectApiName: 'Case',
        recordCount: 0,
        fieldCount: 20,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        errors: [],
        createableFieldCount: 15,
        estimatedSizeMB: 0,
        estimatedApiCalls: 0,
        batchStrategy: 'auto',
        ...root,
      },
    ],
  };
}

/** What `assertRecordThere` threw, and what the page is answered of it. */
function refused(config: ForgeConfig, graph: Pick<ForgeGraph, 'nodes'>): unknown {
  try {
    assertRecordThere(config, graph);
  } catch (error) {
    return { message: (error as Error).message, ...discoveryErrorAnswer(error) };
  }
  return undefined;
}

describe('a discovery from a record the source does not hold', () => {
  it('is refused by its object, never by its id, which the log would keep', () => {
    expect(refused(CONFIG, graphOf({}))).toEqual({
      message: expect.stringContaining('The Case record to clone is not in the source org'),
      code: 'RECORD_NOT_FOUND',
      retryable: true,
      extraPayload: { objectApiName: 'Case', filtered: false },
    });
    expect(JSON.stringify(refused(CONFIG, graphOf({})))).not.toContain(CONFIG.recordId);
  });

  it('says that the filter on its object may be what leaves it out, when there is one', () => {
    const filtered = { ...CONFIG, objectSoqlFilters: { Case: "Status = 'New'" } };
    expect(refused(filtered, graphOf({}))).toMatchObject({
      message: expect.stringContaining('filter on Case'),
      extraPayload: { objectApiName: 'Case', filtered: true },
    });
  });

  it('is not refused for a record that is there, or that nobody could count', () => {
    expect(refused(CONFIG, graphOf({ recordCount: 1 }))).toBeUndefined();
    expect(refused(CONFIG, graphOf({ recordCountUnknown: true }))).toBeUndefined();
    expect(
      refused(CONFIG, graphOf({ status: 'error', errors: ['Record count unavailable'] })),
    ).toBeUndefined();
  });

  it('is not said of a query, nor of a clone of the whole org, which start from no record', () => {
    const noRecord = { ...CONFIG, recordId: undefined };
    expect(recordNotThere({ ...noRecord, inputMode: 'soql' }, graphOf({}))).toBeUndefined();
    expect(recordNotThere({ ...noRecord, inputMode: 'org' }, graphOf({}))).toBeUndefined();
  });

  it('answers another error as any discovery that failed', () => {
    expect(discoveryErrorAnswer(new Error('timeout'))).toEqual({
      code: 'DISCOVER_ERROR',
      retryable: true,
    });
  });
});
