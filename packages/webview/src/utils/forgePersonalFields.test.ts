import { describe, expect, it } from 'vitest';
import type {
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';
import {
  graphAsRead,
  graphToReadAgain,
  leftAsReadBy,
  leftUnsaidBy,
  personalFieldsLeft,
  personalFieldsPicked,
  personalFieldsReadAfter,
  personalFieldsReadSaid,
  withClassificationBefore,
  withFieldsOfRun,
  withPersonalFieldsRead,
} from './forgePersonalFields';

function node(objectApiName: string, fields: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 40,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: ['Email', 'Phone'],
    anonymizeFields: ['Email'],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 30,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...fields,
  };
}

function graphOf(...nodes: ForgeGraphNode[]): ForgeGraph {
  return {
    nodes,
    edges: [],
    totalRecords: 3,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 1,
  };
}

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '003000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

/** What the source org says of a field an admin classified. */
const CLASSIFIED = { complianceGroups: ['GDPR'], classification: 'PII' as const };

describe('graphToReadAgain', () => {
  it('keeps the objects and what was counted of them, and says nothing of their fields', () => {
    const again = graphToReadAgain({
      ...graphOf(
        node('Contact', {
          leftOutByUser: true,
          piiFieldFacts: { Email: { type: 'email' } },
          orgClassified: { Phone: { complianceGroups: ['PII'], classification: 'PII' } },
          optOuts: ['HasOptedOutOfEmail'],
        }),
      ),
      classification: { requests: 1, refused: [] },
    });

    expect(again).toEqual(
      graphOf(
        node('Contact', {
          leftOutByUser: true,
          fieldCount: 0,
          piiFields: [],
          anonymizeFields: [],
        }),
      ),
    );
    expect(again).not.toHaveProperty('classification');
    expect(again.nodes[0]).not.toHaveProperty('orgClassified');
  });

  it('has an object that failed in that run read again as the others', () => {
    // The read leaves out an object in error, whose describe the discovery saw refused.
    const [again] = graphToReadAgain(graphOf(node('Contact', { status: 'error' }))).nodes;

    expect(again?.status).toBe('idle');
  });
});

describe('the read of the personal fields of a graph no discovery named them on', () => {
  const unread = { piiFields: [], anonymizeFields: [], fieldCount: 0 };
  const graph = graphOf(
    node('Contact', unread),
    node('Lead', unread),
    node('Case', { ...unread, included: false }),
  );
  const under = { reading: true, notRead: [] };

  it('ends on the objects the answer names, or on those it was to read when it failed', () => {
    expect(personalFieldsReadAfter(under, graph, ['Lead'])).toEqual({
      reading: false,
      notRead: ['Lead'],
    });
    expect(personalFieldsReadAfter(under, graph, undefined).notRead).toEqual([
      'Contact',
      'Lead',
      'Case',
    ]);
    // Asked again for one object, a failure says nothing of the others.
    expect(
      personalFieldsReadAfter({ reading: true, notRead: ['Lead'] }, graph, undefined).notRead,
    ).toEqual(['Lead']);
  });

  it('says nothing of an object still to be read, though a simulation counted its fields', () => {
    const counted = graphOf(
      node('Contact', { ...unread, fieldCount: 12 }),
      node('Lead', {
        fieldCount: 9,
        piiFields: ['Badge__c'],
        anonymizeFields: ['Badge__c'],
        orgClassified: { Badge__c: CLASSIFIED },
      }),
      node('Case'),
    );
    const counts = (read: Parameters<typeof graphAsRead>[1]): number[] =>
      graphAsRead(counted, read).nodes.map((n) => n.fieldCount);

    expect(counts(under)).toEqual([0, 0, 40]);
    expect(counts({ reading: false, notRead: ['Lead'] })).toEqual([12, 0, 40]);
    // Read, or discovered: an object with no personal field says it was described.
    expect(graphAsRead(counted, { reading: false, notRead: [] })).toBe(counted);
    expect(graphAsRead(counted, null)).toBe(counted);
  });

  it('has nothing to say of a graph discovered, nor once every object the run writes was read', () => {
    expect(personalFieldsReadSaid(null, graph, null)).toBeNull();
    expect(personalFieldsReadSaid({ reading: false, notRead: [] }, graph, null)).toBeNull();
    expect(personalFieldsReadSaid({ reading: false, notRead: ['Case'] }, graph, null)).toBeNull();
    expect(personalFieldsReadSaid(under, graph, null)).toEqual({
      reading: true,
      notRead: [],
      unticked: [],
    });
  });

  it('names the fields unticked there, but one the org classifies, which stays unticked', () => {
    const classified = graphOf(node('Contact', { ...unread, piiFields: ['Phone'] }), node('Lead'));

    expect(
      personalFieldsReadSaid({ reading: false, notRead: ['Contact'] }, classified, {
        Contact: ['Phone', 'MobilePhone'],
        Lead: ['Email'],
      }),
    ).toEqual({ reading: false, notRead: ['Contact'], unticked: ['Contact.MobilePhone'] });
  });
});

