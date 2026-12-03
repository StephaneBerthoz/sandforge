import { describe, expect, it } from 'vitest';
import type { CompareDataComparison } from '@sandforge/shared';
import { commandOf, typedWord } from './invocation.js';
import { dataFillLines, describeData } from './compareData.js';

/** Two orgs alike on every count the comparison reads, but what `over` changes. */
function compared(over: Partial<CompareDataComparison> = {}): CompareDataComparison {
  return {
    objects: [{ objectApiName: 'Contact', source: 30, target: 30, counted: false }],
    notRecounted: 0,
    traits: {
      personAccounts: { source: 'off', target: 'off' },
      multiCurrency: { source: 'off', target: 'off' },
      stateCountryPicklists: { source: 'off', target: 'off' },
      currenciesInactiveInTarget: null,
    },
    recordTypes: [],
    recordTypesUnread: [],
    customSettings: [],
    customSettingsUncounted: 0,
    readAt: '2026-12-03T10:00:00.000Z',
    ...over,
  };
}

describe('describeData', () => {
  it('says the figures of an object it could not count again are the orgs own, and how many', () => {
    const lines = describeData(
      compared({
        objects: [{ objectApiName: 'Case', source: 600, target: 0, counted: false }],
        notRecounted: 1,
      }),
    );
    expect(lines).toContain(
      "    Case: ≈600 in the source, ≈0 in the target (the orgs' own figures)",
    );
    expect(lines.join('\n')).toContain('1 of them not counted again, past the bound or refused');
  });

  it('says which way state and country picklists differ, and what each way does to a record', () => {
    const onlyTarget = describeData(
      compared({
        traits: {
          ...compared().traits,
          stateCountryPicklists: { source: 'off', target: 'on' },
        },
      }),
    ).join('\n');
    expect(onlyTarget).toContain('the target takes only the states and countries of its lists');
    const onlySource = describeData(
      compared({
        traits: {
          ...compared().traits,
          stateCountryPicklists: { source: 'on', target: 'off' },
        },
      }),
    ).join('\n');
    expect(onlySource).toContain('the target keeps states and countries as text');
    expect(onlySource).toContain('SandForge turns none of them on');
  });

  it('gives the deployment of a record type the target lacks, and the setting of one it holds inactive', () => {
    const lines = describeData(
      compared({
        recordTypes: [
          {
            objectApiName: 'Account',
            recordType: 'Partner',
            sourceRecords: 12,
            inTarget: 'absent',
          },
          {
            objectApiName: 'Case',
            recordType: 'ins__Claim',
            sourceRecords: 1,
            inTarget: 'inactive',
          },
        ],
        recordTypesUnread: ['Opportunity'],
      }),
    ).join('\n');
    expect(lines).toContain('--deploy RecordType:Account.Partner deploys it, validated first');
    expect(lines).toContain('Setup › Object Manager › Case › Record Types activates it');
    expect(lines).toContain('not grouped by record type, past the bound or refused: Opportunity');
  });

  it('says the record types were not read, rather than that the target holds them all', () => {
    const lines = describeData(compared({ recordTypes: null })).join('\n');
    expect(lines).toContain('record types: not read');
    expect(lines).not.toContain('holds active each one');
  });

  it('names a custom setting the target holds no row of, and says how many it did not count', () => {
    const lines = describeData(
      compared({
        customSettings: [
          { objectApiName: 'Flags__c', source: 1, target: 0 },
          { objectApiName: 'Routing__c', source: 2, target: 'unread' },
        ],
        customSettingsUncounted: 4,
      }),
    ).join('\n');
    expect(lines).toContain('Flags__c: 1 row in the source, none in the target');
    expect(lines).toContain('in both: Routing__c 2 | unread');
    expect(lines).toContain('4 custom settings of the source not counted');
  });

  it('says when the target holds what the source holds, on everything it read', () => {
    const lines = describeData(compared()).join('\n');
    expect(lines).toContain('the target holds what the source holds, on everything compared');
  });
});

describe('dataFillLines', () => {
  it('gives for each object the target holds none of the line that clones its table, as a dry run', () => {
    const data = compared({
      objects: [
        { objectApiName: 'Invoice__c', source: 40, target: 0, counted: true },
        { objectApiName: 'Contact', source: 30, target: 2, counted: true },
      ],
    });
    expect(dataFillLines('SRC', 'my target', data)).toEqual([
      '  to fill an object the target holds none of, from the source, a dry run first:',
      `    ${commandOf('clone')} --object Invoice__c --source SRC --target ${typedWord('my target')} --dry-run`,
    ]);
    expect(dataFillLines('SRC', 'TGT', compared())).toEqual([]);
  });
});
