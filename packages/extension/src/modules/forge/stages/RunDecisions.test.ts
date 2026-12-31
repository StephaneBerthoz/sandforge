import { describe, it, expect } from 'vitest';
import type { RecordTypeAvailability } from '../../../core/metadata/recordTypeAvailability.js';
import type { RecordTypeNameParts } from '../../../core/metadata/recordTypeNames.js';
import { forgeGapId } from '@sandforge/shared';
import {
  DecisionTally,
  RunDecisions,
  recordTypeDecisionMappings,
  runDecisionsOf,
  whySkippedRowsIgnored,
  withRecordTypeDecisions,
} from './RunDecisions.js';

const recordType = (recordTypeId: string, developerName: string): RecordTypeAvailability => ({
  recordTypeId,
  developerName,
  name: developerName,
  available: true,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
});

describe('RunDecisions.countGiven', () => {
  it('counts a default given in place of a value the target does not take, and none the user did not choose', () => {
    const decisions = new RunDecisions({
      defaultValues: [{ object: 'Case', field: 'Region__c', value: 'South' }],
    });
    const tally = new DecisionTally();
    const change = (replacement: 'default' | 'decision' | 'first') => ({
      field: 'Region__c',
      replacedBy: 'South',
      replacement,
    });

    decisions.countGiven(
      'Case',
      [change('default'), change('decision'), change('first'), { field: 'Origin' }],
      tally,
    );

    expect(tally.list()).toEqual([
      { kind: 'set_default', objectApiName: 'Case', field: 'Region__c', to: 'South', rows: 1 },
    ]);
  });
});

describe('DecisionTally.takeBack', () => {
  it('counts a decision for one record less, and says none it changed no record by', () => {
    const tally = new DecisionTally();
    const given = { kind: 'set_default', objectApiName: 'Case', field: 'Region__c', to: 'South' };
    const applied = given as Parameters<DecisionTally['add']>[0];
    tally.add(applied);
    tally.add(applied);

    tally.takeBack({ ...applied, to: 'North' });
    tally.takeBack(applied);
    expect(tally.list()).toEqual([{ ...given, rows: 1 }]);

    tally.takeBack(applied);
    expect(tally.list()).toEqual([]);
  });
});