describe('leftAsReadBy', () => {
  const run = (
    config: Partial<ForgeConfig> = {},
  ): Pick<ForgeExecutionResult, 'config' | 'graph' | 'sourceOrgId'> => ({
    graph: graphOf(node('Contact'), node('Lead', { anonymizeFields: ['Email', 'Phone'] })),
    sourceOrgId: 'org-src',
    config: { ...CONFIG, ...config },
  });

  it('names the fields the person took out of a run of the same org, in the same mode', () => {
    expect(leftAsReadBy(run(), CONFIG)).toEqual({ Contact: ['Phone'] });
    expect(leftAsReadBy(run({ anonymizationMode: 'standard' }), CONFIG)).toEqual({
      Contact: ['Phone'],
    });
  });

  it('names none of a run in another mode, that anonymized nothing, of another org, or that kept no config', () => {
    expect(leftAsReadBy(run(), { ...CONFIG, anonymizationMode: 'everything' })).toEqual({});
    expect(leftAsReadBy(run({ anonymizePII: false }), CONFIG)).toEqual({});
    expect(leftAsReadBy({ ...run(), sourceOrgId: 'org-other' }, CONFIG)).toEqual({});
    expect(leftAsReadBy({ ...run(), config: undefined }, CONFIG)).toEqual({});
  });

  it('names none of a run that selected no field but those the org classifies, which nobody unticked', () => {
    const none = { ...run(), graph: graphOf(node('Contact', { anonymizeFields: [] })) };
    expect(leftAsReadBy(none, CONFIG)).toEqual({});
    const classified = node('Contact', {
      piiFields: ['Email', 'Phone', 'Badge__c'],
      anonymizeFields: ['Badge__c'],
      orgClassified: { Badge__c: CLASSIFIED },
    });
    const spoiled = { ...run(), graph: graphOf(classified) };
    expect(leftAsReadBy(spoiled, CONFIG)).toEqual({});
    // The run that takes its graph again anonymizes them, and Review names them.
    expect(leftUnsaidBy(spoiled, CONFIG)).toEqual({ Contact: ['Email', 'Phone'] });
    expect(leftUnsaidBy(none, CONFIG)).toEqual({ Contact: ['Email', 'Phone'] });
  });

  it('names every field unticked of a run that says who left them, though all it selected is classified, or nothing is', () => {
    const said = (over: Partial<ForgeGraphNode>) => ({
      ...run(),
      graph: { ...graphOf(node('Contact', over)), leftAsChosen: true as const },
    });

    expect(leftAsReadBy(said({ orgClassified: { Email: CLASSIFIED } }), CONFIG)).toEqual({
      Contact: ['Phone'],
    });
    const none = said({ piiFields: ['Email'], anonymizeFields: [] });
    expect(leftAsReadBy(none, CONFIG)).toEqual({ Contact: ['Email'] });
    expect(leftUnsaidBy(none, CONFIG)).toEqual({});
  });

  it('takes a field SandForge recognizes for a choice in a run of an earlier version, classified by the org or not', () => {
    const classified = node('Contact', { orgClassified: { Email: CLASSIFIED } });

    expect(leftAsReadBy({ ...run(), graph: graphOf(classified) }, CONFIG)).toEqual({
      Contact: ['Phone'],
    });
  });

  it('takes those of a run in the mode everything from its graph alone when that one says who left them', () => {
    const everything: ForgeConfig = { ...CONFIG, anonymizationMode: 'everything' };
    const before = run({ anonymizationMode: 'everything' });
    // Kept by a version that did not say so, a field may have been left by no one.
    expect(leftAsReadBy(before, everything)).toEqual({});
    expect(leftUnsaidBy(before, everything)).toEqual({ Contact: ['Phone'] });

    const said = { ...before, graph: { ...before.graph, leftAsChosen: true as const } };
    expect(leftAsReadBy(said, everything)).toEqual({ Contact: ['Phone'] });
    expect(leftUnsaidBy(said, everything)).toEqual({});
  });

  it('leaves nothing unsaid of a standard run, nor of one that says nothing of this one', () => {
    expect(leftUnsaidBy(run(), CONFIG)).toEqual({});
    expect(leftUnsaidBy(run({ anonymizationMode: 'everything' }), CONFIG)).toEqual({});
  });
});

