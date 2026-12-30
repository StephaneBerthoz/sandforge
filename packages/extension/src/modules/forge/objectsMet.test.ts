import { describe, expect, it, vi } from 'vitest';
import type {
  ForgeClassificationResult,
  ForgeExecutionResult,
  ForgeGraph,
} from '@sandforge/shared';
import {
  fieldsAnonymizedOn,
  runAnonymization,
  type ForgeRunAnonymization,
} from './ForgeAnonymizer.js';
import { nodeTheRunAdds } from './nodeTheRunAdds.js';
import {
  ObjectsMetByARun,
  anonymizingTheMet,
  objectsRead,
  objectsWritten,
  type ClassifyMet,
} from './objectsMet.js';

const node = (objectApiName: string, more: Partial<ForgeGraph['nodes'][number]> = {}) => ({
  ...nodeTheRunAdds(objectApiName, [], 0),
  ...more,
});
const GRAPH: ForgeGraph = {
  nodes: [
    node('Case', { piiFields: ['Phone__c'], anonymizeFields: ['Phone__c'] }),
    node('Asset', { included: false, piiFields: ['Left__c'], anonymizeFields: [] }),
  ],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};
const DESCRIBED = ['Name', 'Mobile__c', 'Inventor__c', 'Left__c'].map((name) => ({
  name,
  type: 'string',
}));
const ofItsName = (fields: ReadonlyArray<{ name: string }>): string[] =>
  fields.flatMap(({ name }) => (name === 'Mobile__c' ? [name] : []));

/** The org classifies one field of each object it is asked of, but for those it refuses. */
const classifying = (refused: string[] = []) =>
  vi.fn<ClassifyMet>(async (objects): Promise<ForgeClassificationResult> => ({
    objects: objects
      .filter((name) => !refused.includes(name))
      .map((objectApiName) => ({
        objectApiName,
        fields: { Inventor__c: { classification: 'PII' as const, complianceGroups: ['GDPR'] } },
      })),
    requests: 1,
    refused: refused.map((objectApiName) => ({ objectApiName, message: 'no' })),
  }));

const runOf = (
  classifyMet: ClassifyMet | undefined,
  mode: 'standard' | 'everything' = 'standard',
): ForgeRunAnonymization => {
  const run = anonymizingTheMet(
    GRAPH,
    (graph) => runAnonymization(true, graph, { name: 'redact' }, ofItsName, mode),
    classifyMet,
  );
  if (!run) throw new Error('The run anonymizes.');
  return run;
};

describe('anonymizingTheMet', () => {
  it.each(['standard', 'everything'] as const)(
    'anonymizes, in the mode %s, the field the org designates on an object met, with those its name tells',
    async (mode) => {
      const classifyMet = classifying();
      const run = runOf(classifyMet, mode);
      expect(fieldsAnonymizedOn(run, 'Product2', DESCRIBED)).toEqual(['Mobile__c']);
      await run.meet?.(['Case', 'Product2', 'Product2']);
      expect(classifyMet.mock.calls).toEqual([[['Product2']]]);
      expect(fieldsAnonymizedOn(run, 'Product2', DESCRIBED)).toEqual(['Inventor__c', 'Mobile__c']);
      expect(run.classes).toEqual({ Product2: { Inventor__c: 'PII' } });
      expect(run.methods).toEqual({ name: 'redact' });
      // The object of the graph as it was.
      expect(run.fields['Case']).toEqual(['Phone__c']);
    },
  );

  it('redacts no more, as a short text, the field it now anonymizes whole', async () => {
    const run = runOf(classifying(), 'everything');
    const texts = (): string[] =>
      (run.shortTextsOf?.('Product2', DESCRIBED) ?? []).map((field) => field.name);
    expect(texts()).toContain('Inventor__c');
    await run.meet?.(['Product2']);
    expect(texts()).not.toContain('Inventor__c');
  });

  it('asks of each object once, one the graph left out among them, and leaves what was unticked', async () => {
    const classifyMet = classifying();
    const run = runOf(classifyMet);
    await run.meet?.(['Product2']);
    await run.meet?.(['Product2', 'Asset']);
    await run.meet?.(['Asset']);
    expect(classifyMet.mock.calls).toEqual([[['Product2']], [['Asset']]]);
    expect(run.fields['Asset']).toEqual(['Inventor__c']);
    expect(run.fields['Product2']).toEqual(['Inventor__c']);
  });

  it('leaves as read the field its caller was asked to leave, not redacted either', async () => {
    const classify = classifying();
    const run = runOf(async (objects) => {
      const read = await classify(objects);
      return read && { ...read, asRead: { Product2: ['Inventor__c'] } };
    }, 'everything');
    await run.meet?.(['Product2']);
    expect(fieldsAnonymizedOn(run, 'Product2', DESCRIBED)).toEqual(['Mobile__c']);
    const texts = run.shortTextsOf?.('Product2', DESCRIBED) ?? [];
    expect(texts.map((field) => field.name)).not.toContain('Inventor__c');
  });

  it('goes on by the names of the fields where the org refuses, or no session reads it', async () => {
    const refused = runOf(classifying(['Product2']));
    await refused.meet?.(['Product2']);
    expect(fieldsAnonymizedOn(refused, 'Product2', DESCRIBED)).toEqual(['Mobile__c']);
    const unread = runOf(async () => undefined);
    await unread.meet?.(['Product2']);
    expect(fieldsAnonymizedOn(unread, 'Product2', DESCRIBED)).toEqual(['Mobile__c']);
  });

  it('rejects as the caller stops the run', async () => {
    const run = runOf(async () => {
      throw new Error('stopped');
    });
    await expect(run.meet?.(['Product2'])).rejects.toThrow('stopped');
  });

  it('asks nothing of a run handed no way to, nor of one that anonymizes nothing', () => {
    expect(runOf(undefined)).not.toHaveProperty('meet');
    expect(anonymizingTheMet(GRAPH, () => undefined, classifying())).toBeUndefined();
  });
});

