import { describe, expect, it } from 'vitest';

import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';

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

  it('leaves out a field the graph named and someone unticked', () => {
    const missed = fieldsNoNodeNamed(
      graphOf(['Name', 'Phone', 'Description'], ['Phone']),
      'everything',
    );

    expect(missed.Account?.(ACCOUNT)).toEqual([]);
  });

  it('names nothing in the mode standard, or of a run that did not say its mode', () => {
    expect(fieldsNoNodeNamed(graphOf(['Phone']), 'standard')).toEqual({});
    expect(fieldsNoNodeNamed(graphOf(['Phone']), undefined)).toEqual({});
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

describe('holdsWhatARedactionReplaces', () => {
  it.each([
    ['Write to paul.okafor@corp-sample.example', true],
    ['Call +33 1 23 45 67 89 on Mondays', true],
    ['Met at the fair, order 4512', false],
    ['', false],
  ])('%s: %s', (text, held) => {
    expect(holdsWhatARedactionReplaces(text)).toBe(held);
  });
});
