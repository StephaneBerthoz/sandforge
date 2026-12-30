import { describe, expect, it } from 'vitest';

import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';

import { COMPUTED_NUMBERS, LOOK_ALIKES, PERSONAL_NUMBERS } from '../../test/numberFields.js';
import { fieldsNoNodeNamed, holdsWhatARedactionReplaces } from './fieldsNoNodeNamed.js';

/** An account as a describe gives it, with a field the org computes and look-alikes of a name. */
const ACCOUNT = {
  name: 'Account',
  fields: [
    { name: 'Id', type: 'id', createable: false, updateable: false },
    { name: 'Name', type: 'string', createable: true, updateable: true },
    { name: 'Phone', type: 'phone', createable: true, updateable: true },
    { name: 'Description', type: 'textarea', createable: true, updateable: true },
    { name: 'Contact_Email__c', type: 'email', createable: false, updateable: false },
    { name: 'Industry', type: 'picklist', createable: true, updateable: true },
    { name: 'NumberOfEmployees', type: 'int', createable: true, updateable: true },
    { type: 'string' },
  ],
};

/** A graph of one account, which names the fields given as personal. */
function graphOf(named: string[], anonymizeFields: string[] | undefined = named): ForgeGraph {
  const node = {
    objectApiName: 'Account',
    included: true,
    fieldCount: 7,
    piiFields: named,
    anonymizeFields,
  } as unknown as ForgeGraphNode;
  return {
    nodes: [node],
    edges: [],
    totalRecords: 1,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

describe('fieldsNoNodeNamed', () => {
  it('names what the mode everything covers and a graph read in the mode standard did not name', () => {
    const missed = fieldsNoNodeNamed(graphOf(['Phone']), 'everything');

    expect(missed.Account?.(ACCOUNT)).toEqual(['Name', 'Description']);
  });

  it('names a person’s number held as a number, which a version before 1.96.0 copied as read, and nothing that counts', () => {
    const missed = fieldsNoNodeNamed(graphOf(['Phone']), 'everything');
    const described = {
      name: 'Account',
      fields: [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS],
    };

    expect(new Set(missed.Account?.(described))).toEqual(
      new Set(PERSONAL_NUMBERS.map((field) => field.name)),
    );
  });

  it('leaves out a field the graph named and someone unticked', () => {
    const graph = graphOf(['Name', 'Phone', 'Description'], ['Phone']);

    const missed = fieldsNoNodeNamed({ ...graph, leftAsChosen: true }, 'everything');

    expect(missed.Account?.(ACCOUNT)).toEqual([]);
  });

  it('names a field left by a run that does not say who left it: a template or a preset of a standard one held it', () => {
    const graph = graphOf(['Contact_Email__c', 'Name', 'Phone', 'Description'], ['Phone']);

    expect(fieldsNoNodeNamed(graph, 'everything').Account?.(ACCOUNT)).toEqual([
      'Name',
      'Description',
    ]);
    // In standard, a template holds its run to what it lists.
    expect(fieldsNoNodeNamed(graph, 'standard').Account?.(ACCOUNT)).toEqual([]);
  });

  it('names in the mode standard what a graph read of another org did not name, and nothing of a graph read for its run', () => {
    const graph = graphOf(['Contact_Email__c', 'Region__c'], ['Region__c']);

    expect(fieldsNoNodeNamed(graph, 'standard').Account?.(ACCOUNT)).toEqual(['Phone']);
    expect(fieldsNoNodeNamed(graph, undefined).Account?.(ACCOUNT)).toEqual(['Phone']);
    expect(fieldsNoNodeNamed({ ...graph, leftAsChosen: true }, 'standard')).toEqual({});
    expect(fieldsNoNodeNamed({ ...graph, leftAsChosen: true }, undefined)).toEqual({});
  });

  it('says nothing of an object whose node knew none of its fields, which the run read itself', () => {
    const graph = graphOf([]);
    const [node] = graph.nodes;
    const unread = { ...graph, nodes: [{ ...node!, fieldCount: 0 }] };

    expect(fieldsNoNodeNamed(unread, 'everything')).toEqual({});
  });

  it('reads a node that says nothing of its selection, and a describe with no fields', () => {
    const missed = fieldsNoNodeNamed(graphOf(['Phone'], undefined), 'everything');

    expect(missed.Account?.(ACCOUNT)).toEqual(['Name', 'Description']);
    expect(missed.Account?.(null)).toEqual([]);
    expect(missed.Account?.({ name: 'Account' })).toEqual([]);
  });
});

describe('fieldsNoNodeNamed, of a graph read with the anonymization off', () => {
  /** Every personal field found on the account and none selected, as a run that did not anonymize left it. */
  const unselected = (change: Partial<ForgeGraphNode> = {}): ForgeGraph => {
    const graph = graphOf(['Name', 'Phone', 'Description'], []);
    return { ...graph, nodes: [{ ...graph.nodes[0]!, ...change }] };
  };

  it('names in either mode what the graph named and selected on no object: nobody unticked it', () => {
    const everything = fieldsNoNodeNamed(unselected(), 'everything');
    const standard = fieldsNoNodeNamed(unselected({ piiFields: ['Phone'] }), 'standard');

    expect(everything.Account?.(ACCOUNT)).toEqual(['Name', 'Phone', 'Description']);
    expect(standard.Account?.(ACCOUNT)).toEqual(['Phone']);
    expect(
      fieldsNoNodeNamed(unselected({ piiFields: ['Phone'] }), undefined).Account?.(ACCOUNT),
    ).toEqual(['Phone']);
  });

  it('names them too when Review selected by itself the fields the org alone classifies', () => {
    const classified = unselected({
      piiFields: ['Name', 'Phone', 'Industry'],
      anonymizeFields: ['Industry'],
      orgClassified: { Industry: { complianceGroups: ['GDPR'], classification: 'PII' } },
    });

    expect(fieldsNoNodeNamed(classified, 'standard').Account?.(ACCOUNT)).toEqual(['Name', 'Phone']);
  });

  it('leaves out every field someone unticked, when they left them all', () => {
    const left = { ...unselected({ piiFields: ['Phone'] }), leftAsChosen: true as const };

    expect(fieldsNoNodeNamed(left, 'standard')).toEqual({});
    expect(fieldsNoNodeNamed(left, 'everything').Account?.(ACCOUNT)).toEqual([
      'Name',
      'Description',
    ]);
  });

  it('takes for a choice a field SandForge recognizes and the org classifies too', () => {
    const chosen = unselected({
      piiFields: ['Name', 'Phone'],
      piiFieldFacts: { Name: { type: 'string' }, Phone: { type: 'phone' } },
      anonymizeFields: ['Phone'],
      orgClassified: { Phone: { complianceGroups: ['GDPR'], classification: 'PII' } },
    });

    expect(fieldsNoNodeNamed(chosen, 'standard').Account?.(ACCOUNT)).toEqual([]);
  });

  it('takes one field kept on any object for a choice, and names nothing of the mode standard', () => {
    const graph = unselected();
    const contact = {
      ...graph.nodes[0]!,
      objectApiName: 'Contact',
      piiFields: ['LastName', 'Email'],
      anonymizeFields: ['LastName'],
    };

    const missed = fieldsNoNodeNamed({ ...graph, nodes: [...graph.nodes, contact] }, 'standard');

    expect(missed.Account?.(ACCOUNT)).toEqual([]);
  });

  it('leaves out a field the org computes, which no run writes', () => {
    const graph = unselected({ piiFields: ['Contact_Email__c', 'Phone'] });

    expect(fieldsNoNodeNamed(graph, 'standard').Account?.(ACCOUNT)).toEqual(['Phone']);
  });

  it('says nothing in the mode standard of a graph read for its run that names no personal field', () => {
    expect(fieldsNoNodeNamed({ ...graphOf([]), leftAsChosen: true }, 'standard')).toEqual({});
  });
});

describe('holdsWhatARedactionReplaces', () => {
  it.each([
    ['Write to paul.okafor@corp-sample.example', true],
    ['Call +33 1 23 45 67 89 on Mondays', true],
    ['Sent from [82.64.1.7]', true],
    ['Met at the fair, order 4512', false],
    ['', false],
  ])('%s: %s', (text, held) => {
    expect(holdsWhatARedactionReplaces(text)).toBe(held);
  });
});
