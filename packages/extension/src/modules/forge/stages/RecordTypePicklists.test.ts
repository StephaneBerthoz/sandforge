import { describe, it, expect, vi } from 'vitest';
import type {
  RecordTypePicklist,
  RecordTypePicklists,
} from '../../../core/metadata/recordTypePicklists.js';
import type { RecordTypeMapping } from '../../sync/RecordTypeMapper.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  MASTER_RECORD_TYPE_ID,
  PicklistChangeTally,
  RecordTypePicklistReads,
  checkRowPicklists,
  describePicklistChange,
  picklistChangesNote,
  picklistFieldsOf,
  recordTypeReadSample,
  recordTypeValuesOf,
  type PicklistField,
  type RecordTypeValues,
} from './RecordTypePicklists.js';

/** Fake record type ids: the source's, and the target's they map to. */
const SOURCE_RETAIL = '012000000000001AAA';
const TARGET_RETAIL = '012000000000101AAA';
const SOURCE_TRADE = '012000000000002AAA';
const TARGET_TRADE = '012000000000102AAA';

const MAPPINGS: RecordTypeMapping[] = [
  { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
  { sourceId: SOURCE_TRADE, targetId: TARGET_TRADE, developerName: 'Trade' },
];

const optional: PicklistField = { multi: false, restricted: true, required: false };

/** What a record type allows of one field. */
const keeps = (
  values: string[],
  defaultValue: string | null = null,
  byControlling?: Record<string, string[]>,
): RecordTypePicklist => ({
  values,
  defaultValue,
  ...(byControlling
    ? {
        allowedByControllingValue: new Map(
          Object.entries(byControlling).map(([value, allowed]) => [value, new Set(allowed)]),
        ),
      }
    : {}),
});

/** The values a record type named `recordType` was read with. */
const typed = (
  picklists: Record<string, RecordTypePicklist>,
  recordType = 'Retail',
): RecordTypeValues => ({ recordType, picklists: new Map(Object.entries(picklists)) });

/** The active values of each field in the target describe. */
const active = (values: Record<string, string[]>): Map<string, Set<string>> =>
  new Map(Object.entries(values).map(([field, list]) => [field, new Set(list)]));

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  ...overrides,
});

describe('picklistFieldsOf', () => {
  it('says of each picklist field whether it is restricted, multi-select, required and dependent', () => {
    const fields = picklistFieldsOf([
      field('Name', { type: 'string' }),
      field('Status__c', { type: 'picklist', restrictedPicklist: true, nillable: false }),
      field('Colors__c', { type: 'multipicklist' }),
      field('Reason__c', {
        type: 'picklist',
        restrictedPicklist: true,
        controllerName: 'Status__c',
      }),
      // Required, and filled in by the org when left out: not a field a row needs a value in.
      field('Stage__c', { type: 'picklist', nillable: false, defaultedOnCreate: true }),
      // A writer that gives no type, only the values.
      field('Rating', { picklistValues: ['Hot'] }),
    ]);

    expect(Object.fromEntries(fields)).toEqual({
      Status__c: { multi: false, restricted: true, required: true },
      Colors__c: { multi: true, restricted: false, required: false },
      Reason__c: { multi: false, restricted: true, required: false, controllerName: 'Status__c' },
      Stage__c: { multi: false, restricted: false, required: false },
      Rating: { multi: false, restricted: false, required: false },
    });
  });

  it('says of a picklist the describe calls unrestricted, and of a combobox, that the target takes any value', () => {
    const fields = picklistFieldsOf([
      field('Source__c', { type: 'picklist', restrictedPicklist: false, picklistValues: ['Web'] }),
      field('Colors__c', { type: 'multipicklist', restrictedPicklist: false }),
      field('Subject', { type: 'combobox', picklistValues: ['Call'] }),
      field('Tier__c', { type: 'picklist', restrictedPicklist: true }),
    ]);

    expect(Object.fromEntries(fields)).toEqual({
      Source__c: { multi: false, restricted: false, required: false, anyValue: true },
      Colors__c: { multi: true, restricted: false, required: false, anyValue: true },
      Subject: { multi: false, restricted: false, required: false, anyValue: true },
      Tier__c: { multi: false, restricted: true, required: false },
    });
  });

  it('says it of no standard picklist whose values are records of their own, which the describe calls unrestricted', () => {
    // A case's status is a CaseStatus, an opportunity's stage an
    // OpportunityStage: kept as read and refused, the row was lost where the
    // value, left out, took the target's default.
    const status = field('Status', {
      type: 'picklist',
      restrictedPicklist: false,
      defaultedOnCreate: true,
      picklistValues: ['New'],
    });
    const origin = field('Origin', { type: 'picklist', restrictedPicklist: false });

    expect(Object.fromEntries(picklistFieldsOf([status, origin], 'Case'))).toEqual({
      Status: { multi: false, restricted: false, required: false },
      Origin: { multi: false, restricted: false, required: false, anyValue: true },
    });
    expect(picklistFieldsOf([status], 'Ticket__c').get('Status')).toMatchObject({
      anyValue: true,
    });
    expect(
      picklistFieldsOf(
        [field('StageName', { type: 'picklist', restrictedPicklist: false })],
        'Opportunity',
      ).get('StageName'),
    ).not.toHaveProperty('anyValue');
  });

  it('keeps what the target lists of a required picklist, restricted or whose values are records of their own, and of no other', () => {
    const stages = ['Prospecting', 'Closed Won'];
    const stage = { type: 'picklist', restrictedPicklist: false, picklistValues: stages };
    const listedOf = (objectApiName: string, name: string, overrides: Partial<FieldInfo>) =>
      picklistFieldsOf([field(name, { ...stage, ...overrides })], objectApiName).get(name)?.listed;

    expect(listedOf('Opportunity', 'StageName', { nillable: false })).toEqual(new Set(stages));
    // The target gives the record one of its own.
    expect(
      listedOf('Lead', 'Status', { nillable: false, defaultedOnCreate: true }),
    ).toBeUndefined();
    // Taken whatever its value.
    expect(listedOf('Opportunity', 'Kind__c', { nillable: false })).toBeUndefined();
    const restricted = { restrictedPicklist: true };
    expect(listedOf('Opportunity', 'Kind__c', { ...restricted, nillable: false })).toEqual(
      new Set(stages),
    );
    expect(listedOf('Opportunity', 'Kind__c', { ...restricted, nillable: true })).toBeUndefined();
  });

  it('says it of no status whose values carry a category the platform acts on, nor of a campaign member status', () => {
    // An order's status is draft or activated by its category, and a campaign
    // member's is one of its campaign's statuses: a value they do not hold
    // left out takes the target's default, where kept it could be refused.
    const status = field('Status', { type: 'picklist', restrictedPicklist: false });
    for (const object of [
      'Order',
      'WorkOrder',
      'WorkOrderLineItem',
      'ServiceAppointment',
      'CampaignMember',
    ]) {
      expect(picklistFieldsOf([status], object).get('Status'), object).not.toHaveProperty(
        'anyValue',
      );
    }
  });
});

