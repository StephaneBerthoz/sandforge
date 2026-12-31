import { describe, expect, it } from 'vitest';
import type { ForgeAnonymizationCategory } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ComplianceEngine } from '../autopilot/ComplianceEngine.js';
import { detectPersonalFields } from '../autopilot/personalFields.js';
import { SmartAnonymizer } from '../autopilot/SmartAnonymizer.js';
import { replayMaskingOf } from '../checkpoint/replay/replayMasking.js';
import { ForgeAnonymizer, type PIIFieldInfo } from '../forge/ForgeAnonymizer.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { anonymizedAs } from '../forge/namesOfTheRun.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from '../frozendataset/FrozenDatasetAnonymizer.js';
import { draftRules } from '../frozendataset/rulesDraft.js';
import { EMPTY_RULES_FILE } from '../frozendataset/rulesFile.js';
import { anonymizeSyncRow, syncAnonymizedFieldsOf } from '../sync/syncAnonymization.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import {
  halvesHeldBy,
  halvesOfEach,
  namePartsOfEach,
  personNamePartsOf,
  withNameParts,
  type PersonNamePart,
} from './personNameParts.js';

const text = (name: string, over: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type: 'string',
  length: 80,
  nillable: true,
  createable: true,
  updateable: true,
  isReference: false,
  queryable: true,
  ...over,
});

const PATIENT: FieldInfo[] = [
  text('Name'),
  text('First_Name__c'),
  text('Last_Name__c'),
  text('Birthdate__c', { type: 'date' }),
];
const HELD = {
  Id: 'a00000000000001AAA',
  Name: 'Astrid Lindqvist',
  First_Name__c: 'Astrid',
  Last_Name__c: 'Lindqvist',
  Birthdate__c: '1984-03-12',
};
const NAMES = PATIENT.map(({ name }) => name);
const detector = new PIIDetector();

describe('personNamePartsOf', () => {
  it('gives the name of the record a first and a last name, and each field that holds one, that one', () => {
    expect([...personNamePartsOf('Patient__c', PATIENT)]).toEqual([
      ['Name', 'wholeName'],
      ['First_Name__c', 'firstName'],
      ['Last_Name__c', 'lastName'],
    ]);
  });

  it('leaves a middle name, and the names of someone else, as on any object', () => {
    const fields = ['Birthdate__c', 'Middle_Name__c', 'Spouse_First_Name__c', 'Doctor_Name__c'];
    expect([
      ...personNamePartsOf(
        'Patient__c',
        fields.map((name) => ({ name })),
      ).keys(),
    ]).toEqual(['Name']);
  });

  it('gives nothing on an object whose records are no people', () => {
    expect(personNamePartsOf('Invoice__c', PATIENT).size).toBe(0);
    expect(personNamePartsOf('Contact', PATIENT).size).toBe(0);
  });
});

describe('the halves of a whole name', () => {
  it('are held by the one field of each, and by none where two may be', () => {
    const of = (...names: string[]) =>
      halvesHeldBy(
        personNamePartsOf(
          'Patient__c',
          names.map((name) => ({ name })),
        ),
      );
    expect(of('First_Name__c', 'Last_Name__c')).toEqual({
      first: 'First_Name__c',
      last: 'Last_Name__c',
    });
    expect(of('First_Name__c', 'Last_Name__c', 'Maiden_Name__c')).toEqual({
      first: 'First_Name__c',
    });
    expect(of('DOB__c')).toEqual({});
  });

  it('are read on each record, an empty one aside', () => {
    const none = { first: undefined, last: undefined };
    const rows = [HELD, { ...HELD, First_Name__c: null }, { Id: HELD.Id, Name: 'P-00042' }];
    expect(rows.map(halvesOfEach('Patient__c', rows))).toEqual([
      { first: 'Astrid', last: 'Lindqvist' },
      { first: undefined, last: 'Lindqvist' },
      none,
    ]);
    expect(rows.map(halvesOfEach('Invoice__c', rows))).toEqual([none, none, none]);
  });

  it('are looked for among the fields once for all the records, when one is asked', () => {
    let read = 0;
    const rows = Array.from(
      { length: 3 },
      () => new Proxy(HELD, { ownKeys: (held) => ((read += 1), Reflect.ownKeys(held)) }),
    );
    const halves = halvesOfEach('Patient__c', rows);
    expect(read).toBe(0);
    for (const row of [...rows, ...rows]) expect(halves(row).last).toBe('Lindqvist');
    expect(read).toBe(rows.length);
  });
});