describe('RunDecisions.applyToRow', () => {
  it('answers with the defaults it gave', () => {
    const decisions = new RunDecisions({
      defaultValues: [
        { object: 'Case', field: 'Region__c', value: 'South' },
        { object: 'Case', field: 'Origin', value: 'Web' },
      ],
    });
    const row = { Origin: 'Phone' };

    expect(decisions.applyToRow('Case', row, undefined, new DecisionTally())).toEqual([
      { field: 'Region__c', to: 'South' },
    ]);
  });

  it('maps a picklist value for every row when the mapping names no record type', () => {
    const decisions = new RunDecisions({
      picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Phone' }],
    });
    const tally = new DecisionTally();
    const row: Record<string, unknown> = { Origin: 'Fax' };

    decisions.applyToRow('Case', row, 'Support', tally);

    expect(row).toEqual({ Origin: 'Phone' });
    expect(tally.list()).toEqual([
      {
        kind: 'map_value',
        objectApiName: 'Case',
        field: 'Origin',
        from: 'Fax',
        to: 'Phone',
        rows: 1,
      },
    ]);
  });

  it('maps a value only for the rows of the record type the mapping names', () => {
    const decisions = new RunDecisions({
      picklistValueMappings: [
        { object: 'Case', field: 'Origin', recordType: 'Support', from: 'Fax', to: 'Phone' },
      ],
    });
    const tally = new DecisionTally();
    const support: Record<string, unknown> = { Origin: 'Fax' };
    const other: Record<string, unknown> = { Origin: 'Fax' };
    const unknown: Record<string, unknown> = { Origin: 'Fax' };

    decisions.applyToRow('Case', support, 'Support', tally);
    decisions.applyToRow('Case', other, 'Billing', tally);
    decisions.applyToRow('Case', unknown, undefined, tally);

    expect([support, other, unknown]).toEqual([
      { Origin: 'Phone' },
      { Origin: 'Fax' },
      { Origin: 'Fax' },
    ]);
    expect(tally.list()[0]?.rows).toBe(1);
  });

  it('holds a mapping scoped to a package’s record type for its rows alone', () => {
    const decisions = new RunDecisions({
      picklistValueMappings: [
        { object: 'Case', field: 'Origin', recordType: 'ns__Support', from: 'Fax', to: 'Phone' },
      ],
    });
    const packaged: Record<string, unknown> = { Origin: 'Fax' };
    const orgOwn: Record<string, unknown> = { Origin: 'Fax' };

    decisions.applyToRow('Case', packaged, 'ns__Support', new DecisionTally());
    decisions.applyToRow('Case', orgOwn, 'Support', new DecisionTally());

    expect([packaged, orgOwn]).toEqual([{ Origin: 'Phone' }, { Origin: 'Fax' }]);
  });

  it('holds a mapping taken before record types were named with their namespace for the package’s rows still', () => {
    // Then a package's record type was named by its DeveloperName alone, and
    // a template kept the decision so.
    const decisions = new RunDecisions({
      picklistValueMappings: [
        { object: 'Case', field: 'Origin', recordType: 'Support', from: 'Fax', to: 'Phone' },
      ],
    });
    const row: Record<string, unknown> = { Origin: 'Fax' };

    decisions.applyToRow('Case', row, 'ns__Support', new DecisionTally());

    expect(row).toEqual({ Origin: 'Phone' });
  });

  describe('a bare name, among the record types the target holds', () => {
    const own: RecordTypeNameParts = { namespacePrefix: null, developerName: 'Support' };
    const packaged: RecordTypeNameParts = { namespacePrefix: 'ns', developerName: 'Support' };
    const other: RecordTypeNameParts = { namespacePrefix: 'other', developerName: 'Support' };
    const billing: RecordTypeNameParts = { namespacePrefix: null, developerName: 'Billing' };
    const mapped = (targetTypes: readonly RecordTypeNameParts[]) => {
      const decisions = new RunDecisions({
        picklistValueMappings: [
          { object: 'Case', field: 'Origin', recordType: 'Support', from: 'Fax', to: 'Phone' },
        ],
      });
      const rows = {
        own: { Origin: 'Fax' } as Record<string, unknown>,
        packaged: { Origin: 'Fax' } as Record<string, unknown>,
      };
      decisions.applyToRow('Case', rows.own, 'Support', new DecisionTally(), targetTypes);
      decisions.applyToRow('Case', rows.packaged, 'ns__Support', new DecisionTally(), targetTypes);
      return rows;
    };

    it('is the org’s own where a package’s carries the name too: the package’s rows go as read', () => {
      // A decision taken on the org's own Support remapped the rows of the
      // package's ns__Support, which nobody decided.
      expect(mapped([own, packaged, billing])).toEqual({
        own: { Origin: 'Phone' },
        packaged: { Origin: 'Fax' },
      });
    });

    it('is the package’s where it alone carries the name, as a decision kept before namespaces named it', () => {
      expect(mapped([packaged, billing]).packaged).toEqual({ Origin: 'Phone' });
    });

    it('is no package’s where two carry it and the org has none of its own', () => {
      expect(mapped([packaged, other]).packaged).toEqual({ Origin: 'Fax' });
    });

    it('holds back the rows of the org’s own record type alone where a package’s carries the name too', () => {
      const decisions = new RunDecisions({
        skippedRows: [
          {
            object: 'Case',
            gapId: forgeGapId('picklist_value_refused', 'Case', 'Origin', 'Support', 'Fax'),
          },
        ],
      });
      const fax = (field: string): unknown => (field === 'Origin' ? 'Fax' : undefined);
      const holds = (recordType: string, targetTypes: readonly RecordTypeNameParts[]) =>
        decisions.holdsBack('Case', fax, recordType, new DecisionTally(), targetTypes);

      expect(holds('Support', [own, packaged])).toBe(true);
      expect(holds('ns__Support', [own, packaged])).toBe(false);
      expect(holds('ns__Support', [packaged])).toBe(true);
    });
  });

  it('maps a value for the rows of an object without record types when the mapping names its master', () => {
    // A gap found on such rows names their record type Master: a mapping
    // taken on it matched no row, which the run knows no record type of.
    const decisions = new RunDecisions({
      picklistValueMappings: [
        { object: 'Invoice__c', field: 'Stage__c', recordType: 'Master', from: 'Late', to: 'Open' },
      ],
    });
    const tally = new DecisionTally();
    const row: Record<string, unknown> = { Stage__c: 'Late' };

    decisions.applyToRow('Invoice__c', row, undefined, tally);

    expect(row).toEqual({ Stage__c: 'Open' });
    expect(tally.list()).toEqual([
      expect.objectContaining({ kind: 'map_value', recordType: 'Master', rows: 1 }),
    ]);
  });

  it('leaves the field out of a row whose value is mapped to nothing', () => {
    const decisions = new RunDecisions({
      picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: null }],
    });
    const tally = new DecisionTally();
    const row: Record<string, unknown> = { Origin: 'Fax', Subject: 'Hello' };

    decisions.applyToRow('Case', row, undefined, tally);

    expect(row).toEqual({ Subject: 'Hello' });
    expect(tally.list()).toEqual([
      { kind: 'leave_empty', objectApiName: 'Case', field: 'Origin', from: 'Fax', rows: 1 },
    ]);
  });

  it('maps one selection of a multi-select value, and keeps the others', () => {
    const decisions = new RunDecisions({
      picklistValueMappings: [
        { object: 'Account', field: 'Regions__c', from: 'North', to: 'Nord' },
        { object: 'Account', field: 'Regions__c', from: 'Gone', to: null },
      ],
    });
    const row: Record<string, unknown> = { Regions__c: 'North;Gone;South' };

    decisions.applyToRow('Account', row, undefined, new DecisionTally());

    expect(row).toEqual({ Regions__c: 'Nord;South' });
  });

  it('gives a default only to a field the row leaves empty, never over a value it holds', () => {
    const decisions = new RunDecisions({
      defaultValues: [{ object: 'Case', field: 'Region__c', value: 'North' }],
    });
    const tally = new DecisionTally();
    const empty: Record<string, unknown> = { Region__c: '' };
    const missing: Record<string, unknown> = {};
    const held: Record<string, unknown> = { Region__c: 'South' };

    for (const row of [empty, missing, held]) decisions.applyToRow('Case', row, undefined, tally);

    expect([empty, missing, held]).toEqual([
      { Region__c: 'North' },
      { Region__c: 'North' },
      { Region__c: 'South' },
    ]);
    expect(tally.list()).toEqual([
      { kind: 'set_default', objectApiName: 'Case', field: 'Region__c', to: 'North', rows: 2 },
    ]);
  });

  it('gives a field only a person account holds its default on the person accounts alone', () => {
    const decisions = new RunDecisions({
      defaultValues: [
        { object: 'Account', field: 'Birth_Date__pc', value: '1990-01-01' },
        { object: 'Account', field: 'Region__c', value: 'North' },
      ],
    });
    const tally = new DecisionTally();
    const given = (['person', 'business', 'personAsBusiness'] as const).map((kind) => {
      const row: Record<string, unknown> = {};
      decisions.applyToRow('Account', row, undefined, tally, undefined, kind);
      return row;
    });

    expect(given).toEqual([
      { Birth_Date__pc: '1990-01-01', Region__c: 'North' },
      { Region__c: 'North' },
      { Region__c: 'North' },
    ]);
    expect(tally.list()).toContainEqual({
      kind: 'set_default',
      objectApiName: 'Account',
      field: 'Birth_Date__pc',
      to: '1990-01-01',
      rows: 1,
    });
  });

  it('changes nothing of an object no decision names', () => {
    const decisions = new RunDecisions({
      defaultValues: [{ object: 'Case', field: 'Region__c', value: 'North' }],
    });
    const tally = new DecisionTally();
    const row: Record<string, unknown> = {};

    decisions.applyToRow('Contact', row, undefined, tally);

    expect(row).toEqual({});
    expect(tally.size).toBe(0);
  });
});