describe('ObjectsMetByARun', () => {
  const refusal = { objectApiName: 'Product2', message: 'no' };
  const checkbox = {
    objectApiName: 'Product2',
    fieldApiName: 'Is_Insured__c',
    classification: { classification: 'PII' as const, complianceGroups: ['GDPR'] },
    kind: 'checkbox' as const,
  };
  const RESULT = {
    status: 'success',
    graph: {
      ...GRAPH,
      classification: { requests: 2, refused: [{ ...refusal, objectApiName: 'Case' }] },
    },
  } as ForgeExecutionResult;

  it('asks about those the org did not say it of with the rest of the question, and names them in the result', async () => {
    const met = new ObjectsMetByARun(classifying(['Product2']), 'standard');
    expect(met.asking(undefined)).toBeUndefined();
    expect(met.inResult(RESULT)).toBe(RESULT);
    await met.classify(['Product2', 'PricebookEntry']);
    const copied = { objects: [{ objectApiName: 'Case', fields: ['SSN__c'] }] };
    expect(met.asking({ copiedAsReadBefore: copied, classificationNotRead: [] })).toEqual({
      copiedAsReadBefore: copied,
      classificationNotRead: [refusal],
    });
    expect(met.asking(undefined)).toEqual({ classificationNotRead: [refusal] });
    expect(met.inResult(RESULT).graph.classification).toEqual({
      requests: 3,
      refused: [{ ...refusal, objectApiName: 'Case' }, refusal],
    });
  });

  it('names once an object the run it takes up was told of already', async () => {
    const met = new ObjectsMetByARun(classifying(['Product2']), 'standard');
    await met.classify(['Product2']);
    const before = [{ ...refusal, message: 'then' }];
    expect(met.asking({ classificationNotRead: before })).toEqual({
      classificationNotRead: [refusal],
    });
    const { graph } = RESULT;
    const earlier = {
      ...RESULT,
      graph: { ...graph, classification: { requests: 1, refused: before } },
    };
    expect(met.inResult(earlier).graph.classification?.refused).toEqual([refusal]);
  });

  it('unticks a checkbox the org classifies in the mode everything alone, and names it copied in the other', async () => {
    const read = async (): Promise<ForgeClassificationResult> => ({
      objects: [],
      requests: 1,
      refused: [],
      copied: [checkbox],
    });
    const standard = new ObjectsMetByARun(read, 'standard');
    expect((await standard.classify(['Product2']))?.objects).toEqual([]);
    expect(standard.asking(undefined)).toBeUndefined();
    expect(standard.inResult(RESULT).graph.classification?.copied).toEqual([checkbox]);

    const everything = new ObjectsMetByARun(read, 'everything');
    expect((await everything.classify(['Product2']))?.objects).toEqual([
      { objectApiName: 'Product2', fields: { Is_Insured__c: checkbox.classification } },
    ]);
    expect(everything.inResult(RESULT).graph.classification).not.toHaveProperty('copied');
  });

  it('says nothing where the session reads no classification', async () => {
    const met = new ObjectsMetByARun(async () => undefined, 'standard');
    expect(await met.classify(['Product2'])).toBeUndefined();
    expect(met.inResult(RESULT)).toBe(RESULT);
  });
});

describe('the objects of a run', () => {
  it('are those it holds a row of, once read', () => {
    const read = new Map([
      ['Product2', { records: [{}] }],
      ['PricebookEntry', { records: [] }],
    ]);
    expect(objectsRead(read)).toEqual(['Product2']);
  });

  it('are those it writes rows of, in hand or counted, and those of the parents it may copy', () => {
    expect(
      objectsWritten([
        { objectApiName: 'Contact', rows: [{}], mayFetch: ['Account'] },
        { objectApiName: 'Lead', rows: [], counted: { rows: 3 } },
        { objectApiName: 'Task', rows: [], counted: { rows: 0 }, mayFetch: ['Event'] },
        { objectApiName: 'Asset', rows: [] },
      ]),
    ).toEqual(['Contact', 'Account', 'Lead']);
  });
});
