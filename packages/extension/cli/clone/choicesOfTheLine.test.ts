import { describe, expect, it } from 'vitest';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';

import { parseArgs } from '../sandforge-clone';
import { asKeptBefore, choicesKeptIn, choicesOfTheLine } from './choicesOfTheLine.js';

const LINE = ['--record', '001000000000001AAA', '--source', 'SRC', '--target', 'TGT'];
const choicesOf = (...flags: string[]): Partial<ForgeConfig> =>
  choicesOfTheLine(parseArgs(['node', 'sandforge-clone.ts', ...LINE, ...flags]));

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'full',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};
const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};
const LEFT = { fieldExclusions: { Contact: ['AccountId'] } };

describe('the choices of the line of a clone, as its config holds them', () => {
  it('holds each under the key the run reads it from', () => {
    expect(
      choicesOf(
        ...['--exclude', 'Contact.AccountId', '--exclude-object', 'Case'],
        ...['--owner-map', '005000000000001AAA=005000000000002AAA', '--owners', 'me'],
        ...['--filter', "Contact=Department = 'Sales'", '--map', 'Contact.Old__c=New__c'],
        ...['--apply-assignment-rules', '--dry-run'],
      ),
    ).toEqual({
      ...LEFT,
      excludedObjects: ['Case'],
      ownerMappings: { '005000000000001AAA': '005000000000002AAA' },
      owners: 'me',
      objectSoqlFilters: { Contact: "Department = 'Sales'" },
      fieldMappings: { Contact: { Old__c: 'New__c' } },
      applyAssignmentRules: true,
      dryRun: true,
    });
  });

  it('holds none of what the line does not give', () => {
    expect(choicesOf()).toEqual({});
  });
});

describe('the choices the journal of a clone kept', () => {
  const startedWith = { graph: GRAPH, config: CONFIG };

  it('are those of its config, none given among them, once its journal keeps its options', () => {
    expect(choicesKeptIn({ options: {}, startedWith })).toBe(CONFIG);
  });

  it('are not known of a clone from records an earlier version began, unless its config names some', () => {
    const { recordId, ...rest } = CONFIG;
    const query = { ...rest, inputMode: 'soql', queryScope: 'records' } as const;
    expect(recordId).toBeDefined();
    expect(choicesKeptIn({ startedWith })).toBeUndefined();
    expect(choicesKeptIn({ startedWith: { graph: GRAPH, config: query } })).toBeUndefined();
    const named = { ...CONFIG, ...LEFT };
    expect(choicesKeptIn({ startedWith: { graph: GRAPH, config: named } })).toBe(named);
    expect(choicesKeptIn(undefined)).toBeUndefined();
  });

  it('are those of its config for whole tables and the whole org, which earlier versions wrote there', () => {
    const tables = { ...CONFIG, inputMode: 'soql' } as const;
    const org = { ...CONFIG, inputMode: 'org', depth: 'all' } as const;
    expect(choicesKeptIn({ startedWith: { graph: GRAPH, config: tables } })).toBe(tables);
    expect(choicesKeptIn({ startedWith: { graph: GRAPH, config: org } })).toBe(org);
  });
});

describe('a config held to what a journal of an earlier version could say of it', () => {
  it('is without its choices for a clone from records, and whole for any other', () => {
    const now = { ...CONFIG, ...LEFT, owners: 'me' } as const;
    expect(asKeptBefore(CONFIG, now)).toEqual(CONFIG);
    expect(asKeptBefore({ ...CONFIG, owners: 'same' }, now)).toEqual({ ...CONFIG, owners: 'me' });
    expect(asKeptBefore({ ...CONFIG, inputMode: 'soql' }, now)).toBe(now);
  });
});