describe('the rules of a run', () => {
  const rule = (
    objectApiName: string,
    fieldApiName: string,
    type = 'string',
  ): {
    objectApiName: string;
    fieldApiName: string;
    takes: { type: string };
    namePart?: PersonNamePart;
  } => ({
    objectApiName,
    fieldApiName,
    takes: { type },
  });

  it('are read object by object', () => {
    const told = withNameParts([
      rule('Invoice__c', 'Name'),
      rule('Patient__c', 'Name'),
      rule('Patient__c', 'DOB__c', 'date'),
      rule('Invoice__c', 'First_Name__c'),
    ]);
    expect(told.map(({ namePart }) => namePart)).toEqual([
      undefined,
      'wholeName',
      undefined,
      undefined,
    ]);
    const partOf = namePartsOfEach([{ objectApiName: 'Patient__c', name: 'Last_Name__c' }]);
    expect(partOf('Patient__c', 'Name')).toBe('wholeName');
    expect(partOf('Product__c', 'Name')).toBeUndefined();
  });
});

/** Each module over the record, by the fields it finds on the object itself. */
const METHODS = { name: 'fake', email: 'fake', phone: 'fake', address: 'fake' } as Record<
  ForgeAnonymizationCategory,
  'fake'
>;

const clone = (fields: PIIFieldInfo[]): Record<string, unknown> =>
  new ForgeAnonymizer().anonymizeRecords([HELD], fields, METHODS, 'Patient__c', true)[0]!;

const MODULES: Readonly<Record<string, () => Record<string, unknown>>> = {
  'a clone': () =>
    clone(
      anonymizedAs({ fields: {}, methods: {}, everything: true }, 'Patient__c', NAMES, PATIENT, {})
        .fields,
    ),
  'a replay': () =>
    clone([
      ...replayMaskingOf('Patient__c', PATIENT as never, new Map(), 'everything', detector).fields,
    ]),
  'an Autopilot run': () => {
    const engine = new ComplianceEngine();
    const describe = {
      name: 'Patient__c',
      label: 'Patient',
      fields: PATIENT.map((field) => ({ ...field, label: field.name })),
      childRelationships: [],
      recordTypeInfos: [],
    };
    const found = detectPersonalFields(
      detector,
      new Map([['Patient__c', describe]]) as never,
      undefined,
      true,
    );
    const rules = engine.generateRules(engine.buildProfile('every_personal_field', found));
    return new SmartAnonymizer().anonymize([{ ...HELD }], rules, 'Patient__c')[0]!;
  },
  'a masking in place': () => {
    const rules = PATIENT.map(({ name, type }) => ({
      objectApiName: 'Patient__c',
      fieldApiName: name,
      method: type === 'date' ? ('nullify' as const) : ('fake' as const),
      config: {},
      takes: { type: type! },
    }));
    return new AnonymizationEngine(undefined, 'a key', true).anonymize([HELD], rules)[0]!;
  },
  'a Sync': () => {
    const { fields } = syncAnonymizedFieldsOf(
      { objectApiName: 'Patient__c', fieldMappings: [] },
      { creatable: new Set(NAMES), fields: PATIENT },
      new Map(),
      [],
    );
    const row: Record<string, unknown> = { ...HELD };
    anonymizeSyncRow(row, fields, new DeterministicPseudonymizer('salt'), () => 'digest');
    return row;
  },
  'a frozen dataset': () => {
    const { rules } = draftRules(
      [{ objectApiName: 'Patient__c', fields: PATIENT as never, classified: new Map() }],
      detector,
    );
    const { objects } = new FrozenDatasetAnonymizer().anonymize({
      extracted: {
        asOf: '2026-12-01T00:00:00Z',
        unboundedObjects: [],
        fileFields: {},
        recordTypeMap: [],
        objects: [
          {
            objectApiName: 'Patient__c',
            records: [{ referenceId: 'Patient-1', sourceId: HELD.Id, fields: HELD }],
          },
        ],
      },
      rules: {
        ...EMPTY_RULES_FILE,
        rules: Object.fromEntries([...rules].map(([key, { generator }]) => [key, { generator }])),
      },
      pseudonymizer: new DeterministicPseudonymizer('salt'),
      datasetVersion: '1.0.0',
    });
    return objects[0]!.records[0]!.fields;
  },
};

describe('a record that is someone', () => {
  it.each(Object.entries(MODULES))('is one made-up person in %s', (_, written) => {
    const now = written();
    const { First_Name__c: first, Last_Name__c: last, Name: name } = now;
    expect(first).toMatch(/^\p{Lu}[\p{L}'-]+$/u);
    expect(last).toMatch(/^\p{Lu}[\p{L}' -]+$/u);
    expect(name).toBe(`${first} ${last}`);
    expect(`${name}`).not.toMatch(/Astrid|Lindqvist|fake_/);
  });
});