describe('checkRowPicklists', () => {
  it("replaces a value the row's record type does not keep with the record type's default", () => {
    const row: Record<string, unknown> = { Name: 'A', Status__c: 'Old' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New', 'Old'] }),
      new Map([['Status__c', optional]]),
      typed({ Status__c: keeps(['New', 'Open'], 'New') }),
    );

    expect(row).toEqual({ Name: 'A', Status__c: 'New' });
    expect(changes).toEqual([
      {
        field: 'Status__c',
        reason: 'record-type',
        values: ['Old'],
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      },
    ]);
  });

  it('keeps a value the record type keeps', () => {
    const row: Record<string, unknown> = { Status__c: 'Open' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New', 'Open'] }),
      new Map([['Status__c', optional]]),
      typed({ Status__c: keeps(['New', 'Open'], 'New') }),
    );

    expect(row).toEqual({ Status__c: 'Open' });
    expect(changes).toEqual([]);
  });

  it('leaves out a value the record type does not keep when it sets no default and the field is optional', () => {
    const row: Record<string, unknown> = { Name: 'A', Status__c: 'Old' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New', 'Old'] }),
      new Map([['Status__c', optional]]),
      typed({ Status__c: keeps(['New']) }),
    );

    expect(row).toEqual({ Name: 'A' });
    expect(changes).toEqual([
      { field: 'Status__c', reason: 'record-type', values: ['Old'], recordType: 'Retail' },
    ]);
  });

  it('writes the first value the record type allows in a required field it sets no default for', () => {
    const row: Record<string, unknown> = { Entity__c: 'East' };

    const changes = checkRowPicklists(
      row,
      active({ Entity__c: ['East', 'North', 'South'] }),
      new Map([['Entity__c', { ...optional, required: true }]]),
      typed({ Entity__c: keeps(['North', 'South']) }),
    );

    expect(row).toEqual({ Entity__c: 'North' });
    expect(changes).toEqual([
      {
        field: 'Entity__c',
        reason: 'record-type',
        values: ['East'],
        recordType: 'Retail',
        replacedBy: 'North',
        replacement: 'first',
      },
    ]);
  });

  it('leaves out a required value when the record type allows no value of the field', () => {
    const row: Record<string, unknown> = { Entity__c: 'East' };

    const changes = checkRowPicklists(
      row,
      active({ Entity__c: ['East'] }),
      new Map([['Entity__c', { ...optional, required: true }]]),
      typed({ Entity__c: keeps([]) }),
    );

    expect(row).toEqual({});
    expect(changes).toEqual([
      { field: 'Entity__c', reason: 'record-type', values: ['East'], recordType: 'Retail' },
    ]);
  });

  it('says a value the target does not hold at all is not one of the field, and replaces it all the same', () => {
    const row: Record<string, unknown> = { Status__c: 'Gone' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New'] }),
      new Map([['Status__c', optional]]),
      typed({ Status__c: keeps(['New'], 'New') }),
    );

    expect(row).toEqual({ Status__c: 'New' });
    expect(changes).toEqual([
      {
        field: 'Status__c',
        reason: 'not-in-target',
        values: ['Gone'],
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      },
    ]);
  });

  it('checks a dependent value against its controlling value, as that one was written', () => {
    // The controlling value is refused first and replaced by its default; the
    // dependent value is then checked against the value the row goes in with.
    const row: Record<string, unknown> = { Reason__c: 'Late', Status__c: 'Gone' };
    const fields = new Map<string, PicklistField>([
      ['Status__c', optional],
      ['Reason__c', { ...optional, controllerName: 'Status__c' }],
    ]);

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['Open', 'Closed', 'Gone'], Reason__c: ['Late', 'Done'] }),
      fields,
      typed({
        Status__c: keeps(['Open', 'Closed'], 'Closed'),
        Reason__c: keeps(['Late', 'Done'], null, { Open: ['Late'], Closed: ['Done'] }),
      }),
    );

    expect(row).toEqual({ Status__c: 'Closed' });
    expect(changes).toEqual([
      {
        field: 'Status__c',
        reason: 'record-type',
        values: ['Gone'],
        recordType: 'Retail',
        replacedBy: 'Closed',
        replacement: 'default',
      },
      {
        field: 'Reason__c',
        reason: 'controlling-value',
        values: ['Late'],
        recordType: 'Retail',
        controllingField: 'Status__c',
      },
    ]);
  });

  it('keeps a dependent value its controlling value allows', () => {
    const row: Record<string, unknown> = { Status__c: 'Open', Reason__c: 'Late' };

    const changes = checkRowPicklists(
      row,
      null,
      new Map<string, PicklistField>([
        ['Status__c', optional],
        ['Reason__c', { ...optional, controllerName: 'Status__c' }],
      ]),
      typed({
        Status__c: keeps(['Open', 'Closed']),
        Reason__c: keeps(['Late', 'Done'], null, { Open: ['Late'], Closed: ['Done'] }),
      }),
    );

    expect(row).toEqual({ Status__c: 'Open', Reason__c: 'Late' });
    expect(changes).toEqual([]);
  });

  it('checks a value under a checkbox by the checkbox as the row holds it', () => {
    const row: Record<string, unknown> = { Active__c: false, Detail__c: 'Yes' };

    const changes = checkRowPicklists(
      row,
      null,
      new Map([['Detail__c', { ...optional, controllerName: 'Active__c' }]]),
      typed({ Detail__c: keeps(['Yes', 'No'], null, { true: ['Yes'], false: ['No'] }) }),
    );

    expect(row).toEqual({ Active__c: false });
    expect(changes).toEqual([
      {
        field: 'Detail__c',
        reason: 'controlling-value',
        values: ['Yes'],
        recordType: 'Retail',
        controllingField: 'Active__c',
      },
    ]);
  });

  it('checks a dependent value against the record type alone when the controlling value is not one the answer names', () => {
    const row: Record<string, unknown> = { Reason__c: 'Late' };

    const changes = checkRowPicklists(
      row,
      null,
      new Map([['Reason__c', { ...optional, controllerName: 'Status__c' }]]),
      typed({ Reason__c: keeps(['Late', 'Done'], null, { Open: ['Done'] }) }),
    );

    expect(row).toEqual({ Reason__c: 'Late' });
    expect(changes).toEqual([]);
  });

  it('does not write a default the controlling value does not allow, and takes the first it does in a required field', () => {
    const row: Record<string, unknown> = { Status__c: 'Open', Reason__c: 'Done' };

    const changes = checkRowPicklists(
      row,
      null,
      new Map<string, PicklistField>([
        ['Status__c', optional],
        ['Reason__c', { ...optional, required: true, controllerName: 'Status__c' }],
      ]),
      typed({
        Status__c: keeps(['Open']),
        Reason__c: keeps(['Done', 'Late', 'Lost'], 'Done', {
          Open: ['Late', 'Lost'],
        }),
      }),
    );

    expect(row).toEqual({ Status__c: 'Open', Reason__c: 'Late' });
    expect(changes).toEqual([
      {
        field: 'Reason__c',
        reason: 'controlling-value',
        values: ['Done'],
        recordType: 'Retail',
        controllingField: 'Status__c',
        replacedBy: 'Late',
        replacement: 'first',
      },
    ]);
  });

  it('writes what the record type allows of a selection and leaves out the rest', () => {
    const row: Record<string, unknown> = { Colors__c: 'Red;Blue;Green' };

    const changes = checkRowPicklists(
      row,
      active({ Colors__c: ['Red', 'Blue', 'Green'] }),
      new Map([['Colors__c', { ...optional, multi: true }]]),
      typed({ Colors__c: keeps(['Red', 'Green'], 'Red') }),
    );

    expect(row).toEqual({ Colors__c: 'Red;Green' });
    expect(changes).toEqual([
      { field: 'Colors__c', reason: 'record-type', values: ['Blue'], recordType: 'Retail' },
    ]);
  });

  it("replaces a selection with nothing allowed in it by the record type's default", () => {
    const row: Record<string, unknown> = { Colors__c: 'Blue;Pink' };

    const changes = checkRowPicklists(
      row,
      active({ Colors__c: ['Red', 'Blue'] }),
      new Map([['Colors__c', { ...optional, multi: true }]]),
      typed({ Colors__c: keeps(['Red'], 'Red') }),
    );

    expect(row).toEqual({ Colors__c: 'Red' });
    expect(changes).toEqual([
      {
        field: 'Colors__c',
        reason: 'record-type',
        values: ['Blue'],
        recordType: 'Retail',
        replacedBy: 'Red',
        replacement: 'default',
      },
      {
        field: 'Colors__c',
        reason: 'not-in-target',
        values: ['Pink'],
        recordType: 'Retail',
        replacedBy: 'Red',
        replacement: 'default',
      },
    ]);
  });

  it('checks a picklist whose describe does not say it is restricted against the values of the field alone, record type read or not', () => {
    const row: Record<string, unknown> = { Rating: 'Warm' };

    const changes = checkRowPicklists(
      row,
      active({ Rating: ['Hot', 'Warm'] }),
      new Map([['Rating', { ...optional, restricted: false }]]),
      typed({ Rating: keeps(['Hot'], 'Hot') }),
    );

    expect(row).toEqual({ Rating: 'Warm' });
    expect(changes).toEqual([]);
  });

  it('keeps the value of a picklist the target takes any value of, though the target does not hold it', () => {
    // The API does not enforce the values of an unrestricted picklist, and
    // keeps one it does not hold as an inactive value of the field. Checked
    // against the active values, the value was left out of the row.
    const row: Record<string, unknown> = { Rating: 'Lukewarm', Source__c: 'Fair' };

    const changes = checkRowPicklists(
      row,
      active({ Rating: ['Hot', 'Warm'], Source__c: ['Web'] }),
      new Map([
        ['Rating', { ...optional, restricted: false, anyValue: true }],
        ['Source__c', { ...optional, restricted: false, anyValue: true }],
      ]),
      typed({ Rating: keeps(['Hot'], 'Hot') }),
    );

    expect(row).toEqual({ Rating: 'Lukewarm', Source__c: 'Fair' });
    expect(changes).toEqual([]);
  });

  it('keeps every value of a selection the target takes any value of, and checks one it restricts', () => {
    const open: Record<string, unknown> = { Colors__c: 'Red;Pink' };
    const restricted: Record<string, unknown> = { Colors__c: 'Red;Pink' };
    const values = active({ Colors__c: ['Red', 'Blue'] });

    expect(
      checkRowPicklists(
        open,
        values,
        new Map([['Colors__c', { ...optional, restricted: false, multi: true, anyValue: true }]]),
        undefined,
      ),
    ).toEqual([]);
    expect(open).toEqual({ Colors__c: 'Red;Pink' });
    expect(
      checkRowPicklists(
        restricted,
        values,
        new Map([['Colors__c', { ...optional, multi: true }]]),
        undefined,
      ),
    ).toEqual([{ field: 'Colors__c', reason: 'not-in-target', values: ['Pink'] }]);
    expect(restricted).toEqual({ Colors__c: 'Red' });
  });

  it("checks a field the record type's answer leaves out against the values of the field", () => {
    const row: Record<string, unknown> = { Status__c: 'Gone', Kind__c: 'Old' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New'], Kind__c: ['New', 'Old'] }),
      new Map([
        ['Status__c', optional],
        ['Kind__c', optional],
      ]),
      typed({ Kind__c: keeps(['New'], 'New') }),
    );

    expect(row).toEqual({ Kind__c: 'New' });
    expect(changes).toEqual([
      { field: 'Status__c', reason: 'not-in-target', values: ['Gone'] },
      {
        field: 'Kind__c',
        reason: 'record-type',
        values: ['Old'],
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      },
    ]);
  });

  it('leaves out, without a record type, a value the field does not hold, as it always did', () => {
    const row: Record<string, unknown> = { Status__c: 'Gone', Kind__c: 'New' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New'], Kind__c: ['New'] }),
      new Map([
        ['Status__c', optional],
        ['Kind__c', optional],
      ]),
      undefined,
    );

    expect(row).toEqual({ Kind__c: 'New' });
    expect(changes).toEqual([{ field: 'Status__c', reason: 'not-in-target', values: ['Gone'] }]);
  });

  it('writes the first value of the list in a required field whose value the target does not list, no record type read', () => {
    // Left out of a field the target requires, the value cost the record:
    // REQUIRED_FIELD_MISSING, and what hangs from it with it.
    const row: Record<string, unknown> = {
      StageName: 'Qualified out',
      Region__c: 'Gone',
      Status__c: 'Gone',
      Colors__c: 'Pink;Grey',
      Sizes__c: 'S;XXL',
    };
    const required = { ...optional, required: true };

    const changes = checkRowPicklists(
      row,
      active({
        StageName: ['Prospecting', 'Closed Won'],
        Region__c: ['North', 'South'],
        Status__c: ['New'],
        Colors__c: ['Red', 'Blue'],
        Sizes__c: ['S', 'M'],
      }),
      new Map([
        ['StageName', { ...required, restricted: false }],
        ['Region__c', required],
        // The target lets this one be empty, or fills it in itself.
        ['Status__c', optional],
        ['Colors__c', { ...required, multi: true }],
        ['Sizes__c', { ...required, multi: true }],
      ]),
      undefined,
    );

    expect(row).toEqual({
      StageName: 'Prospecting',
      Region__c: 'North',
      Colors__c: 'Red',
      Sizes__c: 'S',
    });
    const first = (name: string, values: string[], replacedBy: string) => ({
      field: name,
      reason: 'not-in-target',
      values,
      replacedBy,
      replacement: 'first',
    });
    expect(changes).toEqual([
      first('StageName', ['Qualified out'], 'Prospecting'),
      first('Region__c', ['Gone'], 'North'),
      { field: 'Status__c', reason: 'not-in-target', values: ['Gone'] },
      first('Colors__c', ['Pink', 'Grey'], 'Red'),
      { field: 'Sizes__c', reason: 'not-in-target', values: ['XXL'] },
    ]);
  });

  it('writes in a required field the value the user gives the rows that leave it empty, when it is taken there', () => {
    const check = (
      chosen: string | undefined,
      field: Partial<PicklistField> = {},
      picklist?: RecordTypePicklist,
    ) => {
      const row: Record<string, unknown> = { Region__c: 'Gone' };
      const [change] = checkRowPicklists(
        row,
        active({ Region__c: ['North', 'South', 'West'] }),
        new Map([['Region__c', { ...optional, required: true, ...field }]]),
        picklist && typed({ Region__c: picklist }),
        new Set(),
        (name) => (name === 'Region__c' ? chosen : undefined),
      );
      return [row['Region__c'], change?.replacement];
    };

    expect(check('South')).toEqual(['South', 'decision']);
    expect(check('South', {}, keeps(['North', 'South']))).toEqual(['South', 'decision']);
    expect(check('South;West', { multi: true })).toEqual(['South;West', 'decision']);
    // Off the list, or not kept by the record type: the first that is.
    expect(check('Gone too')).toEqual(['North', 'first']);
    expect(check('West', {}, keeps(['South', 'North']))).toEqual(['South', 'first']);
    expect(check('')).toEqual(['North', 'first']);
    // What the record type sets comes first, and a field that may be empty is left so.
    expect(check('South', {}, keeps(['North', 'South'], 'North'))).toEqual(['North', 'default']);
    expect(check('South', { required: false })).toEqual([undefined, undefined]);
  });

  it('writes the first value the record type keeps of a required list of its own, and leaves one the target lists', () => {
    const stages = ['Prospecting', 'Qualification', 'Closed Won'];
    const check = (stage: string, picklist: RecordTypePicklist | undefined) => {
      const row: Record<string, unknown> = { StageName: stage };
      const changes = checkRowPicklists(
        row,
        active({ StageName: stages }),
        new Map([['StageName', { multi: false, restricted: false, required: true }]]),
        typed(picklist ? { StageName: picklist } : {}),
      );
      return { stage: row['StageName'], changes };
    };
    const changed = (replacedBy: string, replacement: string, recordType?: string) => ({
      stage: replacedBy,
      changes: [
        {
          field: 'StageName',
          reason: 'not-in-target',
          values: ['Old'],
          ...(recordType ? { recordType } : {}),
          replacedBy,
          replacement,
        },
      ],
    });

    expect(check('Old', keeps(['Qualification', 'Closed Won']))).toEqual(
      changed('Qualification', 'first', 'Retail'),
    );
    expect(check('Old', keeps(['Qualification', 'Closed Won'], 'Closed Won'))).toEqual(
      changed('Closed Won', 'default', 'Retail'),
    );
    // Its answer says nothing of the field, or keeps no value of it.
    expect(check('Old', undefined)).toEqual(changed('Prospecting', 'first'));
    expect(check('Old', keeps([]))).toEqual(changed('Prospecting', 'first'));
    // The target takes any stage it lists, whatever the record type keeps.
    expect(check('Closed Won', keeps(['Qualification']))).toEqual({
      stage: 'Closed Won',
      changes: [],
    });
    expect(check('closed won', keeps(['Qualification']))).toEqual({
      stage: 'Closed Won',
      changes: [],
    });
  });

  it('checks a selection one value at a time against the values of the field', () => {
    // The whole value was looked up as one: a selection of two values the
    // target holds, `Red;Blue`, is no value of the field, and was dropped.
    const kept: Record<string, unknown> = { Colors__c: 'Red;Blue' };
    const trimmed: Record<string, unknown> = { Colors__c: 'Red;Pink' };
    const fields = new Map([['Colors__c', { ...optional, multi: true }]]);
    const values = active({ Colors__c: ['Red', 'Blue'] });

    expect(checkRowPicklists(kept, values, fields, undefined)).toEqual([]);
    expect(kept).toEqual({ Colors__c: 'Red;Blue' });
    expect(checkRowPicklists(trimmed, values, fields, undefined)).toEqual([
      { field: 'Colors__c', reason: 'not-in-target', values: ['Pink'] },
    ]);
    expect(trimmed).toEqual({ Colors__c: 'Red' });
  });

  it('writes a value the target lists in another case as its list spells it, and counts none', () => {
    // Taken for one the list lacks, `east` was replaced by the first of the
    // list in a required field, and left out of another.
    const row: Record<string, unknown> = {
      Zone__c: 'east',
      Tier__c: 'GOLD',
      Colors__c: 'red;Pink;BLUE',
    };
    const fields = new Map<string, PicklistField>([
      ['Zone__c', { ...optional, required: true }],
      ['Tier__c', optional],
      ['Colors__c', { ...optional, multi: true }],
    ]);
    const values = active({
      Zone__c: ['North', 'East'],
      Tier__c: ['Gold'],
      Colors__c: ['Red', 'Blue'],
    });

    expect(checkRowPicklists(row, values, fields, undefined)).toEqual([
      { field: 'Colors__c', reason: 'not-in-target', values: ['Pink'] },
    ]);
    expect(row).toEqual({ Zone__c: 'East', Tier__c: 'Gold', Colors__c: 'Red;Blue' });
  });

  it('writes a value its record type keeps in another case as the target spells it, and checks what hangs from it', () => {
    const row: Record<string, unknown> = { Region__c: 'europe', City__c: 'PARIS', Tier__c: 'tin' };
    const fields = new Map<string, PicklistField>([
      ['Region__c', optional],
      ['City__c', { ...optional, controllerName: 'Region__c' }],
      ['Tier__c', optional],
    ]);

    const changes = checkRowPicklists(
      row,
      active({ Region__c: ['Asia', 'Europe'], City__c: ['Paris', 'Tokyo'], Tier__c: ['Tin'] }),
      fields,
      typed({
        Region__c: keeps(['Asia', 'Europe']),
        City__c: keeps(['Paris', 'Tokyo'], null, { Europe: ['Paris'], Asia: ['Tokyo'] }),
        Tier__c: keeps(['Gold']),
      }),
    );

    expect(row).toEqual({ Region__c: 'Europe', City__c: 'Paris' });
    expect(changes).toEqual([
      { field: 'Tier__c', reason: 'record-type', values: ['Tin'], recordType: 'Retail' },
    ]);
  });

  it('leaves a field written under a rename to the field map', () => {
    const row: Record<string, unknown> = { Status__c: 'Gone' };

    const changes = checkRowPicklists(
      row,
      active({ Status__c: ['New'] }),
      new Map([['Status__c', optional]]),
      typed({ Status__c: keeps(['New'], 'New') }),
      new Set(['Status__c']),
    );

    expect(row).toEqual({ Status__c: 'Gone' });
    expect(changes).toEqual([]);
  });

  it('sends nothing for an empty value, and says nothing of it', () => {
    const row: Record<string, unknown> = { Status__c: '' };

    expect(
      checkRowPicklists(
        row,
        active({ Status__c: ['New'] }),
        new Map([['Status__c', optional]]),
        undefined,
      ),
    ).toEqual([]);
    expect(row).toEqual({});
  });
});

