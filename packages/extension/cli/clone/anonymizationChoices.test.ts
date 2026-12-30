import { describe, expect, it } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';

import {
  anonymizationChoicesJson,
  anonymizationChoicesLines,
  classifiedAsAsked,
  withFieldsAsRead,
  withListsOfNoneSetAside,
} from './anonymizationChoices.js';
import type { CliArgs } from './args.js';

const FROM = { flag: '--config' as const, path: 'choices.json' };

const node = (objectApiName: string, anonymizeFields: string[]): unknown => ({
  objectApiName,
  included: true,
  piiFields: ['FirstName', 'LastName', 'Badge__c'],
  anonymizeFields,
});

describe('withListsOfNoneSetAside', () => {
  const graph = { nodes: [node('Contact', []), node('Account', [])] } as unknown as ForgeGraph;
  const nodes = graph.nodes.map((each) => ({ ...each, fieldCount: 12 }));
  const asked = (contact: string[]): CliArgs => {
    const fields = [
      { objectApiName: 'Contact', fieldNames: contact },
      { objectApiName: 'Account', fieldNames: [] },
    ];
    return { anonymizeFields: fields, anonymizeFieldsOf: 'Open cases' } as unknown as CliArgs;
  };

  it('sets aside the lists of a template that hold no field recognized on the objects described', () => {
    const args = asked(['Ref__c']);

    expect(withListsOfNoneSetAside(args, { nodes })).toEqual({
      anonymizeFieldsOf: 'Open cases',
      anonymizeFields: undefined,
      fieldsSetAside: {
        template: 'Open cases',
        fields: args.anonymizeFields,
        namesNone: true,
        askedBy: [],
      },
    });
  });

  it('leaves as they are the lists that hold one, and a line that has none', () => {
    const chosen = asked(['Ref__c', 'LastName']);
    expect(withListsOfNoneSetAside(chosen, { nodes })).toBe(chosen);
    const none = {} as unknown as CliArgs;
    expect(withListsOfNoneSetAside(none, { nodes })).toBe(none);
  });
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

  it('adds what the source org classifies, but the fields the file copies as they are', () => {
    const read = {
      objects: [
        {
          objectApiName: 'Lead',
          fields: {
            Rate__c: { complianceGroups: ['GDPR'], classification: 'PII' as const },
            Note__c: { complianceGroups: ['GDPR'], classification: 'PII' as const },
          },
        },
      ],
      requests: 1,
      refused: [],
    };
    const lead = classifiedAsAsked(graph, read, { fieldsAsRead: { Lead: ['Rate__c'] } }).nodes[1];
    expect(lead.anonymizeFields).toEqual(['FirstName', 'LastName', 'Note__c']);
    expect(lead.piiFields).toContain('Rate__c');
    // A session that cannot read the classification leaves them out all the same.
    expect(classifiedAsAsked(graph, undefined, {})).toBe(graph);
    expect(
      classifiedAsAsked(graph, undefined, { fieldsAsRead: { Lead: ['LastName'] } }).nodes[1]
        .anonymizeFields,
    ).toEqual(['FirstName']);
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