describe('RunDecisions.defaultOf', () => {
  it('gives the value a decision gives a field of an object, as a text, and none for the others', () => {
    const decisions = new RunDecisions({
      defaultValues: [
        { object: 'OpportunityTeamMember', field: 'UserId', value: '005T' },
        { object: 'Account', field: 'NumberOfEmployees', value: 12 },
      ],
    });

    expect(decisions.defaultOf('OpportunityTeamMember', 'UserId')).toBe('005T');
    expect(decisions.defaultOf('Account', 'NumberOfEmployees')).toBe('12');
    expect(decisions.defaultOf('OpportunitySplit', 'UserId')).toBeUndefined();
    expect(decisions.defaultOf('OpportunityTeamMember', 'TeamMemberRole')).toBeUndefined();
    expect(
      new RunDecisions(undefined).defaultOf('OpportunityTeamMember', 'UserId'),
    ).toBeUndefined();
  });
});

describe('RunDecisions.holdsBack', () => {
  const refused = (value: string, recordType?: string): string =>
    forgeGapId('picklist_value_refused', 'Case', 'Origin', recordType, value);
  const row =
    (values: Record<string, unknown>) =>
    (field: string): unknown =>
      values[field];

  it('holds back a row holding the value a skipped gap names, one selection among others included', () => {
    const decisions = new RunDecisions({
      skippedRows: [{ object: 'Case', gapId: refused('Fax') }],
    });
    const tally = new DecisionTally();

    expect(decisions.holdsBack('Case', row({ Origin: 'Fax' }), undefined, tally)).toBe(true);
    expect(decisions.holdsBack('Case', row({ Origin: 'Web;Fax' }), 'Support', tally)).toBe(true);
    expect(decisions.holdsBack('Case', row({ Origin: 'Faxed' }), undefined, tally)).toBe(false);
    expect(decisions.holdsBack('Case', row({}), undefined, tally)).toBe(false);
    expect(tally.list()).toEqual([
      { kind: 'skip_rows', objectApiName: 'Case', field: 'Origin', from: 'Fax', rows: 2 },
    ]);
  });

  it('holds back only the rows of the record type the gap names', () => {
    const decisions = new RunDecisions({
      skippedRows: [{ object: 'Case', gapId: refused('Fax', 'Support') }],
    });
    const tally = new DecisionTally();

    expect(decisions.holdsBack('Case', row({ Origin: 'Fax' }), 'Support', tally)).toBe(true);
    expect(decisions.holdsBack('Case', row({ Origin: 'Fax' }), 'Billing', tally)).toBe(false);
    expect(decisions.holdsBack('Case', row({ Origin: 'Fax' }), undefined, tally)).toBe(false);
  });

  it('holds back the rows of an object without record types for a gap that names its master', () => {
    // Read for its restricted dependent picklists, such an object's master
    // record type is named Master, and its gaps with it; a row of it goes in
    // with no record type the run can name. Held back by name alone, none was.
    const decisions = new RunDecisions({
      skippedRows: [
        {
          object: 'Invoice__c',
          gapId: forgeGapId('picklist_value_refused', 'Invoice__c', 'Stage__c', 'Master', 'Late'),
        },
      ],
    });
    const tally = new DecisionTally();
    const invoice =
      (values: Record<string, unknown>) =>
      (field: string): unknown =>
        values[field];

    expect(decisions.holdsBack('Invoice__c', invoice({ Stage__c: 'Late' }), undefined, tally)).toBe(
      true,
    );
    expect(decisions.holdsBack('Invoice__c', invoice({ Stage__c: 'Open' }), undefined, tally)).toBe(
      false,
    );
    // A row known to go in with another record type is not the master's.
    expect(decisions.holdsBack('Invoice__c', invoice({ Stage__c: 'Late' }), 'Retail', tally)).toBe(
      false,
    );
    expect(tally.list()).toEqual([
      {
        kind: 'skip_rows',
        objectApiName: 'Invoice__c',
        field: 'Stage__c',
        recordType: 'Master',
        from: 'Late',
        rows: 1,
      },
    ]);
  });

  it('says why it holds back nothing for a decision whose gap does not name its rows', () => {
    const entry = (object: string, gapId: string) => ({ object, gapId });
    expect(whySkippedRowsIgnored(entry('Case', refused('Fax')))).toBeUndefined();
    expect(
      whySkippedRowsIgnored(
        entry('Case', forgeGapId('dependent_value_invalid', 'Case', 'Origin', undefined, 'Fax')),
      ),
    ).toBe(
      'a dependent_value_invalid gap does not offer it: its rows are not exactly those holding its value',
    );
    expect(whySkippedRowsIgnored(entry('Lead', refused('Fax')))).toBe(
      'the gap is of Case, not of Lead',
    );
    expect(
      whySkippedRowsIgnored(
        entry('Case', forgeGapId('currency_inactive', 'Case', undefined, undefined, 'USD')),
      ),
    ).toBe('the gap names no field and value whose rows to hold back');
    expect(whySkippedRowsIgnored(entry('Case', 'not a gap'))).toBe('not the id of a gap');
  });

  it('holds back nothing for a gap of another object, or of a kind whose rows its value does not name', () => {
    const decisions = new RunDecisions({
      skippedRows: [
        { object: 'Lead', gapId: refused('Fax') },
        {
          object: 'Case',
          gapId: forgeGapId('dependent_value_invalid', 'Case', 'Origin', undefined, 'Fax'),
        },
        { object: 'Case', gapId: forgeGapId('validation_rule', 'Case', undefined, undefined, 'R') },
      ],
    });

    expect(decisions.skipsRowsOf('Case')).toBe(false);
    expect(decisions.skipsRowsOf('Lead')).toBe(false);
    expect(
      decisions.holdsBack('Case', row({ Origin: 'Fax' }), undefined, new DecisionTally()),
    ).toBe(false);
  });
});

