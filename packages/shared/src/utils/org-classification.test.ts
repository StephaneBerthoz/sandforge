import { describe, it, expect } from 'vitest';

import type { ForgeGraph, ForgeGraphNode } from '../types/forge.types.js';
import { forgeGraphNodeSchema } from '../schemas/forge.schema.js';
import {
  orgClassificationLabel,
  orgClassifiedFieldsOf,
  forgeClassificationInMode,
  forgeFieldsChosen,
  orgAloneNames,
  withForgeClassification,
} from './org-classification.js';

function node(
  objectApiName: string,
  piiFields: string[],
  anonymizeFields: string[],
): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 10,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields,
    anonymizeFields,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 10,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

function graph(...nodes: ForgeGraphNode[]): ForgeGraph {
  return { nodes, edges: [], totalRecords: 1, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

const gdpr = { complianceGroups: ['GDPR'], classification: 'PII' as const };

describe('orgClassificationLabel', () => {
  it('says the groups, then the level', () => {
    expect(
      orgClassificationLabel({ complianceGroups: ['GDPR', 'PII'], sensitivityLevel: 'Restricted' }),
    ).toBe('GDPR, PII · Restricted');
    expect(orgClassificationLabel({ complianceGroups: ['GDPR'] })).toBe('GDPR');
    expect(orgClassificationLabel({ complianceGroups: [], sensitivityLevel: 'Restricted' })).toBe(
      'Restricted',
    );
  });
});

describe('orgAloneNames, and forgeFieldsChosen', () => {
  /** A contact whose `Email` is recognized and classified, and whose `Badge__c` the org alone names. */
  const contact = (anonymizeFields: string[], facts = true): ForgeGraphNode => ({
    ...node('Contact', ['Email', 'Title', 'Badge__c'], anonymizeFields),
    ...(facts ? { piiFieldFacts: { Email: { type: 'email' }, Title: { type: 'string' } } } : {}),
    orgClassified: { Email: gdpr, Badge__c: gdpr },
  });

  it.each([
    ['with what its describe said of each', true],
    ['read before that was kept, by its place', false],
  ])('tells a field the org alone names from one recognized and classified, %s', (_how, facts) => {
    const alone = (field: string): boolean => orgAloneNames(contact([], facts), field);

    expect(['Email', 'Title', 'Badge__c'].filter(alone)).toEqual(['Badge__c']);
    expect(alone('Industry')).toBe(false);
  });

  it('takes the last field a describe named, classified too, for one the org alone names where nothing else tells them apart', () => {
    const { piiFieldFacts, ...unsaid } = contact([]);
    const last = { ...unsaid, piiFields: ['Title', 'Email'], orgClassified: { Email: gdpr } };

    expect(orgAloneNames(last, 'Email')).toBe(true);
    expect(orgAloneNames({ ...last, piiFieldFacts }, 'Email')).toBe(false);
  });

  it('finds a choice in one recognized field selected, classified or not, and none in those the org alone names', () => {
    expect(forgeFieldsChosen([contact(['Email'])])).toBe(true);
    expect(forgeFieldsChosen([contact(['Badge__c']), contact(['Title'])])).toBe(true);
    expect(forgeFieldsChosen([contact(['Badge__c']), contact([])])).toBe(false);
    const older = { ...contact([]), anonymizeFields: undefined } as unknown as ForgeGraphNode;
    expect(forgeFieldsChosen([older])).toBe(false);
  });
});

describe('forgeClassificationInMode', () => {
  const kept = (fieldApiName: string, kind: 'checkbox' | 'optOut' | 'time') => ({
    objectApiName: 'Contact',
    fieldApiName,
    classification: gdpr,
    kind,
  });
  const read = {
    objects: [{ objectApiName: 'Contact', fields: { Reference__c: gdpr } }],
    requests: 1,
    refused: [],
    copied: [
      kept('Flag_3__c', 'checkbox'),
      kept('Survey_Opt_Out__c', 'optOut'),
      kept('Rounds_At__c', 'time'),
      { ...kept('Flag_4__c', 'checkbox'), objectApiName: 'Lead' },
    ],
  };

  it('has the mode everything anonymize a checkbox the org classifies, and leave an opt-out and a time', () => {
    expect(forgeClassificationInMode(read, 'everything')).toEqual({
      objects: [
        { objectApiName: 'Contact', fields: { Reference__c: gdpr, Flag_3__c: gdpr } },
        { objectApiName: 'Lead', fields: { Flag_4__c: gdpr } },
      ],
      requests: 1,
      refused: [],
      copied: [kept('Survey_Opt_Out__c', 'optOut'), kept('Rounds_At__c', 'time')],
    });
    expect(
      forgeClassificationInMode({ ...read, copied: [kept('Flag_3__c', 'checkbox')] }, 'everything'),
    ).not.toHaveProperty('copied');
  });

  it('leaves the read as it is in the mode standard, and when no mode is said', () => {
    expect(forgeClassificationInMode(read, 'standard')).toBe(read);
    expect(forgeClassificationInMode(read, undefined)).toBe(read);
  });
});

describe('withForgeClassification', () => {
  it('leaves as it is a field it adds that the person left so, and keeps it personal', () => {
    const merged = withForgeClassification(
      graph(node('Contact', ['Email'], ['Email'])),
      {
        objects: [{ objectApiName: 'Contact', fields: { Badge__c: gdpr, Tier__c: gdpr } }],
        requests: 1,
        refused: [],
      },
      true,
      { Contact: ['Badge__c', 'Email'] },
    );
    // One chosen on the graph before the read answered keeps the choice.
    expect(merged.nodes[0]?.anonymizeFields).toEqual(['Email', 'Tier__c']);
    expect(merged.nodes[0]?.piiFields).toEqual(['Email', 'Badge__c', 'Tier__c']);
  });

  it('makes a classified field a personal field of its node, selected when the run anonymizes', () => {
    const merged = withForgeClassification(
      graph(node('Contact', ['Email'], ['Email'])),
      {
        objects: [{ objectApiName: 'Contact', fields: { Reference__c: gdpr } }],
        requests: 1,
        refused: [],
      },
      true,
    );
    expect(merged.nodes[0].piiFields).toEqual(['Email', 'Reference__c']);
    expect(merged.nodes[0].anonymizeFields).toEqual(['Email', 'Reference__c']);
    expect(merged.nodes[0].orgClassified).toEqual({ Reference__c: gdpr });
    expect(merged.classification).toEqual({ requests: 1, refused: [] });
  });

  it('leaves a field the user deselected deselected, and selects nothing when the run does not anonymize', () => {
    const read = {
      objects: [{ objectApiName: 'Contact', fields: { Email: gdpr, Reference__c: gdpr } }],
      requests: 1,
      refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
    };
    const deselected = withForgeClassification(graph(node('Contact', ['Email'], [])), read, true);
    expect(deselected.nodes[0].anonymizeFields).toEqual(['Reference__c']);
    const off = withForgeClassification(graph(node('Contact', ['Email'], [])), read, false);
    expect(off.nodes[0].piiFields).toEqual(['Email', 'Reference__c']);
    expect(off.nodes[0].anonymizeFields).toEqual([]);
    expect(off.classification?.refused).toEqual([
      { objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' },
    ]);
  });

  it('keeps on the graph the classified fields the source user cannot see, for Review to say', () => {
    const hidden = [{ objectApiName: 'Contact', fieldApiName: 'Secret__c', classification: gdpr }];
    const merged = withForgeClassification(
      graph(node('Contact', ['Email'], ['Email'])),
      { objects: [], requests: 1, refused: [], hidden },
      true,
    );
    expect(merged.classification?.hidden).toEqual(hidden);
    // Never read, so never a field of the run.
    expect(merged.nodes[0].piiFields).toEqual(['Email']);
  });

  it('keeps on the graph the classified checkboxes the run copies as they are, for Review to say', () => {
    const copied = [
      {
        objectApiName: 'Contact',
        fieldApiName: 'Flag_3__c',
        classification: gdpr,
        kind: 'checkbox' as const,
      },
    ];
    const merged = withForgeClassification(
      graph(node('Contact', ['Email'], ['Email'])),
      { objects: [], requests: 1, refused: [], copied },
      true,
    );
    expect(merged.classification?.copied).toEqual(copied);
    expect(merged.nodes[0].piiFields).toEqual(['Email']);
  });

  it('adds nothing twice when the same read is merged again', () => {
    const read = {
      objects: [{ objectApiName: 'Contact', fields: { Reference__c: gdpr } }],
      requests: 1,
      refused: [],
    };
    const once = withForgeClassification(graph(node('Contact', [], [])), read, true);
    const twice = withForgeClassification(once, read, true);
    expect(twice.nodes[0].piiFields).toEqual(['Reference__c']);
    expect(twice.nodes[0].anonymizeFields).toEqual(['Reference__c']);
  });
});

describe('orgClassifiedFieldsOf', () => {
  it('lists the classified fields object by object', () => {
    const merged = {
      ...node('Contact', ['Reference__c'], []),
      orgClassified: { Reference__c: gdpr },
    };
    expect(orgClassifiedFieldsOf(graph(merged, node('Lead', [], [])))).toEqual([
      { objectApiName: 'Contact', fieldApiName: 'Reference__c', classification: gdpr },
    ]);
  });
});

describe('forgeGraphNodeSchema', () => {
  it('keeps the org classification of a node through a parse, which a run reads its class from', () => {
    const parsed = forgeGraphNodeSchema.parse({
      ...node('Contact', ['Reference__c'], ['Reference__c']),
      orgClassified: { Reference__c: gdpr },
    });
    expect(parsed.orgClassified).toEqual({ Reference__c: gdpr });
  });
});
