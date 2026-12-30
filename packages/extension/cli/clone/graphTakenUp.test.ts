import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import {
  GraphDiscoveryService,
  type GraphDiscoveryDeps,
  type ObjectDescribe,
} from '../../src/modules/forge/GraphDiscoveryService.js';
import { forgeRunFingerprint } from '../../src/modules/forge/runFingerprint.js';
import { graphTakenUp, sinceJson, sinceLines } from './graphTakenUp.js';

/** A lookup of an object, as its describe lists it. */
const lookup = (name: string, to: string) => ({
  name,
  type: 'reference',
  referenceTo: [to],
  relationshipName: name.replace(/Id$/, ''),
  isMasterDetail: false,
  createable: true,
  updateable: true,
});

/** What an object's describe says: its lookups, and the children it lists. */
function described(
  name: string,
  lookups: Array<[field: string, to: string]>,
  children: Array<[childSObject: string, field: string, relationshipName: string]> = [],
): ObjectDescribe {
  return {
    name,
    fields: [
      { name: 'Id', type: 'id', referenceTo: [], relationshipName: null, isMasterDetail: false },
      ...lookups.map(([field, to]) => lookup(field, to)),
    ],
    childRelationships: children.map(([childSObject, field, relationshipName]) => ({
      childSObject,
      field,
      relationshipName,
      isCascadeDelete: false,
    })),
  };
}

/*
 * The events of an account as an org describes them. The attendees list the
 * flows' records as a child under no name, and the flows' records name no
 * parent of their own: that link is read of the attendees alone. The flows'
 * records themselves are listed by the account too.
 */
const DESCRIBES: Record<string, ObjectDescribe> = {
  Account: described(
    'Account',
    [],
    [
      ['Event', 'AccountId', 'Events'],
      ['FlowRecordRelation', 'RelatedRecordId', 'FlowRecords'],
      ['Contact', 'AccountId', 'Contacts'],
    ],
  ),
  Event: described(
    'Event',
    [['AccountId', 'Account']],
    [['EventRelation', 'EventId', 'Attendees']],
  ),
  EventRelation: described(
    'EventRelation',
    [['EventId', 'Event']],
    [['FlowRecordRelation', 'RelatedRecordId', '']],
  ),
  FlowRecordRelation: described('FlowRecordRelation', []),
  Contact: described('Contact', [['AccountId', 'Account']]),
};

/** The same, with an object only the attendees lead to. */
const WITH_NOTES: Record<string, ObjectDescribe> = {
  ...DESCRIBES,
  EventRelation: described(
    'EventRelation',
    [['EventId', 'Event']],
    [
      ['FlowRecordRelation', 'RelatedRecordId', ''],
      ['AttendeeNote__c', 'Attendee__c', 'Notes__r'],
    ],
  ),
  AttendeeNote__c: described('AttendeeNote__c', [['Attendee__c', 'EventRelation']]),
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001S00000000001AAA',
  depth: 'full',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};

const FULL = {
  Account: 1,
  Event: 2,
  EventRelation: 3,
  AttendeeNote__c: 1,
  FlowRecordRelation: 1,
  Contact: 2,
};

/** Discovery of a source whose tables hold `counts`; one not in them is refused its count. */
async function discover(
  counts: Record<string, number>,
  { describes = DESCRIBES, maxNodes }: { describes?: typeof DESCRIBES; maxNodes?: number } = {},
): Promise<ForgeGraph> {
  const deps: GraphDiscoveryDeps = {
    describeObject: vi.fn(async (_org: string, name: string) => describes[name]!),
    queryCount: vi.fn(async (_org: string, soql: string) => {
      const count = counts[/ FROM (\w+)/.exec(soql)?.[1] ?? ''];
      if (count === undefined) {
        throw Object.assign(new Error('INSUFFICIENT_ACCESS'), {
          errorCode: 'INSUFFICIENT_ACCESS',
        });
      }
      return count;
    }),
    detectPII: () => [],
    describeGlobal: async () =>
      Object.keys(describes).map((name) => ({
        name,
        keyPrefix: name === 'Account' ? '001' : 'a0A',
      })),
  };
  return new GraphDiscoveryService(deps).discover(
    CONFIG,
    maxNodes === undefined ? undefined : { maxNodes },
  );
}

const linksOf = (graph: ForgeGraph): string[] =>
  graph.edges.map((edge) => `${edge.sourceObject}>${edge.targetObject}|${edge.relationshipName}`);
const includedIn = (graph: ForgeGraph): string[] =>
  graph.nodes.filter((node) => node.included).map((node) => node.objectApiName);

/** An object of a graph, as counted, read by the run unless `extra` says otherwise. */
function node(
  objectApiName: string,
  recordCount: number,
  extra: Partial<ForgeGraphNode> = {},
): ForgeGraphNode {
  return {
    objectApiName,
    recordCount,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: recordCount > 0,
    piiFields: [],
    anonymizeFields: [],
    level: 1,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...extra,
  };
}