describe('runDecisionsOf', () => {
  it('hands the executor the rows held back with the other decisions, and nothing when none is held', () => {
    const skippedRows = [{ object: 'Case', gapId: 'currency_inactive|Case|CurrencyIsoCode||USD' }];
    expect(runDecisionsOf({ skippedRows })).toEqual({ skippedRows });
    expect(runDecisionsOf({ skippedRows: [], ignoredGaps: [] })).toBeUndefined();
  });
});

describe('RunDecisions.truncate', () => {
  it('cuts a text the user chose to cut to the length its field holds in the target', () => {
    const decisions = new RunDecisions({ truncateFields: [{ object: 'Case', field: 'Subject' }] });
    const tally = new DecisionTally();
    const long: Record<string, unknown> = { Subject: 'abcdefgh', Description: 'abcdefgh' };
    const short: Record<string, unknown> = { Subject: 'abc' };
    const lengths = new Map([
      ['Subject', 5],
      ['Description', 5],
    ]);

    decisions.truncate('Case', long, lengths, tally);
    decisions.truncate('Case', short, lengths, tally);

    // Only the field chosen; the other stays for the target to refuse, and
    // the simulation to say.
    expect(long).toEqual({ Subject: 'abcde', Description: 'abcdefgh' });
    expect(short).toEqual({ Subject: 'abc' });
    expect(tally.list()).toEqual([
      { kind: 'truncate', objectApiName: 'Case', field: 'Subject', rows: 1 },
    ]);
  });

  it('cuts at a word, never within an address or a token the run wrote', () => {
    // The target's field is shorter than the source's, and the run redacted the text.
    const subject = 'Call redacted-0a1b2c3d@example.invalid or see [ACCOUNT NUMBER] soon';
    const cut = (length: number): unknown => {
      const decisions = new RunDecisions({
        truncateFields: [{ object: 'Case', field: 'Subject' }],
      });
      const row: Record<string, unknown> = { Subject: subject };
      decisions.truncate('Case', row, new Map([['Subject', length]]), new DecisionTally());
      return row.Subject;
    };

    expect(cut(20)).toBe('Call');
    expect(cut(subject.indexOf(' NUMBER]'))).toBe('Call redacted-0a1b2c3d@example.invalid or see');
  });

  it('leaves no half entity and closes the tags it opened, in a run that anonymizes everything alone', () => {
    const cut = (text: string, everything: boolean): unknown => {
      const decisions = new RunDecisions(
        { truncateFields: [{ object: 'Case', field: 'Notes__c' }] },
        everything,
      );
      const row: Record<string, unknown> = { Notes__c: text };
      decisions.truncate('Case', row, new Map([['Notes__c', 20]]), new DecisionTally());
      return row.Notes__c;
    };

    const typed = '&eacute;'.repeat(8);
    expect(cut(typed, true)).toBe('&eacute;&eacute;');
    expect(cut(typed, false)).toBe('&eacute;&eacute;&eac');
    expect(cut('<p>one two three four</p>', true)).toBe('<p>one two three</p>');
    expect(cut('<p>one two three four</p>', false)).toBe('<p>one two three');
  });

  it('cuts nothing when the target gives no length for the field', () => {
    const decisions = new RunDecisions({ truncateFields: [{ object: 'Case', field: 'Subject' }] });
    const row: Record<string, unknown> = { Subject: 'abcdefgh' };

    decisions.truncate('Case', row, new Map(), new DecisionTally());

    expect(row).toEqual({ Subject: 'abcdefgh' });
  });
});

