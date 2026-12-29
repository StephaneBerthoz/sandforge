import { describe, expect, it } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';

import {
  anonymizationChoicesJson,
  anonymizationChoicesLines,
  withFieldsAsRead,
} from './anonymizationChoices.js';

const FROM = { flag: '--config' as const, path: 'choices.json' };

const node = (objectApiName: string, anonymizeFields: string[]): unknown => ({
  objectApiName,
  included: true,
  piiFields: ['FirstName', 'LastName', 'Badge__c'],
  anonymizeFields,
});

describe('withFieldsAsRead', () => {
  const graph = {
    nodes: [
      node('Contact', ['FirstName', 'LastName', 'Badge__c']),
      node('Lead', ['FirstName', 'LastName']),
    ],
    edges: [],
  } as unknown as ForgeGraph;

  it('takes the fields the file copies as they are out of what the clone anonymizes, whatever their case', () => {
    const read = withFieldsAsRead(graph, { contact: ['lastname'], Task: ['Subject'] });

    expect(read.nodes.map((each) => each.anonymizeFields)).toEqual([
      // A field found personal since the file was written is anonymized.
      ['FirstName', 'Badge__c'],
      ['FirstName', 'LastName'],
    ]);
    // Personal still: the clone says it copies it.
    expect(read.nodes[0].piiFields).toContain('LastName');
    expect(graph.nodes[0].anonymizeFields).toHaveLength(3);
  });

  it('leaves the graph as it is where the file names none', () => {
    expect(withFieldsAsRead(graph, undefined)).toBe(graph);
  });
});

describe('what a clone says of the anonymization its file chose', () => {
  it('names each method and each field copied as it is', () => {
    const args = {
      choicesFrom: FROM,
      anonymizationRules: { email: 'hash', name: 'nullify' } as const,
      fieldsAsRead: { Contact: ['Title'], Lead: ['Company', 'Title'] },
    };
    expect(anonymizationChoicesLines(args)).toEqual([
      '  methods: email hash, name nullify',
      '  personal fields copied as they are: Contact.Title, Lead.Company, Lead.Title',
    ]);
    expect(anonymizationChoicesJson(args)).toEqual({
      anonymization: { rules: args.anonymizationRules, fieldsAsRead: args.fieldsAsRead },
    });
  });

  it('says nothing where the file chose neither', () => {
    const args = { choicesFrom: FROM, anonymizationRules: {} };
    expect(anonymizationChoicesLines(args)).toEqual([]);
    expect(anonymizationChoicesJson(args)).toEqual({});
  });
});