function graphOf(nodes: ForgeGraphNode[], extra: Partial<ForgeGraph> = {}): ForgeGraph {
  return {
    nodes,
    edges: [],
    totalRecords: nodes.reduce((sum, { recordCount }) => sum + recordCount, 0),
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
    ...extra,
  };
}

describe('discovery of a source one of whose tables was emptied since', () => {
  it('no longer gives the link that table alone lists, though every object is the same', async () => {
    const begun = await discover(FULL);
    const now = await discover({ ...FULL, EventRelation: 0 });

    const names = ({ nodes }: ForgeGraph): string[] => nodes.map((n) => n.objectApiName);
    expect(names(now)).toEqual(names(begun));
    expect(linksOf(begun).filter((link) => !linksOf(now).includes(link))).toEqual([
      'EventRelation>FlowRecordRelation|',
    ]);
    expect(linksOf(now).filter((link) => !linksOf(begun).includes(link))).toEqual([]);
    expect(forgeRunFingerprint(now, {})).not.toBe(forgeRunFingerprint(begun, {}));
  });

  it('no longer gives the object it alone led to', async () => {
    const now = await discover({ ...FULL, EventRelation: 0 }, { describes: WITH_NOTES });

    expect(includedIn(await discover(FULL, { describes: WITH_NOTES }))).toContain(
      'AttendeeNote__c',
    );
    expect(now.nodes.map((n) => n.objectApiName)).not.toContain('AttendeeNote__c');
  });

  it('gives its place, past the most objects it takes, to one it had left', async () => {
    const begun = await discover(FULL, { maxNodes: 3 });
    const now = await discover({ ...FULL, Event: 0 }, { maxNodes: 3 });

    expect(includedIn(begun)).toEqual(['Account', 'Event', 'FlowRecordRelation']);
    expect(includedIn(now)).toEqual(['Account', 'FlowRecordRelation', 'Contact']);

    const { graph, since } = graphTakenUp(begun, now);
    expect(includedIn(graph)).toEqual(includedIn(begun));
    expect(since).toEqual([
      { objectApiName: 'Event', change: 'emptied', recordsThen: 2, recordsNow: 0, read: true },
      { objectApiName: 'Contact', change: 'reached', recordsNow: 2, read: false },
    ]);
  });
});