describe('recordTypeDecisionMappings', () => {
  const types = [
    {
      objectApiName: 'Case',
      source: [
        recordType('012S00000000001AAA', 'Support'),
        recordType('012S00000000002AAA', 'Old'),
      ],
      target: [recordType('012T00000000001AAA', 'Service')],
    },
  ];

  it('turns a decision by names into ids, and keeps it by the source id', () => {
    const decided = recordTypeDecisionMappings(
      [{ object: 'Case', from: 'Support', to: 'Service' }],
      types,
    );

    expect(decided.mappings).toEqual([
      { sourceId: '012S00000000001AAA', targetId: '012T00000000001AAA', developerName: 'Service' },
    ]);
    expect(decided.bySource.get('012S00000000001AAA')).toEqual({
      object: 'Case',
      from: 'Support',
      to: 'Service',
    });
    expect(decided.unresolved).toEqual([]);
  });

  it('sends a source record type to the default without a mapping', () => {
    const decided = recordTypeDecisionMappings([{ object: 'Case', from: 'Old', to: null }], types);

    expect(decided.mappings).toEqual([]);
    expect(decided.bySource.get('012S00000000002AAA')?.to).toBeNull();
  });

  it('says why a decision naming a record type either org lacks is not applied', () => {
    const decided = recordTypeDecisionMappings(
      [
        { object: 'Case', from: 'Missing', to: 'Service' },
        { object: 'Case', from: 'Support', to: 'Missing' },
      ],
      types,
    );

    expect(decided.bySource.size).toBe(0);
    expect(decided.unresolved.map((u) => u.reason)).toEqual([
      'the source has no Case record type named Missing',
      'the target has no Case record type named Missing',
    ]);
  });

  describe('a package’s record type beside the org’s own of the same DeveloperName', () => {
    /** Named by their rows, as the run names them: a package's with its namespace. */
    const named = (
      recordTypeId: string,
      namespacePrefix: string | null,
    ): RecordTypeAvailability => ({
      ...recordType(recordTypeId, namespacePrefix ? `${namespacePrefix}__Retail` : 'Retail'),
      namespacePrefix,
    });
    const both = [
      {
        objectApiName: 'Account',
        source: [named('012S00000000011AAA', null), named('012S00000000012AAA', 'ns')],
        target: [
          named('012T00000000011AAA', null),
          named('012T00000000012AAA', 'ns'),
          recordType('012T00000000013AAA', 'Wholesale'),
        ],
      },
    ];

    it('applies a decision naming the package’s record type with its namespace to it alone', () => {
      const decided = recordTypeDecisionMappings(
        [{ object: 'Account', from: 'ns__Retail', to: 'Wholesale' }],
        both,
      );

      expect(decided.unresolved).toEqual([]);
      expect(decided.mappings).toEqual([
        {
          sourceId: '012S00000000012AAA',
          targetId: '012T00000000013AAA',
          developerName: 'Wholesale',
        },
      ]);
    });

    it('writes to the package’s record type a decision naming it as its target', () => {
      const decided = recordTypeDecisionMappings(
        [{ object: 'Account', from: 'ns__Retail', to: 'ns__Retail' }],
        both,
      );

      expect(decided.mappings[0]).toMatchObject({
        sourceId: '012S00000000012AAA',
        targetId: '012T00000000012AAA',
        developerName: 'ns__Retail',
      });
    });

    it('takes a bare name both carry for the org’s own, the package’s being named with its namespace', () => {
      // Refused, the org's own Retail had no name a decision could give it.
      const decided = recordTypeDecisionMappings(
        [
          { object: 'Account', from: 'Retail', to: 'Wholesale' },
          { object: 'Account', from: 'ns__Retail', to: 'Retail' },
        ],
        both,
      );

      expect(decided.unresolved).toEqual([]);
      expect(decided.mappings).toEqual([
        {
          sourceId: '012S00000000011AAA',
          targetId: '012T00000000013AAA',
          developerName: 'Wholesale',
        },
        { sourceId: '012S00000000012AAA', targetId: '012T00000000011AAA', developerName: 'Retail' },
      ]);
    });

    it('keeps a decision written before the namespace was read where its bare name is the package’s alone', () => {
      const decided = recordTypeDecisionMappings(
        [{ object: 'Account', from: 'Retail', to: 'Wholesale' }],
        [{ ...both[0], source: [named('012S00000000012AAA', 'ns')] }],
      );

      expect(decided.unresolved).toEqual([]);
      expect(decided.mappings[0]?.sourceId).toBe('012S00000000012AAA');
    });

    it('never takes the namespaced name for the org’s own record type of that DeveloperName', () => {
      const decided = recordTypeDecisionMappings(
        [{ object: 'Account', from: 'ns__Retail', to: 'Wholesale' }],
        [{ ...both[0], source: [named('012S00000000011AAA', null)] }],
      );

      expect(decided.mappings).toEqual([]);
      expect(decided.unresolved.map((u) => u.reason)).toEqual([
        'the source has no Account record type named ns__Retail',
      ]);
    });
  });
});