describe('RecordTypePicklistReads', () => {
  const fields = new Map<string, PicklistField>([
    ['Status__c', optional],
    ['Rating', { ...optional, restricted: false }],
  ]);
  const everyField = (): boolean => true;
  const answer: RecordTypePicklists = new Map([['Status__c', keeps(['New'], 'New')]]);

  it('reads each record type of an object once a run, whatever the rows and the writes', async () => {
    const read = vi.fn(async () => answer);
    const reads = new RecordTypePicklistReads(read);
    const rows = [
      { RecordTypeId: SOURCE_RETAIL, Status__c: 'Old' },
      { RecordTypeId: SOURCE_RETAIL, Status__c: 'New' },
      { RecordTypeId: SOURCE_TRADE, Status__c: 'Old' },
    ];
    const input = {
      objectApiName: 'Order__c',
      rows,
      fields,
      written: everyField,
      recordTypeMappings: MAPPINGS,
    };

    const first = await reads.forRows(input);
    const second = await reads.forRows(input);

    expect(read.mock.calls).toEqual([
      ['Order__c', TARGET_RETAIL],
      ['Order__c', TARGET_TRADE],
    ]);
    expect(first.byRecordType.get(SOURCE_RETAIL)).toEqual({
      recordType: 'Retail',
      picklists: answer,
    });
    expect(first.byRecordType.get(SOURCE_TRADE)).toEqual({
      recordType: 'Trade',
      picklists: answer,
    });
    expect(second.byRecordType.size).toBe(2);
  });

  it('reads no record type the mapping does not translate, nor one whose rows hold no restricted value', async () => {
    const read = vi.fn(async () => answer);
    const reads = new RecordTypePicklistReads(read);

    const { byRecordType } = await reads.forRows({
      objectApiName: 'Order__c',
      rows: [
        // Not translated: its record type is not known in the target.
        { RecordTypeId: '012000000000009AAA', Status__c: 'Old' },
        // Only a picklist that is not restricted.
        { RecordTypeId: SOURCE_RETAIL, Rating: 'Hot' },
        { RecordTypeId: SOURCE_TRADE, Status__c: null },
      ],
      fields,
      written: everyField,
      recordTypeMappings: MAPPINGS,
    });

    expect(read).not.toHaveBeenCalled();
    expect(byRecordType.size).toBe(0);
  });

  it('reads the record type of a row whose value a required list of its own does not hold, and of no other', async () => {
    const read = vi.fn(async (): Promise<RecordTypePicklists> => new Map());
    const stage: PicklistField = {
      multi: false,
      restricted: false,
      required: true,
      listed: new Set(['Prospecting', 'Closed Won']),
    };
    const input = {
      objectApiName: 'Opportunity',
      rows: [
        { RecordTypeId: SOURCE_RETAIL, StageName: 'Old' },
        { RecordTypeId: SOURCE_TRADE, StageName: 'closed won' },
        { RecordTypeId: SOURCE_TRADE, StageName: null },
      ],
      fields: new Map([['StageName', stage]]),
      written: everyField,
      recordTypeMappings: MAPPINGS,
    };

    expect(new RecordTypePicklistReads(read).toRead(input)).toBe(1);
    // Counted and not read, any of its record types may be.
    expect(new RecordTypePicklistReads(read).toRead(input, [TARGET_RETAIL, TARGET_TRADE])).toBe(2);
    await new RecordTypePicklistReads(read).forRows(input);

    expect(read.mock.calls).toEqual([['Opportunity', TARGET_RETAIL]]);
    // Without record types, its list is the field's.
    await new RecordTypePicklistReads(read).forRows({ ...input, withoutRecordTypes: true });
    expect(read).toHaveBeenCalledTimes(1);
  });

  describe('of rows that name no record type the target knows', () => {
    const type = (recordTypeId: string, developerName: string, given = false) => ({
      recordTypeId,
      developerName,
      name: developerName,
      available: true,
      active: true,
      master: false,
      defaultRecordTypeMapping: given,
    });
    const TYPES = [type(TARGET_RETAIL, 'Retail'), type(TARGET_TRADE, 'Trade', true)];
    const required = { ...optional, required: true, listed: new Set(['Low', 'High', 'Top']) };
    const input = {
      objectApiName: 'Order__c',
      rows: [
        { Level__c: 'Gone' },
        { RecordTypeId: '012000000000009AAA', Level__c: 'Gone' },
        { RecordTypeId: SOURCE_RETAIL, Level__c: 'low' },
      ],
      fields: new Map<string, PicklistField>([
        ['Level__c', required],
        ['Status__c', optional],
      ]),
      written: everyField,
      recordTypeMappings: MAPPINGS,
    };
    const takes: RecordTypePicklists = new Map([
      ['Level__c', keeps(['High', 'Top'], 'Top')],
      ['Status__c', keeps(['New'], 'New')],
    ]);

    it('asks what the type the target gives them takes, for a value off a list it requires, and names no type', async () => {
      const read = vi.fn(async () => takes);
      const typesOf = vi.fn(async () => TYPES);
      const reads = new RecordTypePicklistReads(read, typesOf);
      // Two of the object's types, the one given among them.
      expect(reads.toRead(input)).toBe(2);
      const { byRecordType } = await reads.forRows(input);

      expect(read.mock.calls).toEqual([
        ['Order__c', TARGET_RETAIL],
        ['Order__c', TARGET_TRADE],
      ]);
      for (const { RecordTypeId } of input.rows.slice(0, 2)) {
        // A value of a list the target lets be empty is checked as before.
        const row: Record<string, unknown> = { Level__c: 'Gone', Status__c: 'Old' };
        const changes = checkRowPicklists(
          row,
          active({ Level__c: ['Low', 'High', 'Top'], Status__c: ['New', 'Old'] }),
          input.fields,
          recordTypeValuesOf(byRecordType, RecordTypeId),
        );
        expect(row).toEqual({ Level__c: 'High', Status__c: 'Old' });
        expect(changes).toEqual([
          {
            field: 'Level__c',
            reason: 'not-in-target',
            values: ['Gone'],
            replacedBy: 'High',
            replacement: 'first',
            firstOf: 'record-type',
          },
        ]);
      }
    });

    it('asks nothing for a value on the list, for none, or of a target that does not say which it gives', async () => {
      const read = vi.fn(async () => takes);
      const listed = { ...input, rows: [{ Level__c: 'high' }, { Level__c: null }, {}] };
      const wired = new RecordTypePicklistReads(read, async () => TYPES);
      expect(wired.toRead(listed)).toBe(0);
      expect((await wired.forRows(listed)).byRecordType.size).toBe(0);

      const rows = [{ Level__c: 'Gone' }];
      for (const typesOf of [
        undefined,
        async () => [],
        async () => Promise.reject(new Error('ECONNRESET')),
      ]) {
        const { byRecordType, notes } = await new RecordTypePicklistReads(read, typesOf).forRows({
          ...input,
          rows,
        });
        expect(byRecordType.size).toBe(0);
        expect(notes).toEqual([]);
      }
      expect(read).not.toHaveBeenCalled();
      // Counted and not read, one of its types may be asked for them.
      expect(
        wired.toRead({ ...input, recordTypeMappings: [] }, [TARGET_RETAIL, TARGET_TRADE]),
      ).toBe(1);
    });
  });

  it('reads nothing when the rows are not written with their record type, or with the restricted field', async () => {
    const read = vi.fn(async () => answer);
    const rows = [{ RecordTypeId: SOURCE_RETAIL, Status__c: 'Old' }];
    const base = { objectApiName: 'Order__c', rows, fields, recordTypeMappings: MAPPINGS };

    await new RecordTypePicklistReads(read).forRows({
      ...base,
      written: (name) => name !== 'RecordTypeId',
    });
    await new RecordTypePicklistReads(read).forRows({
      ...base,
      written: (name) => name !== 'Status__c',
    });
    await new RecordTypePicklistReads(read).forRows({
      ...base,
      written: everyField,
      recordTypeMappings: undefined,
    });
    const unwired = await new RecordTypePicklistReads().forRows({ ...base, written: everyField });

    expect(read).not.toHaveBeenCalled();
    expect(unwired.byRecordType.size).toBe(0);
  });

  it('says once that a record type could not be read, and gives its rows nothing to be checked against', async () => {
    const read = vi.fn(async () => {
      throw new Error('INVALID_TYPE: this entity is not supported');
    });
    const reads = new RecordTypePicklistReads(read);
    const input = {
      objectApiName: 'Order__c',
      rows: [{ RecordTypeId: SOURCE_RETAIL, Status__c: 'Old' }],
      fields,
      written: everyField,
      recordTypeMappings: MAPPINGS,
    };

    const first = await reads.forRows(input);
    const second = await reads.forRows(input);

    expect(read).toHaveBeenCalledTimes(1);
    expect(first.byRecordType.size).toBe(0);
    expect(first.notes).toEqual([
      { recordType: 'Retail', error: 'INVALID_TYPE: this entity is not supported' },
    ]);
    expect(second.notes).toEqual([]);
  });

  it('says a read that throws before it is sent as one that failed, and leaves the run going', async () => {
    const reads = new RecordTypePicklistReads(() => {
      throw new Error('No connection for tgt');
    });

    const { byRecordType, notes } = await reads.forRows({
      objectApiName: 'Order__c',
      rows: [{ RecordTypeId: SOURCE_RETAIL, Status__c: 'Old' }],
      fields,
      written: everyField,
      recordTypeMappings: MAPPINGS,
    });

    expect(byRecordType.size).toBe(0);
    expect(notes).toEqual([{ recordType: 'Retail', error: 'No connection for tgt' }]);
  });

  it('says once which fields a record type’s answer leaves out that its rows hold a value in', async () => {
    const reads = new RecordTypePicklistReads(async () => new Map());
    const input = {
      objectApiName: 'Order__c',
      rows: [{ RecordTypeId: SOURCE_RETAIL, Status__c: 'Old' }],
      fields,
      written: everyField,
      recordTypeMappings: MAPPINGS,
    };

    const first = await reads.forRows(input);
    const second = await reads.forRows(input);

    expect(first.notes).toEqual([{ recordType: 'Retail', leftOut: ['Status__c'] }]);
    expect(first.byRecordType.get(SOURCE_RETAIL)?.recordType).toBe('Retail');
    expect(second.notes).toEqual([]);
  });

  describe('on an object without record types', () => {
    const dependentFields = new Map<string, PicklistField>([
      ['Category__c', optional],
      ['Subcategory__c', { ...optional, controllerName: 'Category__c' }],
    ]);
    const master: RecordTypePicklists = new Map([
      [
        'Subcategory__c',
        keeps(['Laptop', 'Bug'], null, { Hardware: ['Laptop'], Software: ['Bug'] }),
      ],
    ]);

    it('reads the master record type once, and checks a dependent value against its controlling value', async () => {
      // Live, on an object without record types: Software with Laptop went in
      // as active values of each field and was refused,
      // INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST.
      const read = vi.fn(async () => master);
      const reads = new RecordTypePicklistReads(read);
      const input = {
        objectApiName: 'Item__c',
        rows: [{ Category__c: 'Software', Subcategory__c: 'Laptop' }],
        fields: dependentFields,
        written: everyField,
        recordTypeMappings: MAPPINGS,
        withoutRecordTypes: true,
      };

      const { byRecordType } = await reads.forRows(input);
      await reads.forRows(input);
      const row: Record<string, unknown> = { Category__c: 'Software', Subcategory__c: 'Laptop' };
      const changes = checkRowPicklists(
        row,
        active({ Category__c: ['Hardware', 'Software'], Subcategory__c: ['Laptop', 'Bug'] }),
        dependentFields,
        recordTypeValuesOf(byRecordType, row['RecordTypeId']),
      );

      expect(read.mock.calls).toEqual([['Item__c', MASTER_RECORD_TYPE_ID]]);
      expect(recordTypeValuesOf(byRecordType, undefined)?.recordType).toBe('Master');
      expect(row).toEqual({ Category__c: 'Software' });
      expect(changes).toEqual([expect.objectContaining({ field: 'Subcategory__c' })]);
    });

    it('reads nothing when no row holds a value in a restricted dependent picklist', async () => {
      const read = vi.fn(async () => master);

      const { byRecordType } = await new RecordTypePicklistReads(read).forRows({
        objectApiName: 'Item__c',
        // A value only in the controlling field, which depends on none.
        rows: [{ Category__c: 'Software', Subcategory__c: '' }],
        fields: dependentFields,
        written: everyField,
        recordTypeMappings: undefined,
        withoutRecordTypes: true,
      });

      expect(read).not.toHaveBeenCalled();
      expect(recordTypeValuesOf(byRecordType, undefined)).toBeUndefined();
    });
  });
});