describe('personalFieldsPicked', () => {
  it('counts what the run takes, and names what it writes as the source holds it, by object', () => {
    const picked = personalFieldsPicked(
      graphOf(node('Contact'), node('Lead', { anonymizeFields: ['Email', 'Phone'] })),
    );

    expect(picked).toEqual({
      found: 4,
      anonymized: 3,
      left: [{ objectApiName: 'Contact', fields: ['Phone'] }],
    });
    expect(personalFieldsLeft(picked)).toBe(1);
  });

  it('counts nothing of an object left out of the run, nor as copied a field its rows leave out', () => {
    expect(
      personalFieldsPicked(graphOf(node('Contact'), node('Lead', { included: false })), {
        Contact: ['Phone'],
      }),
    ).toEqual({ found: 2, anonymized: 1, left: [] });
    expect(personalFieldsPicked(null)).toEqual({ found: 0, anonymized: 0, left: [] });
  });
});

describe('withPersonalFieldsRead', () => {
  const unread = node('Contact', { fieldCount: 0, piiFields: [], anonymizeFields: [] });
  const read = graphOf(
    node('Contact', { fieldCount: 41, piiFieldFacts: { Email: { type: 'email' } } }),
  );

  it('selects what was read, but for what is left as it is, when the run anonymizes', () => {
    const [contact] = withPersonalFieldsRead(graphOf(unread), read, true, {
      Contact: ['Phone'],
    }).nodes;

    expect(contact).toMatchObject({
      fieldCount: 41,
      piiFields: ['Email', 'Phone'],
      piiFieldFacts: { Email: { type: 'email' } },
      anonymizeFields: ['Email'],
    });
  });

  it('names the opt-outs of an object read again, one with no personal field among them', () => {
    const optOuts = ['HasOptedOutOfEmail'];
    const chosen = graphOf(node('Contact', { fieldCount: 0, piiFields: [], optOuts }));

    expect(withPersonalFieldsRead(graphOf(unread), chosen, true).nodes[0]).toMatchObject({
      piiFields: [],
      anonymizeFields: [],
      optOuts,
    });
  });

  it('names what was read and selects none of it when the run does not anonymize', () => {
    const [contact] = withPersonalFieldsRead(graphOf(unread), read, false).nodes;

    expect(contact?.piiFields).toEqual(['Email', 'Phone']);
    expect(contact?.anonymizeFields).toEqual([]);
  });

  it('adds them to those the org classifies, and to an object a run counted the fields of meanwhile', () => {
    const [contact] = withPersonalFieldsRead(
      graphOf(
        node('Contact', {
          fieldCount: 12,
          piiFields: ['Badge__c'],
          anonymizeFields: ['Badge__c'],
          orgClassified: { Badge__c: CLASSIFIED },
        }),
      ),
      read,
      true,
    ).nodes;

    expect(contact).toMatchObject({
      fieldCount: 12,
      piiFields: ['Badge__c', 'Email', 'Phone'],
      anonymizeFields: ['Badge__c', 'Email', 'Phone'],
    });
  });

  it('keeps a node that names its personal fields, and one nothing was read of', () => {
    const graph = graphOf(node('Contact', { piiFields: ['Fax'], anonymizeFields: [] }), unread);

    expect(withPersonalFieldsRead(graph, read, true).nodes[0]).toBe(graph.nodes[0]);
    expect(withPersonalFieldsRead(graph, graphOf(node('Lead')), true)).toEqual(graph);
  });
});