describe('graphTakenUp', () => {
  it('goes on with the objects and the links the run began with, a table emptied since among them', async () => {
    const begun = await discover(FULL, { describes: WITH_NOTES });
    const now = await discover({ ...FULL, EventRelation: 0 }, { describes: WITH_NOTES });

    const { graph, since } = graphTakenUp(begun, now);

    expect(graph.edges).toEqual(begun.edges);
    expect(includedIn(graph)).toEqual(includedIn(begun));
    expect(forgeRunFingerprint(graph, {})).toBe(forgeRunFingerprint(begun, {}));
    expect(since).toEqual([
      {
        objectApiName: 'EventRelation',
        change: 'emptied',
        recordsThen: 3,
        recordsNow: 0,
        read: true,
      },
      { objectApiName: 'AttendeeNote__c', change: 'notReached', recordsThen: 1, read: true },
    ]);
  });

  it('gives back the graph the run began with, and says nothing, of a source that did not move', async () => {
    const begun = await discover(FULL);

    const { graph, since } = graphTakenUp(begun, await discover(FULL));

    expect(since).toEqual([]);
    expect(graph).toEqual(begun);
  });

  it('reads a table that was empty then and holds records now, with the links found since', async () => {
    const begun = await discover({ ...FULL, EventRelation: 0 }, { describes: WITH_NOTES });
    const now = await discover(FULL, { describes: WITH_NOTES });

    const { graph, since } = graphTakenUp(begun, now);

    expect(includedIn(graph)).toEqual([
      'Account',
      'Event',
      'FlowRecordRelation',
      'Contact',
      'EventRelation',
    ]);
    expect(linksOf(graph)).toContain('EventRelation>FlowRecordRelation|');
    // Behind it, an object the run never set out to read: left out, and said.
    expect(linksOf(graph)).not.toContain('EventRelation>AttendeeNote__c|Notes__r');
    expect(graph.totalRecords).toBe(9);
    expect(since).toEqual([
      {
        objectApiName: 'EventRelation',
        change: 'filled',
        recordsThen: 0,
        recordsNow: 3,
        read: true,
      },
      { objectApiName: 'AttendeeNote__c', change: 'reached', recordsNow: 1, read: false },
    ]);
  });

  it('reads one whose count an org refused then and gives now, and keeps one it refuses now', async () => {
    const without = await discover(
      Object.fromEntries(Object.entries(FULL).filter(([name]) => name !== 'Contact')),
    );
    expect(includedIn(without)).not.toContain('Contact');

    const opened = graphTakenUp(without, await discover(FULL));
    expect(includedIn(opened.graph)).toContain('Contact');
    expect(opened.since).toEqual([
      { objectApiName: 'Contact', change: 'opened', recordsNow: 2, read: true },
    ]);

    const closed = graphTakenUp(await discover(FULL), without);
    expect(includedIn(closed.graph)).toContain('Contact');
    expect(closed.graph.nodes.find((n) => n.objectApiName === 'Contact')?.errors).toEqual([]);
    expect(closed.since).toEqual([
      { objectApiName: 'Contact', change: 'notReached', recordsThen: 2, read: true },
    ]);
  });

  it('keeps out of a sample a table its plan holds nothing of', () => {
    const begun = graphOf([node('Account', 1), node('Task', 0)]);
    const now = graphOf([node('Account', 1), node('Task', 4), node('Note__c', 2)]);

    const { graph, since } = graphTakenUp(begun, now, { sampled: true });

    expect(includedIn(graph)).toEqual(['Account']);
    expect(since).toEqual([
      { objectApiName: 'Task', change: 'filled', recordsThen: 0, recordsNow: 4, read: false },
      { objectApiName: 'Note__c', change: 'reached', recordsNow: 2, read: false },
    ]);
  });

  it('leaves what the user left out to the line, which says it again', () => {
    const begun = graphOf([
      node('Account', 1),
      node('Task', 4, { included: false, leftOutByUser: true }),
      node('Case', 2, { included: false, leftOutByUser: true }),
    ]);

    const { graph, since } = graphTakenUp(begun, graphOf([node('Account', 1), node('Task', 5)]));

    // Neither is out of the graph: one the line no longer names would be taken.
    expect(includedIn(graph)).toEqual(['Account', 'Task', 'Case']);
    expect(since).toEqual([]);
  });

  it('keeps an object the run wrote records of in a graph that left it out', () => {
    const begun = graphOf([node('Account', 1), node('Task', 0)]);

    const { graph } = graphTakenUp(begun, begun, { wrote: new Set(['Task']) });

    expect(includedIn(graph)).toEqual(['Account', 'Task']);
  });

  it('takes, of the whole org, a table filled since and one opened since, never an object made since', () => {
    const begun = graphOf([node('Account', 1), node('Lead', 3)], {
      leftOut: [
        { objectApiName: 'Case', reason: 'empty' },
        { objectApiName: 'Task', reason: 'missingInTarget' },
        { objectApiName: 'Order', reason: 'empty' },
      ],
    });
    const now = graphOf(
      [node('Account', 1), node('Case', 2), node('Task', 5), node('Made__c', 1)],
      { leftOut: [{ objectApiName: 'Lead', reason: 'empty' }] },
    );

    const { graph, since } = graphTakenUp(begun, now);

    expect(includedIn(graph)).toEqual(['Account', 'Lead', 'Case', 'Task']);
    expect(graph.leftOut).toEqual([{ objectApiName: 'Order', reason: 'empty' }]);
    expect(since).toEqual([
      { objectApiName: 'Lead', change: 'emptied', recordsThen: 3, recordsNow: 0, read: true },
      { objectApiName: 'Case', change: 'filled', recordsThen: 0, recordsNow: 2, read: true },
      { objectApiName: 'Task', change: 'opened', recordsNow: 5, read: true },
      { objectApiName: 'Made__c', change: 'reached', recordsNow: 1, read: false },
    ]);
  });
});

describe('what a run taken up says of its source', () => {
  it('names each object once, with its records and what becomes of it', () => {
    const lines = sinceLines(
      [
        {
          objectApiName: 'EventRelation',
          change: 'emptied',
          recordsThen: 3,
          recordsNow: 0,
          read: true,
        },
        { objectApiName: 'Task', change: 'filled', recordsThen: 0, recordsNow: 3, read: true },
        { objectApiName: 'Made__c', change: 'reached', recordsNow: 1, read: false },
        { objectApiName: 'Gone__c', change: 'notReached', recordsThen: 2, read: true },
        { objectApiName: 'Hidden__c', change: 'opened', read: true },
      ],
      'SRC',
    );

    expect(lines).toEqual([
      'what changed in SRC since the run began, by object, with their records:',
      '  hold no record now, and held some; there is nothing left to read of them: EventRelation (3)',
      '  hold records now, and held none; the run reads them too: Task (3)',
      '  can be copied now, and could not be; the run reads them too: Hidden__c',
      '  not reached or not counted by discovery now; the run reads them all the same: Gone__c (2)',
      '  reached by discovery now, and not then; the run leaves them out, as it began: Made__c (1)',
    ]);
  });

  it('names the first ten of many, and counts the rest', () => {
    const emptied = Array.from({ length: 13 }, (_, i) => ({
      objectApiName: `Table${i}__c`,
      change: 'emptied' as const,
      recordsThen: i + 1,
      recordsNow: 0,
      read: true,
    }));

    const [, line = ''] = sinceLines(emptied, 'SRC');

    expect(line).toContain('Table9__c (10) and 3 more');
    expect(line).not.toContain('Table10__c');
  });

  it('says nothing of a source that did not move', () => {
    expect(sinceLines([], 'SRC')).toEqual([]);
    expect(sinceJson([])).toEqual({});
  });
});