describe('recordTypeReadSample', () => {
  it('says a record type that could not be read, with why', () => {
    expect(recordTypeReadSample({ recordType: 'Retail', error: 'INVALID_TYPE: no' })).toEqual({
      recordSummary:
        "(picklist values of record type Retail could not be read — checked against each field's values)",
      messages: ['INVALID_TYPE: no'],
    });
  });

  it('says the fields an answer left out', () => {
    expect(
      recordTypeReadSample({ recordType: 'Retail', leftOut: ['Kind__c', 'Status__c'] }),
    ).toEqual({
      recordSummary:
        "(picklist values of record type Retail not given for Kind__c, Status__c — checked against each field's values)",
      messages: ["The target's answer for record type Retail leaves out Kind__c, Status__c."],
    });
  });
});

describe('PicklistChangeTally', () => {
  it('counts the rows of a value that reaches a person, and never says it', () => {
    const tally = new PicklistChangeTally();
    for (const value of ['help@example.com', '+33 1 42 68 53 00']) {
      tally.add('Case', [{ field: 'Contact_By__c', reason: 'not-in-target', values: [value] }]);
    }

    const [entry] = tally.list();
    expect(entry).toMatchObject({ field: 'Contact_By__c', rows: 2, values: [] });
    expect(entry && describePicklistChange(entry)).toBe(
      'Contact_By__c on 2 rows: an address or a phone number, not shown here, ' +
        'not a value of the field in the target, left out',
    );
    tally.add('Case', [{ field: 'Contact_By__c', reason: 'not-in-target', values: ['Mail'] }]);
    expect(tally.list()).toMatchObject([{ rows: 3, values: ['Mail'] }]);
  });

  it('tells the rows whose record the target holds with a value of its own', () => {
    const tally = new PicklistChangeTally();
    const refused = { field: 'StageName', reason: 'not-in-target' as const, values: ['Retired'] };
    tally.add('Opportunity', [{ ...refused, keptInTarget: true }]);
    tally.add('Opportunity', [refused]);
    tally.add('Opportunity', [{ ...refused, keptInTarget: true }]);

    expect(tally.list().map(describePicklistChange)).toEqual([
      'StageName on 2 rows: "Retired" not a value of the field in the target, the field left as ' +
        'the target holds it',
      'StageName on 1 row: "Retired" not a value of the field in the target, left out',
    ]);
  });

  it('counts the rows of each object, field, reason and outcome, with every value refused', () => {
    const tally = new PicklistChangeTally();
    const replaced = {
      field: 'Status__c',
      reason: 'record-type' as const,
      recordType: 'Retail',
      replacedBy: 'New',
      replacement: 'default' as const,
    };
    tally.add('Order__c', [{ ...replaced, values: ['Old'] }]);
    tally.add('Order__c', [
      { ...replaced, values: ['Older'] },
      { field: 'Kind__c', reason: 'not-in-target', values: ['Gone'] },
    ]);
    tally.add('Order__c', [{ ...replaced, values: ['Old'] }]);
    tally.add('Invoice__c', [{ ...replaced, values: ['Old'] }]);

    expect(tally.size).toBe(3);
    expect(tally.list()).toEqual([
      {
        objectApiName: 'Order__c',
        field: 'Status__c',
        reason: 'record-type',
        values: ['Old', 'Older'],
        rows: 3,
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      },
      {
        objectApiName: 'Order__c',
        field: 'Kind__c',
        reason: 'not-in-target',
        values: ['Gone'],
        rows: 1,
      },
      {
        objectApiName: 'Invoice__c',
        field: 'Status__c',
        reason: 'record-type',
        values: ['Old'],
        rows: 1,
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      },
    ]);
  });
});

