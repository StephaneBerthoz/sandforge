import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PIIScanResponse } from '@sandforge/shared';

import type { HandlerDeps } from './HandlerTypes.js';
import { answerPiiScan } from './piiScan.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

const field = (name: string, type: string) => ({ name, label: name, type, length: 80 });

/** The fields each object of the source describes. */
const FIELDS: Record<string, ReturnType<typeof field>[]> = {
  Contact: [
    field('Id', 'id'),
    field('Email', 'email'),
    // Neutral names, which the org classifies in Setup, but for the last one.
    field('Ref_9__c', 'string'),
    field('Flag_9__c', 'boolean'),
    // The Id of a record, which a sync ties to the target's: no personal value.
    field('Patient__c', 'reference'),
    field('Colour__c', 'string'),
  ],
  Product2: [field('Id', 'id'), field('ProductCode', 'string')],
};

/** What the source classifies of its contacts, one field of it hidden from the user. */
const CLASSIFIED = [
  { QualifiedApiName: 'Email', ComplianceGroup: 'GDPR' },
  { QualifiedApiName: 'Ref_9__c', ComplianceGroup: 'GDPR' },
  { QualifiedApiName: 'Flag_9__c', SecurityClassification: 'Restricted' },
  { QualifiedApiName: 'Colour__c', SecurityClassification: 'Public' },
  { QualifiedApiName: 'Hidden_9__c', ComplianceGroup: 'GDPR' },
];

/** A source whose Tooling API answers its classification, or refuses it for `refused`. */
function source(refused = false) {
  return {
    describe: vi.fn(async (name: string) => ({ name, fields: FIELDS[name] })),
    tooling: {
      query: vi.fn(async (soql: string) => {
        if (refused) throw new Error('INSUFFICIENT_ACCESS: no access to FieldDefinition');
        const records: unknown[] = /'Contact'/.test(soql)
          ? CLASSIFIED.map((of) => ({
              ...of,
              EntityDefinition: { QualifiedApiName: 'Contact' },
            }))
          : [];
        if (/'Product2'/.test(soql)) records.push(...noFieldClassified(soql).records);
        return { done: true, totalSize: records.length, records };
      }),
      queryMore: vi.fn(),
    },
  };
}

describe('answerPiiScan', () => {
  let deps: HandlerDeps;
  beforeEach(() => {
    vi.mocked(getJsforceConnection).mockReset();
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      orgManager: {},
      orgRegistry: {},
      nextId: () => String(++id),
      infraServices: { piiDetector: new PIIDetector() },
    } as unknown as HandlerDeps;
  });

  const scan = async (objectNames: string[]) => {
    await answerPiiScan(
      deps,
      inboundRequest({
        id: 'scan-1',
        type: 'precheck:pii-scan',
        timestamp: 1,
        payload: { orgId: 'org-src', objectNames },
      }),
    );
    const [answer] = vi.mocked(deps.broker.postToWebview).mock.lastCall ?? [];
    return answer as unknown as PIIScanResponse & { correlationId?: string };
  };

  it('names the fields the detector finds, then those the org alone classifies as personal', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue(source() as never);

    const answer = await scan(['Contact', 'Product2']);

    expect(answer.payload.success).toBe(true);
    const [contact, product] = answer.payload.results ?? [];
    expect(contact.piiFields.map((f) => [f.fieldName, f.classification?.complianceGroups])).toEqual(
      [
        ['Email', ['GDPR']],
        ['Ref_9__c', ['GDPR']],
        ['Flag_9__c', []],
      ],
    );
    expect(contact.piiFields[2].classification).toMatchObject({ sensitivityLevel: 'Restricted' });
    // A field the org classifies Public, and one its user is not shown, are none of them.
    expect(product).toEqual({ objectName: 'Product2', piiFields: [] });
  });

  it('names what the detector finds when the org refuses its classification, and says so of each object', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue(source(true) as never);

    const answer = await scan(['Contact', 'Product2']);

    expect(answer.payload.results).toEqual([
      {
        objectName: 'Contact',
        piiFields: [{ fieldName: 'Email', piiType: 'PII', confidence: expect.any(Number) }],
        classificationUnread: true,
      },
      { objectName: 'Product2', piiFields: [], classificationUnread: true },
    ]);
  });

  it('answers why it found nothing when the org does not answer, correlated to the request', async () => {
    vi.mocked(getJsforceConnection).mockRejectedValue(new Error('expired access/refresh token'));

    const answer = await scan(['Contact']);

    expect(answer.payload).toEqual({
      success: false,
      error: expect.stringContaining('expired access/refresh token'),
    });
    expect(answer.correlationId).toBe('scan-1');
  });
});