describe('withClassificationBefore', () => {
  const now = {
    objects: [],
    requests: 1,
    refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
  };

  it('adds a read to those before it, with the objects each was of', () => {
    const before = {
      readFor: ['Contact'],
      requests: 2,
      refused: [{ objectApiName: 'Contact', message: 'INVALID_TYPE' }],
    };

    expect(withClassificationBefore(before, now, ['Lead'])).toMatchObject({
      readFor: ['Contact', 'Lead'],
      requests: 3,
      refused: [
        { objectApiName: 'Contact', message: 'INVALID_TYPE' },
        { objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' },
      ],
    });
  });

  it('says nothing of the objects of a read that does not name them', () => {
    expect(withClassificationBefore(undefined, now)).not.toHaveProperty('readFor');
  });

  it('names once an object whose read fails again, with what its last one was refused for', () => {
    const before = {
      requests: 0,
      refused: [
        { objectApiName: 'Contact', message: 'INVALID_TYPE' },
        { objectApiName: 'Lead', message: 'INVALID_SESSION_ID' },
      ],
    };
    const refused = [
      { objectApiName: 'Contact', message: 'INVALID_TYPE' },
      { objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' },
    ];

    // A read that never left names none of its objects as read.
    expect(withClassificationBefore(before, now, []).refused).toEqual(refused);
    expect(withClassificationBefore(before, now, ['Lead']).refused).toEqual(refused);
  });
});

describe('withFieldsOfRun', () => {
  const shown = graphOf(
    node('Contact', { anonymizeFields: [], status: 'done' }),
    node('Lead', { anonymizeFields: [] }),
  );
  const facts = { Email: { type: 'email' } } as unknown as ForgeGraphNode['piiFieldFacts'];
  const ran = graphOf(
    node('Contact', {
      piiFields: ['Email', 'Phone', 'LastName'],
      anonymizeFields: ['Email', 'Phone', 'LastName'],
      piiFieldFacts: facts,
    }),
  );

  it('gives the graph on screen the fields of the run that ended, and leaves the rest of it', () => {
    const graph = withFieldsOfRun(shown, { graph: { ...ran, leftAsChosen: true } });

    expect(graph?.nodes[0]).toEqual({
      ...shown.nodes[0],
      piiFields: ['Email', 'Phone', 'LastName'],
      anonymizeFields: ['Email', 'Phone', 'LastName'],
      piiFieldFacts: facts,
    });
    // An object the run's graph does not hold keeps its own.
    expect(graph?.nodes[1]).toEqual(shown.nodes[1]);
  });

  it('leaves it as it is after a run that does not say which it left, or none', () => {
    expect(withFieldsOfRun(shown, { graph: ran })).toBe(shown);
    expect(withFieldsOfRun(shown, undefined)).toBe(shown);
    expect(withFieldsOfRun(null, { graph: { ...ran, leftAsChosen: true } })).toBeNull();
  });
});
