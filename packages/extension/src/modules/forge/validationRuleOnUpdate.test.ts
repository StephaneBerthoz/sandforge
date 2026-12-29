import { describe, it, expect } from 'vitest';
import { ruleOnUpdate, type RuledField, type RuledRecord } from './validationRuleOnUpdate.js';

/** A field an insert may set, which the target gives no default. */
const field = (type: string): RuledField => ({ type, createable: true, defaultedOnCreate: false });

const FIELDS: ReadonlyMap<string, RuledField> = new Map([
  ['reportstoid', field('reference')],
  ['accountid', field('reference')],
  ['ownerid', { type: 'reference', createable: true, defaultedOnCreate: true }],
  ['title', field('string')],
  ['email', field('email')],
  ['level__c', field('picklist')],
  ['skills__c', field('multipicklist')],
  ['active__c', { type: 'boolean', createable: true, defaultedOnCreate: true }],
  ['score__c', field('double')],
  ['share__c', field('percent')],
  ['starts__c', field('date')],
  ['ends__c', field('date')],
  ['manager_name__c', { type: 'string', createable: false, defaultedOnCreate: false }],
]);

/** A contact inserted without its manager, whom the second pass fills in. */
function contact(sent: Record<string, unknown> = {}, over: Partial<RuledRecord> = {}): RuledRecord {
  return {
    sent: new Map(Object.entries(sent).map(([name, value]) => [name.toLowerCase(), value])),
    filled: new Map([['reportstoid', '003SIM000000000002']]),
    fields: FIELDS,
    ...over,
  };
}

const verdict = (formula: string, record: RuledRecord): string =>
  ruleOnUpdate(formula)?.(record) ?? 'unreadable';

describe('a validation rule on the update that fills in a lookup', () => {
  it('refuses a record the filled lookup makes it hold on', () => {
    const rule = 'AND(NOT(ISBLANK(ReportsToId)), ISBLANK(Title))';
    expect(verdict(rule, contact())).toBe('refuses');
    expect(verdict(rule, contact({ Title: 'Buyer' }))).toBe('passes');
  });

  it('reads the update: not new, the lookup changed and blank before, no other field changed', () => {
    expect(verdict('NOT(ISNEW())', contact())).toBe('refuses');
    expect(verdict('ISNEW()', contact())).toBe('passes');
    expect(verdict('ISCHANGED(ReportsToId)', contact())).toBe('refuses');
    expect(verdict('ISCHANGED(Title)', contact({ Title: 'Buyer' }))).toBe('passes');
    expect(verdict('ISBLANK(PRIORVALUE(ReportsToId)) && !ISNEW()', contact())).toBe('refuses');
    expect(
      verdict(
        'AND(ISCHANGED(ReportsToId), PRIORVALUE(Title) = "Buyer")',
        contact({ Title: 'Buyer' }),
      ),
    ).toBe('refuses');
  });

  it.each([
    ['ISPICKVAL(Level__c, "Gold")', { Level__c: 'Gold' }, { Level__c: 'Silver' }],
    ['TEXT(Level__c) = "Gold"', { Level__c: 'Gold' }, {}],
    ['CASE(Level__c, "Gold", 1, "Silver", 1, 0) = 1', { Level__c: 'Silver' }, { Level__c: 'Tin' }],
    ['INCLUDES(Skills__c, "SQL")', { Skills__c: 'Java;SQL' }, { Skills__c: 'Java' }],
    ['Score__c * 2 > 10', { Score__c: 6 }, { Score__c: 5 }],
    ['Score__c <> 0.3', { Score__c: 0.4 }, { Score__c: 0.1 + 0.2 }],
    ['Share__c >= 0.5', { Share__c: 60 }, { Share__c: 40 }],
    [
      'Ends__c < Starts__c',
      { Starts__c: '2026-02-01', Ends__c: '2026-01-01' },
      { Starts__c: '2026-01-01', Ends__c: '2026-02-01' },
    ],
    ['Active__c', { Active__c: true }, { Active__c: false }],
    ['LEN(Title) > 3', { Title: 'Buyer' }, {}],
    ['BEGINS(Title, "Buy") || CONTAINS(Title, "CEO")', { Title: 'Our CEO' }, { Title: 'Clerk' }],
    ['IF(Active__c, Title = "", FALSE)', { Active__c: true }, { Active__c: true, Title: 'Buyer' }],
  ])('evaluates %s on the record', (condition, holds, not) => {
    const rule = `AND(ISCHANGED(ReportsToId), ${condition})`;
    expect(verdict(rule, contact(holds))).toBe('refuses');
    expect(verdict(rule, contact(not))).toBe('passes');
  });

  it('holds a custom permission against the user the run writes as, once read', () => {
    const rule = 'AND(NOT($Permission.Data_Load), ISCHANGED(ReportsToId))';
    expect(verdict(rule, contact({}, { permissions: new Set(['data_load']) }))).toBe('passes');
    expect(verdict(rule, contact({}, { permissions: new Set() }))).toBe('refuses');
    expect(verdict(rule, contact())).toBe('unknown');
    // A mute may lend it to the user while the run writes.
    const lent = { permissions: new Set<string>(), mayHoldMore: true as const };
    expect(verdict(rule, contact({}, lent))).toBe('unknown');
  });

  it('knows the record type the record goes in with', () => {
    const rule = 'AND(RecordType.DeveloperName = "Partner", ISCHANGED(ReportsToId))';
    expect(verdict(rule, contact({}, { recordType: 'Partner' }))).toBe('refuses');
    expect(verdict(rule, contact({}, { recordType: 'Client' }))).toBe('passes');
    expect(verdict(rule, contact())).toBe('unknown');
  });

  it.each([
    ['a pattern', 'AND(ISCHANGED(ReportsToId), REGEX(Email, ".*"))'],
    ['a field of the record the lookup names', 'ReportsTo.Title = "CEO"'],
    ['a custom setting', 'AND(ISCHANGED(ReportsToId), $Setup.Off__c.All__c)'],
    ['a value the org computes', 'ISBLANK(Manager_Name__c)'],
    ['a field the target gives a default', 'AND(ISCHANGED(ReportsToId), ISBLANK(OwnerId))'],
    ['two ids that may name one record', 'ReportsToId = AccountId'],
    ['a value that differs by its case alone', 'AND(ISCHANGED(ReportsToId), Title = "buyer")'],
    ['a field the object does not have', 'AND(ISCHANGED(ReportsToId), Gone__c = "x")'],
  ])('does not guess at %s', (_what, rule) => {
    const record = contact({
      Email: 'a@b.invalid',
      Title: 'Buyer',
      AccountId: '001SIM000000000001',
    });
    expect(verdict(rule, record)).toBe('unknown');
  });

  it('lets by a rule nothing of the update changes, known or not', () => {
    expect(verdict('NOT(REGEX(Email, ".*@.*"))', contact({ Email: 'x' }))).toBe('passes');
    expect(verdict('ISBLANK(Title)', contact())).toBe('passes');
  });

  it('says one that refuses the insert already is not known of the update', () => {
    expect(verdict('OR(ISBLANK(Title), ISCHANGED(ReportsToId))', contact())).toBe('unknown');
  });

  it('takes no formula it cannot take apart', () => {
    expect(ruleOnUpdate('AND(ISNEW(), ')).toBeUndefined();
  });
});
