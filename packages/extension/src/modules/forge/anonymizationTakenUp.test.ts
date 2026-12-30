import { describe, expect, it, vi } from 'vitest';
import type {
  ForgeClassificationResult,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';

import {
  anonymizationTakenUp,
  asItBegan,
  withPersonalFieldsOf,
  type PersonalFieldsReads,
} from './anonymizationTakenUp.js';

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  depth: 'direct',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};
const EVERYTHING: ForgeConfig = { ...CONFIG, anonymizationMode: 'everything' };

function node(objectApiName: string, over: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    label: objectApiName,
    recordCount: 3,
    fieldCount: 20,
    createableFieldCount: 15,
    level: 0,
    status: 'done',
    included: true,
    piiFields: [],
    anonymizeFields: [],
    ...over,
  } as ForgeGraphNode;
}

function graphOf(...nodes: ForgeGraphNode[]): ForgeGraph {
  return { nodes, edges: [], totalRecords: 6, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

/** What the source org holds of personal fields, by object: the mode everything names the second list too. */
const HELD: Record<string, [string[], string[]]> = {
  Account: [['Phone', 'Website'], ['Description']],
  Contact: [['Email', 'Phone', 'Full__c'], ['Department']],
};

/** The reads of a source org: a describe names what {@link HELD} says, and the org classifies `classified`. */
function reads(over: { refused?: string[]; classified?: ForgeClassificationResult } = {}) {
  return {
    readPersonalFields: vi.fn<PersonalFieldsReads['readPersonalFields']>(
      async (graph, config, _signal, notRead) => ({
        ...graph,
        nodes: graph.nodes.map((n) => {
          if (n.fieldCount > 0 || n.piiFields.length > 0) return n;
          if (over.refused?.includes(n.objectApiName)) {
            notRead?.(n.objectApiName);
            return n;
          }
          const [standard, more] = HELD[n.objectApiName] ?? [[], []];
          const piiFields =
            config.anonymizationMode === 'everything' ? [...standard, ...more] : standard;
          return {
            ...n,
            fieldCount: 20,
            piiFields,
            anonymizeFields: piiFields,
            piiFieldFacts: Object.fromEntries(
              piiFields.map((name) => [
                name,
                { type: 'string', ...(name === 'Full__c' ? { computed: true as const } : {}) },
              ]),
            ),
          };
        }),
      }),
    ),
    readClassification: vi.fn<NonNullable<PersonalFieldsReads['readClassification']>>(
      async () => over.classified ?? { objects: [], requests: 0, refused: [] },
    ),
  };
}

/** What the source org says of a field an admin classified. */
const GDPR = { complianceGroups: ['GDPR'], classification: 'PII' as const };

/** A run that wrote one account and two contacts from `graph`. */
function run(graph: ForgeGraph, over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
  return {
    forgeId: 'forge-1',
    status: 'partial',
    graph,
    duration: 1,
    timestamp: '2026-12-20T10:00:00.000Z',
    idRemapCount: 3,
    idRemapTable: {
      '001000000000001AAA': '001900000000001AAA',
      '003000000000001AAA': '003900000000001AAA',
      '003000000000002AAA': '003900000000002AAA',
    },
    idRemapCreated: [
      { objectApiName: 'Account', sourceIds: ['001000000000001AAA'] },
      { objectApiName: 'Contact', sourceIds: ['003000000000001AAA', '003000000000002AAA'] },
    ],
    ...over,
  } as ForgeExecutionResult;
}

const selectedOf = (graph: ForgeGraph): Record<string, string[]> =>
  Object.fromEntries(graph.nodes.map((n) => [n.objectApiName, n.anonymizeFields]));

/** The graph of a run that anonymized nothing, as the run that took it for its own had it. */
const NOTHING_SELECTED = graphOf(
  node('Account', { piiFields: ['Phone', 'Website'] }),
  node('Contact', { piiFields: ['Email', 'Phone', 'Full__c'] }),
);

describe('anonymizationTakenUp', () => {
  it('leaves a run that anonymizes nothing as it is, and reads nothing', async () => {
    const source = reads();
    const config = { ...CONFIG, anonymizePII: false };
    const answer = await anonymizationTakenUp(
      NOTHING_SELECTED,
      config,
      [run(NOTHING_SELECTED)],
      source,
    );
    expect(answer).toEqual({
      graph: NOTHING_SELECTED,
      setUpWith: NOTHING_SELECTED,
      requests: 0,
    });
    expect(source.readPersonalFields).not.toHaveBeenCalled();
  });

  it('marks the graph of a run that takes up no other, and reads nothing', async () => {
    const source = reads();
    const answer = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [], source);
    const marked = { ...NOTHING_SELECTED, leftAsChosen: true };
    expect(answer).toEqual({ graph: marked, setUpWith: marked, requests: 0 });
    expect(source.readPersonalFields).not.toHaveBeenCalled();
  });

  it('asks a run that takes up no other about the objects it writes whose classification was not read', async () => {
    const refused = ['Contact', 'Case', 'Lead'].map((objectApiName) => ({
      objectApiName,
      message: 'INSUFFICIENT_ACCESS',
    }));
    const graph: ForgeGraph = {
      ...graphOf(node('Account'), node('Contact'), node('Case', { included: false })),
      classification: { requests: 0, refused },
    };

    const answer = await anonymizationTakenUp(graph, CONFIG, [], reads());
    expect(answer.ask).toEqual({ classificationNotRead: [refused[0]] });

    // One that anonymizes nothing writes every field as read: there is nothing to ask.
    const asRead = { ...CONFIG, anonymizePII: false };
    expect(await anonymizationTakenUp(graph, asRead, [], reads())).not.toHaveProperty('ask');
  });

  it('anonymizes what a run that selected none left, and says what its records hold', async () => {
    const before = run(NOTHING_SELECTED, { anonymizedAsWritten: [] });
    const answer = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [before], reads());

    expect(selectedOf(answer.graph)).toEqual({
      Account: ['Phone', 'Website'],
      Contact: ['Email', 'Phone', 'Full__c'],
    });
    expect(answer.graph.leftAsChosen).toBe(true);
    // The plans kept for the first part are found by the setup it began with.
    expect(answer.setUpWith).toBe(NOTHING_SELECTED);
    // The formula is written by no run: no copy holds the source's value.
    expect(answer.copied).toEqual({
      objects: [
        { objectApiName: 'Account', fields: ['Phone', 'Website'] },
        { objectApiName: 'Contact', fields: ['Email', 'Phone'] },
      ],
    });
    expect(answer.ask).toEqual({ copiedAsReadBefore: answer.copied });
  });

  it('says which of these fields the source holds nothing in, on the records the runs before it wrote', async () => {
    const before = run(NOTHING_SELECTED, { anonymizedAsWritten: [] });
    const readFieldsEmpty = vi.fn<NonNullable<PersonalFieldsReads['readFieldsEmpty']>>(
      async (_org, objectApiName) => (objectApiName === 'Account' ? ['Phone'] : undefined),
    );
    const source = { ...reads(), readFieldsEmpty };
    const answer = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [before, before], source);

    expect(answer.copied?.objects).toEqual([
      { objectApiName: 'Account', fields: ['Phone', 'Website'], empty: ['Phone'] },
      // Its records could not be looked at: nothing is said of what it holds.
      { objectApiName: 'Contact', fields: ['Email', 'Phone'] },
    ]);
    expect(readFieldsEmpty.mock.calls[0]).toEqual([
      'org-src',
      'Account',
      ['Phone', 'Website'],
      ['001000000000001AAA', '001000000000001AAA'],
    ]);
    // Counted with what the run sent the source: a request for each object.
    expect(answer.requests).toBe(2);
  });

  it('looks for a value in none of a single field, nor where the history keeps no id', async () => {
    const readFieldsEmpty = vi.fn<NonNullable<PersonalFieldsReads['readFieldsEmpty']>>();
    const one = graphOf(node('Account', { piiFields: ['Phone'] }));
    const kept = run(NOTHING_SELECTED, { anonymizedAsWritten: [], idRemapCreated: [] });
    const source = { ...reads(), readFieldsEmpty };
    await anonymizationTakenUp(one, CONFIG, [run(one, { anonymizedAsWritten: [] })], {
      ...source,
      readPersonalFields: async (graph) => ({
        ...graph,
        nodes: graph.nodes.map((n) => ({ ...n, piiFields: ['Phone'], anonymizeFields: ['Phone'] })),
      }),
    });
    await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [kept], source);
    expect(readFieldsEmpty).not.toHaveBeenCalled();
  });

  it('reads again an object a simulation had counted and nobody named a field of', async () => {
    const counted = graphOf(
      node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone'] }),
      node('Contact'),
    );
    const before = run(counted, {
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone'] }],
    });
    const answer = await anonymizationTakenUp(counted, CONFIG, [before], reads());

    // In the mode standard, what someone unticked beside others stands.
    expect(selectedOf(answer.graph)).toEqual({
      Account: ['Phone'],
      Contact: ['Email', 'Phone', 'Full__c'],
    });
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Contact', fields: ['Email', 'Phone'] }],
    });
  });

  it.each([
    ['with what its describe said of each', { Phone: { type: 'phone' }, Website: { type: 'url' } }],
    ['kept before that was', undefined],
  ])(
    'leaves in the mode standard what someone unticked beside a field the org classifies too, of a graph %s',
    async (_kept, piiFieldFacts) => {
      // The website comes last and is classified: only what is recognized now tells it was chosen.
      const graph = graphOf(
        node('Account', {
          piiFields: ['Phone', 'Website'],
          anonymizeFields: ['Website'],
          orgClassified: { Website: GDPR },
          ...(piiFieldFacts ? { piiFieldFacts } : {}),
        }),
      );
      const before = run(graph, {
        anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Website'] }],
      });
      const answer = await anonymizationTakenUp(graph, CONFIG, [before], reads());

      expect(selectedOf(answer.graph)).toEqual({ Account: ['Website'] });
      expect(answer).not.toHaveProperty('copied');
      expect(answer).not.toHaveProperty('ask');
    },
  );

  it('anonymizes in the mode everything what a graph read in the other did not name', async () => {
    const standard = graphOf(
      node('Account', {
        piiFields: ['Phone', 'Website'],
        anonymizeFields: ['Phone', 'Website'],
      }),
    );
    const before = run(standard, {
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone', 'Website'] }],
    });
    const answer = await anonymizationTakenUp(standard, EVERYTHING, [before], reads());

    expect(selectedOf(answer.graph)).toEqual({ Account: ['Phone', 'Website', 'Description'] });
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Account', fields: ['Description'] }],
    });
  });

  it('says of a run in the mode everything that someone may have unticked what it left', async () => {
    const left = graphOf(
      node('Account', {
        piiFields: ['Phone', 'Website', 'Description'],
        anonymizeFields: ['Phone', 'Website'],
      }),
    );
    const before = run(left, {
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone', 'Website'] }],
    });
    const answer = await anonymizationTakenUp(left, EVERYTHING, [before], reads());

    expect(selectedOf(answer.graph)).toEqual({ Account: ['Phone', 'Website', 'Description'] });
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Account', fields: ['Description'] }],
      mayBeUnticked: true,
    });
  });

  it('asks nothing of a run that left none of the fields read again', async () => {
    const whole = graphOf(
      node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone', 'Website'] }),
    );
    const before = run(whole, {
      anonymizedAsWritten: [
        { objectApiName: 'Account', fields: ['Phone'], notInTarget: ['Website'] },
      ],
    });
    const answer = await anonymizationTakenUp(whole, CONFIG, [before], reads());
    expect(answer).toEqual({
      graph: expect.objectContaining({ leftAsChosen: true }),
      setUpWith: whole,
      requests: 0,
    });
  });

  it('leaves out an object nothing was written of, and a field the run does not copy', async () => {
    const before = run(NOTHING_SELECTED, {
      anonymizedAsWritten: [],
      idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
    });
    const config = { ...CONFIG, fieldExclusions: { Account: ['Website'] } };
    const answer = await anonymizationTakenUp(NOTHING_SELECTED, config, [before], reads());
    expect(answer.copied?.objects).toEqual([{ objectApiName: 'Account', fields: ['Phone'] }]);
  });

  it('is unsure of a run kept from its journal alone, and says nothing of an object it named itself', async () => {
    const graph = graphOf(
      node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone'] }),
      node('Contact', { fieldCount: 0, createableFieldCount: 0 }),
    );
    const answer = await anonymizationTakenUp(graph, EVERYTHING, [run(graph)], reads());
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Account', fields: ['Description', 'Website'] }],
      unsure: true,
      mayBeUnticked: true,
    });
  });

  it('takes the fields the source org classifies, read again, and those the graph held when it cannot be', async () => {
    const tier = { complianceGroups: ['GDPR'], classification: 'PII' as const };
    const classified: ForgeClassificationResult = {
      objects: [{ objectApiName: 'Account', fields: { Tier__c: tier } }],
      requests: 1,
      refused: [],
    };
    const before = run(NOTHING_SELECTED, { anonymizedAsWritten: [] });
    const read = await anonymizationTakenUp(
      NOTHING_SELECTED,
      CONFIG,
      [before],
      reads({ classified }),
    );
    expect(selectedOf(read.graph).Account).toEqual(['Phone', 'Website', 'Tier__c']);
    expect(read.graph.nodes[0]!.orgClassified).toEqual({ Tier__c: tier });
    expect(read.requests).toBe(1);

    const held: ForgeGraph = {
      ...graphOf(
        node('Account', {
          piiFields: ['Phone', 'Tier__c'],
          anonymizeFields: ['Tier__c'],
          orgClassified: { Tier__c: tier },
        }),
      ),
      classification: { requests: 1, refused: [] },
    };
    const failing = { ...reads(), readClassification: vi.fn().mockRejectedValue(new Error('no')) };
    const kept = await anonymizationTakenUp(
      held,
      CONFIG,
      [run(held, { anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Tier__c'] }] })],
      failing,
    );
    // Selected for its classification alone, it is no one's choice: the phone is anonymized too.
    expect([...selectedOf(kept.graph).Account!].sort()).toEqual(['Phone', 'Tier__c', 'Website']);
    expect(kept.copied?.objects).toEqual([
      { objectApiName: 'Account', fields: ['Phone', 'Website'] },
    ]);
    // Read for the first part, how the org classifies its fields stands: nothing is to be said.
    expect(kept.graph.classification).toEqual({ requests: 1, refused: [] });
    expect(kept.ask).toEqual({ copiedAsReadBefore: kept.copied });
  });

  it.each([
    ['refused', async () => Promise.reject(new Error('INVALID_SESSION_ID')), 'INVALID_SESSION_ID'],
    ['not read by the session', async () => undefined, 'This session cannot read'],
  ])(
    'names on its graph and asks of the objects whose classification by the org is %s, never read before',
    async (_how, readClassification, message) => {
      const whole = graphOf(
        node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone', 'Website'] }),
        node('Contact', { included: false }),
      );
      const before = run(whole, {
        anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone', 'Website'] }],
        idRemapTable: { '001000000000001AAA': '001900000000001AAA' },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
      });
      const answer = await anonymizationTakenUp(whole, CONFIG, [before], {
        ...reads(),
        readClassification,
      });

      const notRead = [{ objectApiName: 'Account', message: expect.stringContaining(message) }];
      expect(answer.graph.classification).toEqual({ requests: 0, refused: notRead });
      expect(answer.ask).toEqual({ classificationNotRead: notRead });
      expect(answer).not.toHaveProperty('copied');
    },
  );

  it('names the one object the org refused, keeps what it says of the others and what the graph held', async () => {
    const before = run(NOTHING_SELECTED, { anonymizedAsWritten: [] });
    const refused = [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }];
    const classified: ForgeClassificationResult = {
      objects: [{ objectApiName: 'Account', fields: { Tier__c: GDPR } }],
      requests: 1,
      refused,
    };
    const first = await anonymizationTakenUp(
      NOTHING_SELECTED,
      CONFIG,
      [before],
      reads({ classified }),
    );
    expect(first.graph.classification).toEqual({ requests: 1, refused });
    expect(first.ask).toEqual({
      copiedAsReadBefore: first.copied,
      classificationNotRead: refused,
    });

    // Read for the first part, the contact's stands, with what it copies.
    const badge = { objectApiName: 'Contact', fieldApiName: 'Shift__c', kind: 'time' as const };
    const copied = [{ ...badge, classification: GDPR }];
    const held: ForgeGraph = {
      ...NOTHING_SELECTED,
      classification: { requests: 2, refused: [], copied },
      nodes: NOTHING_SELECTED.nodes.map((n) =>
        n.objectApiName === 'Contact' ? { ...n, orgClassified: { Rank__c: GDPR } } : n,
      ),
    };
    const again = await anonymizationTakenUp(held, CONFIG, [before], reads({ classified }));
    expect(again.graph.classification).toEqual({ requests: 1, refused: [], copied });
    expect(selectedOf(again.graph)).toEqual({
      Account: ['Phone', 'Website', 'Tier__c'],
      Contact: ['Email', 'Phone', 'Full__c', 'Rank__c'],
    });
    expect(again.ask).toEqual({ copiedAsReadBefore: again.copied });
  });

  it('keeps what the graph said of an object whose describe is refused, and names one that said nothing', async () => {
    const graph = graphOf(
      node('Account', { piiFields: ['Phone', 'Website'] }),
      node('Contact', { piiFields: [] }),
    );
    const before = run(graph, { anonymizedAsWritten: [] });
    const answer = await anonymizationTakenUp(
      graph,
      CONFIG,
      [before],
      reads({ refused: ['Account', 'Contact'] }),
    );
    expect(selectedOf(answer.graph)).toEqual({ Account: ['Phone', 'Website'], Contact: [] });
    // Named by no one, its fields are read as the run writes: a node that counts none says so.
    expect(answer.graph.nodes[1]!.fieldCount).toBe(0);
    expect(answer.copied).toEqual({
      objects: [
        { objectApiName: 'Account', fields: ['Phone', 'Website'] },
        { objectApiName: 'Contact', fields: [] },
      ],
      notRead: ['Account', 'Contact'],
    });
  });

  it('names an object whose describe is refused though the first part anonymized fields of it', async () => {
    // Read in the mode standard, its graph names the phone alone: the name and the texts went as read.
    const standard = graphOf(
      node('Account', { piiFields: ['Phone'], anonymizeFields: ['Phone'] }),
      node('Lead', { piiFields: ['Email'], anonymizeFields: ['Email'] }),
    );
    const before = run(standard, {
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone'] }],
    });
    const refused = reads({ refused: ['Account', 'Lead'] });
    const answer = await anonymizationTakenUp(standard, EVERYTHING, [before], refused);
    // Nothing of the leads is in the target.
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Account', fields: [] }],
      notRead: ['Account'],
    });
    expect(answer.ask).toEqual({ copiedAsReadBefore: answer.copied });

    // Beside those its graph names and did not select.
    const some = graphOf(
      node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone'] }),
    );
    const beside = await anonymizationTakenUp(
      some,
      EVERYTHING,
      [{ ...before, graph: some }],
      refused,
    );
    expect(beside.copied).toMatchObject({
      objects: [{ objectApiName: 'Account', fields: ['Website'] }],
      notRead: ['Account'],
    });
  });

  it('names an object whose describe is refused that the graph of the run said nothing of', async () => {
    const graph = graphOf(node('Account', { fieldCount: 0, createableFieldCount: 0 }));
    const answer = await anonymizationTakenUp(
      graph,
      CONFIG,
      [run(graph)],
      reads({ refused: ['Account'] }),
    );
    expect(answer.copied).toEqual({
      objects: [{ objectApiName: 'Account', fields: [] }],
      notRead: ['Account'],
      unsure: true,
    });
  });

  it('goes on with the fields of a part that read them again, and does not ask twice', async () => {
    const source = reads();
    const first = run(NOTHING_SELECTED, { anonymizedAsWritten: [] });
    const { graph, copied } = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [first], source);
    const second = run(graph, { forgeId: 'forge-2', copiedAsReadBefore: copied! });
    source.readPersonalFields.mockClear();

    const answer = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [second, first], source);
    expect(answer).toEqual({ graph, setUpWith: NOTHING_SELECTED, copied, requests: 0 });
  });

  describe('of a run of this version whose source moved since', () => {
    /** What someone left of the fields its source had then: the account's website, the contact's phone. */
    const CHOSEN: ForgeGraph = {
      ...graphOf(
        node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone'] }),
        node('Contact', { piiFields: ['Phone'], anonymizeFields: [] }),
      ),
      leftAsChosen: true,
    };
    const before = run(CHOSEN, {
      anonymizedAsWritten: [{ objectApiName: 'Account', fields: ['Phone'] }],
    });

    it('anonymizes a field its graph never named, leaves those someone left, and asks first', async () => {
      const answer = await anonymizationTakenUp(CHOSEN, CONFIG, [before], reads());

      expect(selectedOf(answer.graph)).toEqual({
        Account: ['Phone'],
        Contact: ['Email', 'Full__c'],
      });
      // Nothing says the email was there as the contacts were written.
      const copied = {
        objects: [{ objectApiName: 'Contact', fields: ['Email'] }],
        unsure: true as const,
      };
      expect(answer.copied).toEqual(copied);
      expect(answer.ask).toEqual({ copiedAsReadBefore: copied });
      expect(answer.setUpWith).toBe(CHOSEN);

      // Taken up again, it was told: its entry keeps the field, and asks nothing more.
      const second = run(answer.graph, { forgeId: 'forge-2', copiedAsReadBefore: copied });
      const again = await anonymizationTakenUp(CHOSEN, CONFIG, [second, before], reads());
      expect(again).toEqual({ graph: answer.graph, setUpWith: CHOSEN, copied, requests: 0 });
    });

    it('says which of the fields that came since the source holds nothing in, with what an earlier part said', async () => {
      const fields = { Tier__c: GDPR, Segment__c: GDPR };
      const classified: ForgeClassificationResult = {
        objects: [{ objectApiName: 'Account', fields }],
        requests: 1,
        refused: [],
      };
      const said = { objectApiName: 'Account', fields: ['Fax', 'Site'], empty: ['Site'] };
      const told = run(CHOSEN, { copiedAsReadBefore: { objects: [said] } });
      const source = { ...reads({ classified }), readFieldsEmpty: async () => ['Segment__c'] };
      const answer = await anonymizationTakenUp(CHOSEN, CONFIG, [told], source);

      expect(answer.copied?.objects.find((o) => o.objectApiName === 'Account')).toEqual({
        objectApiName: 'Account',
        fields: ['Fax', 'Segment__c', 'Site', 'Tier__c'],
        empty: ['Segment__c', 'Site'],
      });
      expect(answer.requests).toBe(2);
    });

    it('anonymizes a field the org classified since, and says it with what an earlier part left', async () => {
      const classified: ForgeClassificationResult = {
        objects: [{ objectApiName: 'Account', fields: { Tier__c: GDPR } }],
        requests: 1,
        refused: [],
      };
      const told = run(
        {
          ...graphOf(
            node('Account', { piiFields: ['Phone', 'Website'], anonymizeFields: ['Phone'] }),
            node('Contact', { piiFields: ['Email', 'Phone', 'Full__c'] }),
          ),
          leftAsChosen: true,
        },
        { copiedAsReadBefore: { objects: [{ objectApiName: 'Account', fields: ['Fax'] }] } },
      );
      const answer = await anonymizationTakenUp(told.graph, CONFIG, [told], reads({ classified }));

      const [account] = answer.graph.nodes;
      expect(account?.anonymizeFields).toEqual(['Phone', 'Tier__c']);
      expect(account?.orgClassified).toEqual({ Tier__c: GDPR });
      expect(answer.requests).toBe(1);
      expect(answer.copied).toEqual({
        objects: [{ objectApiName: 'Account', fields: ['Fax', 'Tier__c'] }],
        unsure: true,
      });
      expect(answer.ask?.copiedAsReadBefore?.objects).toEqual([
        { objectApiName: 'Account', fields: ['Tier__c'] },
      ]);
    });

    it('keeps a field its source no longer names, and goes on as it began of an object not described', async () => {
      const kept: ForgeGraph = {
        ...graphOf(
          node('Account', {
            piiFields: ['Gone__c', 'Phone', 'Website'],
            anonymizeFields: ['Gone__c'],
          }),
          node('Contact', { piiFields: ['Phone'], anonymizeFields: ['Phone'] }),
        ),
        leftAsChosen: true,
      };
      const source = reads({ refused: ['Contact'] });
      const answer = await anonymizationTakenUp(kept, CONFIG, [run(kept)], source);

      expect(selectedOf(answer.graph)).toEqual({ Account: ['Gone__c'], Contact: ['Phone'] });
      expect(answer).not.toHaveProperty('ask');
      expect(answer).not.toHaveProperty('copied');
    });
  });

  it('adds what each part of the line left', async () => {
    const one = run(NOTHING_SELECTED, {
      anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Email'] }],
      idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000001AAA'] }],
    });
    const two = run(NOTHING_SELECTED, {
      forgeId: 'forge-2',
      anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Phone'] }],
      idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000002AAA'] }],
    });
    const answer = await anonymizationTakenUp(NOTHING_SELECTED, CONFIG, [two, one], reads());
    expect(answer.copied?.objects).toEqual([
      { objectApiName: 'Contact', fields: ['Email', 'Phone'] },
    ]);
  });
});

describe('asItBegan', () => {
  const chosen = graphOf(node('Account', { piiFields: ['Phone'], anonymizeFields: ['Phone'] }));
  const kept: ForgeGraph = { ...chosen, leftAsChosen: true };
  const begun = graphOf(node('Account', { piiFields: ['Phone'] }));

  it('puts back the fields of the journal on the graph a part that read them again kept', () => {
    expect(selectedOf(asItBegan(chosen, kept, begun))).toEqual({ Account: [] });
  });

  it('keeps a graph someone changed since, and that of a run that read none again', () => {
    const changed = graphOf(node('Account', { piiFields: ['Phone'] }), node('Contact'));
    expect(asItBegan(changed, kept, begun)).toBe(changed);
    expect(asItBegan(chosen, chosen, begun)).toBe(chosen);
  });
});

describe('withPersonalFieldsOf', () => {
  it('keeps an object the other graph does not hold', () => {
    const lone = graphOf(node('Lead', { piiFields: ['Email'], anonymizeFields: ['Email'] }));
    expect(withPersonalFieldsOf(lone, graphOf(node('Account')))).toEqual(lone);
  });
});