describe('withRecordTypeDecisions', () => {
  it('puts a decision over the mapping matched by name, and drops one sent to the default', () => {
    const base = [
      { sourceId: 'S1', targetId: 'T1', developerName: 'Support' },
      { sourceId: 'S2', targetId: 'T2', developerName: 'Old' },
      { sourceId: 'S3', targetId: 'T3', developerName: 'Kept' },
    ];
    const merged = withRecordTypeDecisions(base, {
      mappings: [{ sourceId: 'S1', targetId: 'T9', developerName: 'Service' }],
      bySource: new Map([
        ['S1', { object: 'Case', from: 'Support', to: 'Service' }],
        ['S2', { object: 'Case', from: 'Old', to: null }],
      ]),
      unresolved: [],
    });

    expect(merged).toEqual([
      { sourceId: 'S3', targetId: 'T3', developerName: 'Kept' },
      { sourceId: 'S1', targetId: 'T9', developerName: 'Service' },
    ]);
  });

  it('leaves the mapping as it was, unread included, when no decision resolved', () => {
    const empty = { mappings: [], bySource: new Map(), unresolved: [] };

    expect(withRecordTypeDecisions(undefined, empty)).toBeUndefined();
    expect(withRecordTypeDecisions([], empty)).toEqual([]);
  });
});