describe('describePicklistChange', () => {
  const base = { objectApiName: 'Order__c', field: 'Status__c', values: ['Old'], rows: 2 };

  it('says what was refused, why, and what the rows got instead', () => {
    expect(
      describePicklistChange({
        ...base,
        reason: 'record-type',
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default',
      }),
    ).toBe(
      'Status__c on 2 rows: "Old" not allowed for record type Retail, replaced by "New", the default of record type Retail',
    );
    expect(
      describePicklistChange({
        ...base,
        rows: 1,
        reason: 'record-type',
        recordType: 'Retail',
        replacedBy: 'North',
        replacement: 'first',
      }),
    ).toBe(
      'Status__c on 1 row: "Old" not allowed for record type Retail, replaced by "North", the first value record type Retail allows: the field is required and has no default there',
    );
    expect(
      describePicklistChange({
        ...base,
        values: ['Gone', 'Lost'],
        reason: 'not-in-target',
      }),
    ).toBe('Status__c on 2 rows: "Gone", "Lost" not a value of the field in the target, left out');
    expect(
      describePicklistChange({
        ...base,
        reason: 'not-in-target',
        replacedBy: 'North',
        replacement: 'first',
      }),
    ).toBe(
      'Status__c on 2 rows: "Old" not a value of the field in the target, replaced by "North", the first value of its list: the field is required and has no default there',
    );
    // The type the target gives a record that names none is not named: what it takes is said its.
    expect(
      describePicklistChange({
        ...base,
        reason: 'not-in-target',
        replacedBy: 'North',
        replacement: 'first',
        firstOf: 'record-type',
      }),
    ).toBe(
      'Status__c on 2 rows: "Old" not a value of the field in the target, replaced by "North", the first value its record type takes: the field is required and has no default there',
    );
    // Refused for its type, whose values the target did not say.
    expect(
      describePicklistChange({
        ...base,
        reason: 'record-type',
        recordType: 'Retail',
        replacedBy: 'North',
        replacement: 'first',
        firstOf: 'list',
      }),
    ).toBe(
      'Status__c on 2 rows: "Old" not allowed for record type Retail, replaced by "North", the first value of its list: the field is required and has no default there',
    );
    expect(
      describePicklistChange({
        ...base,
        reason: 'not-in-target',
        replacedBy: 'South',
        replacement: 'decision',
      }),
    ).toBe(
      'Status__c on 2 rows: "Old" not a value of the field in the target, replaced by "South", the default you chose for the field',
    );
    expect(
      describePicklistChange({
        ...base,
        field: 'Reason__c',
        reason: 'controlling-value',
        recordType: 'Retail',
        controllingField: 'Status__c',
      }),
    ).toBe('Reason__c on 2 rows: "Old" not allowed with the value of Status__c, left out');
    // Emptied by the run itself: the value read is not said, nor called one the target refuses.
    expect(
      describePicklistChange({
        ...base,
        values: [],
        reason: 'anonymized',
        replacedBy: 'North',
        replacement: 'first',
        recordType: 'Retail',
      }),
    ).toBe(
      'Status__c on 2 rows: emptied by the anonymization, replaced by "North", the first value record type Retail allows: the field is required and has no default there',
    );
  });
});

describe('picklistChangesNote', () => {
  it('says the changes of a write on its line, and nothing when there were none', () => {
    expect(picklistChangesNote([])).toBe('');
    expect(
      picklistChangesNote([
        {
          ...{ objectApiName: 'Order__c', field: 'Kind__c', values: ['Gone'], rows: 1 },
          reason: 'not-in-target',
        },
        {
          objectApiName: 'Order__c',
          field: 'Status__c',
          values: ['Old'],
          rows: 2,
          reason: 'record-type',
          recordType: 'Retail',
        },
      ]),
    ).toBe(
      ', picklist values not written as read: Kind__c on 1 row: "Gone" not a value of the field in the target, left out; ' +
        'Status__c on 2 rows: "Old" not allowed for record type Retail, left out',
    );
  });
});
