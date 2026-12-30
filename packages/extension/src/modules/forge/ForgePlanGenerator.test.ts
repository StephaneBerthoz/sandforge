import { describe, it, expect } from 'vitest';
import { ForgePlanGenerator, ordersOfTheRun } from './ForgePlanGenerator.js';
import { contactRelationWriteEdgesOfTheGraph } from '../../core/common/platformRecords.js';
import type { ForgeGraph, ForgeGraphNode, ForgeGraphEdge } from '@sandforge/shared';

function makeNode(overrides: Partial<ForgeGraphNode> & { objectApiName: string }): ForgeGraphNode {
  return {
    recordCount: 100,
    fieldCount: 10,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 8,
    estimatedSizeMB: 1,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function makeGraph(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[] = []): ForgeGraph {
  return {
    nodes,
    edges,
    totalRecords: nodes.reduce((s, n) => s + n.recordCount, 0),
    estimatedSizeMB: nodes.reduce((s, n) => s + n.estimatedSizeMB, 0),
    estimatedDurationSeconds: 0,
  };
}

describe('ForgePlanGenerator', () => {
  const generator = new ForgePlanGenerator({ avgSecondsPerApiCall: 0.5 });

  describe('wave grouping', () => {
    it('should return empty plan for empty graph', () => {
      const graph = makeGraph([]);
      const plan = generator.generate(graph);

      expect(plan.waves).toEqual([]);
      expect(plan.totalRecords).toBe(0);
      expect(plan.totalApiCalls).toBe(0);
      expect(plan.estimatedDurationSeconds).toBe(0);
      expect(plan.cycleResolutions).toEqual([]);
    });

    it('should create single wave for single object', () => {
      const graph = makeGraph([makeNode({ objectApiName: 'Account', level: 0, recordCount: 50 })]);
      const plan = generator.generate(graph);

      expect(plan.waves).toHaveLength(1);
      expect(plan.waves[0].order).toBe(0);
      expect(plan.waves[0].objectApiNames).toEqual(['Account']);
      expect(plan.waves[0].totalRecords).toBe(50);
    });

    it('should group same-level objects into one wave', () => {
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 50 }),
        makeNode({ objectApiName: 'Product2', level: 0, recordCount: 30 }),
      ]);
      const plan = generator.generate(graph);

      expect(plan.waves).toHaveLength(1);
      expect(plan.waves[0].objectApiNames).toContain('Account');
      expect(plan.waves[0].objectApiNames).toContain('Product2');
      expect(plan.waves[0].totalRecords).toBe(80);
    });

    it('should create separate waves for parent/child (different levels)', () => {
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0, recordCount: 100 }),
          makeNode({ objectApiName: 'Contact', level: 1, recordCount: 200 }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.waves).toHaveLength(2);
      expect(plan.waves[0].objectApiNames).toEqual(['Account']);
      expect(plan.waves[1].objectApiNames).toEqual(['Contact']);
      expect(plan.waves[0].order).toBe(0);
      expect(plan.waves[1].order).toBe(1);
    });

    it('should handle complex 3-level graph', () => {
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0, recordCount: 100 }),
          makeNode({ objectApiName: 'Product2', level: 0, recordCount: 50 }),
          makeNode({ objectApiName: 'Contact', level: 1, recordCount: 200 }),
          makeNode({ objectApiName: 'Opportunity', level: 1, recordCount: 150 }),
          makeNode({ objectApiName: 'OpportunityLineItem', level: 2, recordCount: 300 }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Account',
            targetObject: 'Opportunity',
            relationshipName: 'Opportunities',
            type: 'lookup',
          },
          {
            sourceObject: 'Opportunity',
            targetObject: 'OpportunityLineItem',
            relationshipName: 'OpportunityLineItems',
            type: 'master-detail',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.waves).toHaveLength(3);
      expect(plan.waves[0].objectApiNames).toContain('Account');
      expect(plan.waves[0].objectApiNames).toContain('Product2');
      expect(plan.waves[1].objectApiNames).toContain('Contact');
      expect(plan.waves[1].objectApiNames).toContain('Opportunity');
      expect(plan.waves[2].objectApiNames).toEqual(['OpportunityLineItem']);
      expect(plan.totalRecords).toBe(800);
    });

    describe('a cycle', () => {
      const link = (sourceObject: string, targetObject: string): ForgeGraphEdge => ({
        sourceObject,
        targetObject,
        relationshipName: `${sourceObject}To${targetObject}`,
        type: 'lookup',
      });
      /**
       * An account and its primary contact point at each other, under a
       * territory; the contact's cases and their comments hang below, and a
       * product stands apart.
       */
      const graph = (): ForgeGraph =>
        makeGraph(
          ['Territory__c', 'Account', 'Contact', 'Case', 'CaseComment', 'Product2'].map(
            (objectApiName) => makeNode({ objectApiName }),
          ),
          [
            link('Territory__c', 'Account'),
            link('Account', 'Contact'),
            link('Contact', 'Account'),
            link('Contact', 'Case'),
            link('Case', 'CaseComment'),
          ],
        );

      it('places the nodes after a cycle by their own dependencies, not in the last wave', () => {
        // Nodes of a cycle never come free in Kahn's algorithm, nor does
        // anything below them: a cycle and every object under it were put in
        // one last wave, a case beside the comments that cannot come before it.
        const plan = generator.generate(graph());

        expect(plan.waves.map((w) => w.objectApiNames)).toEqual([
          ['Territory__c', 'Product2'],
          ['Account', 'Contact'],
          ['Case'],
          ['CaseComment'],
        ]);
      });

      it('keeps the members of a cycle in one wave, after what either of them needs', () => {
        const withParent = graph();
        withParent.nodes.push(makeNode({ objectApiName: 'Region__c' }));
        withParent.edges.push(link('Region__c', 'Territory__c'), link('Product2', 'Contact'));

        const plan = generator.generate(withParent);

        expect(plan.waves.map((w) => w.objectApiNames)).toEqual([
          ['Product2', 'Region__c'],
          ['Territory__c'],
          ['Account', 'Contact'],
          ['Case'],
          ['CaseComment'],
        ]);
      });
    });
  });

  describe('excluded nodes', () => {
    it('should skip excluded nodes', () => {
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, included: true, recordCount: 100 }),
        makeNode({ objectApiName: 'Contact', level: 1, included: false, recordCount: 200 }),
      ]);
      const plan = generator.generate(graph);

      expect(plan.waves).toHaveLength(1);
      expect(plan.totalRecords).toBe(100);
    });

    it('should return empty plan when all nodes excluded', () => {
      const graph = makeGraph([makeNode({ objectApiName: 'Account', level: 0, included: false })]);
      const plan = generator.generate(graph);

      expect(plan.waves).toEqual([]);
      expect(plan.totalRecords).toBe(0);
    });
  });

  describe('API call estimation', () => {
    it('should estimate API calls based on batch strategy for REST (<=200)', () => {
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 100, batchStrategy: 'auto' }),
      ]);
      const plan = generator.generate(graph);

      // 100 records, auto -> REST (<=200), batchSize=200, batchCount=1
      expect(plan.totalApiCalls).toBe(1);
    });

    it('counts the calls the writer makes, 200 rows each, for an object the strategy would put in Bulk', () => {
      // Past 200 rows the strategy resolves to Bulk batches of 10 000; the
      // writer sends REST calls of 200 whatever it resolves.
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 500, batchStrategy: 'auto' }),
        makeNode({
          objectApiName: 'Contact',
          level: 1,
          recordCount: 25_000,
          batchStrategy: 'bulk',
        }),
      ]);
      const plan = generator.generate(graph);

      // 3 calls for 500 rows, 125 for 25 000.
      expect(plan.totalApiCalls).toBe(128);
    });

    it('should estimate API calls for explicit REST with many records', () => {
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 600, batchStrategy: 'rest' }),
      ]);
      const plan = generator.generate(graph);

      // 600 records, REST, batchSize=200, batchCount=3
      expect(plan.totalApiCalls).toBe(3);
    });

    it('estimates no call and no time for an object with no record to write', () => {
      // The writer makes no insert call for an empty object: counted one
      // each, a graph's empty objects were calls and seconds the run never
      // spends.
      const gen = new ForgePlanGenerator({ avgSecondsPerApiCall: 1 });
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 100, batchStrategy: 'auto' }),
        makeNode({ objectApiName: 'Contract', level: 0, recordCount: 0, batchStrategy: 'auto' }),
        makeNode({ objectApiName: 'Asset', level: 0, recordCount: 0, batchStrategy: 'rest' }),
      ]);

      const plan = gen.generate(graph);

      expect(plan.totalApiCalls).toBe(1);
      expect(plan.waves[0].estimatedApiCalls).toBe(1);
      expect(plan.estimatedDurationSeconds).toBe(1);
    });
  });

  describe('duration estimation', () => {
    it('should estimate duration based on max API calls per wave', () => {
      const gen = new ForgePlanGenerator({ avgSecondsPerApiCall: 1 });
      const graph = makeGraph([
        makeNode({ objectApiName: 'Account', level: 0, recordCount: 100, batchStrategy: 'rest' }),
        makeNode({ objectApiName: 'Product2', level: 0, recordCount: 400, batchStrategy: 'rest' }),
      ]);
      const plan = gen.generate(graph);

      // Account: 1 batch, Product2: 2 batches
      // Wave duration = max(1, 2) * 1.0 = 2.0s
      expect(plan.waves[0].estimatedDurationSeconds).toBe(2);
    });

    it('should sum duration across waves', () => {
      const gen = new ForgePlanGenerator({ avgSecondsPerApiCall: 1 });
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0, recordCount: 100, batchStrategy: 'rest' }),
          makeNode({ objectApiName: 'Contact', level: 1, recordCount: 100, batchStrategy: 'rest' }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );
      const plan = gen.generate(graph);

      // Wave 0: 1 batch * 1s = 1s, Wave 1: 1 batch * 1s = 1s
      expect(plan.estimatedDurationSeconds).toBe(2);
    });
  });

  describe('cycle detection', () => {
    it('should return empty resolutions for acyclic graph', () => {
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0 }),
          makeNode({ objectApiName: 'Contact', level: 1 }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toEqual([]);
    });

    it('should detect A->B->A cycle', () => {
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0 }),
          makeNode({ objectApiName: 'Contact', level: 0 }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'Account',
            type: 'lookup',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toHaveLength(1);
      expect(plan.cycleResolutions[0].objects).toContain('Account');
      expect(plan.cycleResolutions[0].objects).toContain('Contact');
    });

    it('should use nullable_lookup strategy when cycle has lookup edges', () => {
      const graph = makeGraph(
        [makeNode({ objectApiName: 'A', level: 0 }), makeNode({ objectApiName: 'B', level: 0 })],
        [
          { sourceObject: 'A', targetObject: 'B', relationshipName: 'Bs', type: 'lookup' },
          { sourceObject: 'B', targetObject: 'A', relationshipName: 'As', type: 'lookup' },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions[0].strategy).toBe('nullable_lookup');
    });

    it('says the run cannot break a cycle of master-detail relationships', () => {
      // Neither side may be left empty, so whichever object is written first
      // is refused. The plan used to offer a first pass with null references,
      // which the platform does not take for either of them.
      const graph = makeGraph(
        [makeNode({ objectApiName: 'A', level: 0 }), makeNode({ objectApiName: 'B', level: 0 })],
        [
          {
            sourceObject: 'A',
            targetObject: 'B',
            relationshipName: 'Bs',
            type: 'master-detail',
            required: true,
          },
          {
            sourceObject: 'B',
            targetObject: 'A',
            relationshipName: 'As',
            type: 'master-detail',
            required: true,
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toHaveLength(1);
      expect(plan.cycleResolutions[0].strategy).toBe('unbreakable');
      expect(plan.cycleResolutions[0].description).toContain('cannot break');
    });

    it('leaves the optional lookup of a cycle empty, never the required one', () => {
      // A quote cannot be written without its opportunity, and the
      // opportunity points back at the quote synced to it. The run writes the
      // opportunity first and fills in its lookup to the quote in the second
      // pass; discovery met the quote first, and the plan named no lookup at
      // all — "inserting with null lookups", the quote's own among them.
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Quote', level: 0 }),
          makeNode({ objectApiName: 'Opportunity', level: 1 }),
        ],
        [
          {
            sourceObject: 'Opportunity',
            targetObject: 'Quote',
            relationshipName: 'Opportunity',
            type: 'lookup',
            required: true,
          },
          {
            sourceObject: 'Quote',
            targetObject: 'Opportunity',
            relationshipName: 'SyncedQuote',
            type: 'lookup',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toHaveLength(1);
      const [cycle] = plan.cycleResolutions;
      expect(cycle.objects).toEqual(['Opportunity', 'Quote']);
      expect(cycle.strategy).toBe('nullable_lookup');
      expect(cycle.description).toContain("Opportunity's lookup to Quote");
      expect(cycle.description).not.toContain("Quote's lookup to Opportunity");
      // What the page says it from, in its own language.
      expect(cycle.filledIn).toEqual([{ object: 'Opportunity', parent: 'Quote' }]);
      expect(cycle).not.toHaveProperty('refused');
      expect(cycle).not.toHaveProperty('leftEmpty');
    });

    it('says a cycle of required lookups cannot be broken', () => {
      const graph = makeGraph(
        [makeNode({ objectApiName: 'A', level: 0 }), makeNode({ objectApiName: 'B', level: 0 })],
        [
          {
            sourceObject: 'A',
            targetObject: 'B',
            relationshipName: 'A',
            type: 'lookup',
            required: true,
          },
          {
            sourceObject: 'B',
            targetObject: 'A',
            relationshipName: 'B',
            type: 'lookup',
            required: true,
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toHaveLength(1);
      expect(plan.cycleResolutions[0].strategy).toBe('unbreakable');
      expect(plan.cycleResolutions[0].description).toContain('cannot break');
      expect(plan.cycleResolutions[0].refused).toEqual([{ object: 'A', parent: 'B' }]);
    });

    it('names the lookups the write order leaves empty, in the order the objects are written', () => {
      // B cannot be written without A; A and C point at each other's side of
      // the cycle through optional lookups. The run writes C, then A, then B,
      // so the one lookup written before its record exists is C's to B.
      const graph = makeGraph(
        ['B', 'C', 'A'].map((objectApiName) => makeNode({ objectApiName, level: 0 })),
        [
          {
            sourceObject: 'A',
            targetObject: 'B',
            relationshipName: 'A',
            type: 'lookup',
            required: true,
          },
          { sourceObject: 'B', targetObject: 'C', relationshipName: 'B', type: 'lookup' },
          { sourceObject: 'C', targetObject: 'A', relationshipName: 'C', type: 'lookup' },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toHaveLength(1);
      const [cycle] = plan.cycleResolutions;
      expect(cycle.objects).toEqual(['C', 'A', 'B']);
      expect(cycle.strategy).toBe('nullable_lookup');
      expect(cycle.description).toContain("C's lookup to B");
      expect(cycle.description).not.toContain("A's lookup to C");
      expect(cycle.description).not.toContain("B's lookup to A");
    });

    it('reports no cycle through an object the run leaves out', () => {
      // Nothing is written for the contact: the account's lookup to it is a
      // lookup at a record the run does not create, not a cycle to break.
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Account', level: 0 }),
          makeNode({ objectApiName: 'Contact', level: 1, included: false }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'Primary',
            type: 'lookup',
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toEqual([]);
    });

    it('reports no cycle through a lookup no write can set, and puts the person account in the wave before its contacts', () => {
      // Discovery meets the contact first. The account's PersonContactId is
      // filled by the platform alone: nothing to leave empty at insert, and
      // nothing for the second pass to fill in.
      const graph = makeGraph(
        [
          makeNode({ objectApiName: 'Contact', level: 0 }),
          makeNode({ objectApiName: 'Account', level: 1 }),
        ],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'PersonContact',
            type: 'lookup',
            settable: false,
          },
        ],
      );
      const plan = generator.generate(graph);

      expect(plan.cycleResolutions).toEqual([]);
      expect(plan.waves.map((w) => w.objectApiNames)).toEqual([['Account'], ['Contact']]);
    });

    it('writes first the record of a lookup only an insert sets, leaving the other lookup for the second pass', () => {
      // Met email first. The email's case is set by an insert alone; the
      // case's lookup at its email, by an update as well.
      const graph = makeGraph(
        ['EmailMessage', 'Case'].map((objectApiName) => makeNode({ objectApiName, level: 0 })),
        [
          {
            sourceObject: 'Case',
            targetObject: 'EmailMessage',
            relationshipName: 'Parent',
            type: 'lookup',
            insertOnly: true,
          },
          {
            sourceObject: 'EmailMessage',
            targetObject: 'Case',
            relationshipName: 'Source',
            type: 'lookup',
          },
        ],
      );

      const [cycle] = generator.generate(graph).cycleResolutions;

      expect(cycle.objects).toEqual(['Case', 'EmailMessage']);
      expect(cycle.description).toBe(
        "Written in this order, with Case's lookup to EmailMessage left empty at insert and " +
          'filled in by the second pass.',
      );
    });

    it('says which lookup of a cycle only an insert sets is left empty for good', () => {
      // Both set by an insert alone: whichever goes first keeps its lookup
      // at the other empty, and no update can fill it in.
      const graph = makeGraph(
        ['A', 'B'].map((objectApiName) => makeNode({ objectApiName, level: 0 })),
        [
          {
            sourceObject: 'A',
            targetObject: 'B',
            relationshipName: 'A',
            type: 'lookup',
            insertOnly: true,
          },
          {
            sourceObject: 'B',
            targetObject: 'A',
            relationshipName: 'B',
            type: 'lookup',
            insertOnly: true,
          },
        ],
      );

      const [cycle] = generator.generate(graph).cycleResolutions;

      expect(cycle.strategy).toBe('nullable_lookup');
      expect(cycle.description).toBe(
        "Written in this order, with A's lookup to B left empty for good: only an insert sets it, " +
          'and no order writes B first.',
      );
      expect(cycle.leftEmpty).toEqual([{ object: 'A', parent: 'B' }]);
      expect(cycle).not.toHaveProperty('filledIn');
    });
  });

  describe('the cycle of accounts and the contacts of their relations', () => {
    const graph = makeGraph(
      [
        makeNode({ objectApiName: 'Contact' }),
        makeNode({ objectApiName: 'Account' }),
        makeNode({ objectApiName: 'AccountContactRelation' }),
      ],
      [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
        {
          sourceObject: 'Contact',
          targetObject: 'Account',
          relationshipName: 'Primary_Accounts__r',
          type: 'lookup',
        },
        {
          sourceObject: 'Account',
          targetObject: 'AccountContactRelation',
          relationshipName: 'AccountContactRelations',
          type: 'lookup',
          required: true,
        },
        {
          sourceObject: 'Contact',
          targetObject: 'AccountContactRelation',
          relationshipName: 'AccountContactRelations',
          type: 'lookup',
          required: true,
        },
      ],
    );

    it('names the lookup a clone of whole tables fills in: the account’s, the accounts written first', () => {
      // Read from the graph alone, the plan said "Contact's lookup to Account
      // left empty at insert", of a run that wrote the accounts first and
      // filled in the account's lookup at its contact.
      const plan = generator.generate(graph, contactRelationWriteEdgesOfTheGraph(graph));

      expect(plan.cycleResolutions).toEqual([
        {
          objects: ['Account', 'Contact'],
          strategy: 'nullable_lookup',
          description:
            "Written in this order, with Account's lookup to Contact left empty at insert and " +
            'filled in by the second pass.',
          filledIn: [{ object: 'Account', parent: 'Contact' }],
        },
      ]);
    });

    it('takes the orders of a run read page by page: the whole org, or whole tables with no file and no email', () => {
      const run = (more: Partial<Parameters<typeof ordersOfTheRun>[1]>) =>
        ordersOfTheRun(graph, { fromRecords: false, wholeOrg: false, files: false, ...more });
      const withEmails = makeGraph(
        [...graph.nodes, makeNode({ objectApiName: 'EmailMessage' })],
        graph.edges,
      );

      expect(run({})).toEqual(contactRelationWriteEdgesOfTheGraph(graph));
      expect(run({})).toHaveLength(1);
      expect(run({ wholeOrg: true, files: true })).toHaveLength(1);
      expect(run({ fromRecords: true })).toEqual([]);
      expect(run({ files: true })).toEqual([]);
      expect(
        ordersOfTheRun(withEmails, { fromRecords: false, wholeOrg: false, files: false }),
      ).toEqual([]);
      expect(
        ordersOfTheRun(withEmails, { fromRecords: false, wholeOrg: true, files: false }),
      ).toHaveLength(1);
    });

    it('keeps the graph’s order for a run that sets none, a clone from records', () => {
      expect(generator.generate(graph).cycleResolutions[0]?.objects).toEqual([
        'Contact',
        'Account',
      ]);
    });
  });
});
