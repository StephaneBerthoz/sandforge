import { describe, expect, it, vi } from 'vitest';

import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import {
  CLASSIFICATION_OBJECTS_PER_READ,
  classificationOfTheMetLines,
  forgeClassificationLines,
  readForgeClassification,
  type ForgeClassificationDeps,
} from './forgeClassification.js';

const gdpr = { complianceGroups: ['GDPR'], classification: 'PII' as const };

/** A field of a describe, as discovery keeps it. */
function field(name: string, type: string, createable = true) {
  return {
    name,
    type,
    referenceTo: [],
    relationshipName: null,
    isMasterDetail: false,
    createable,
  };
}

/** An org whose Contact holds a classified custom field, a classified lookup and a classified formula. */
function deps(refused?: Record<string, string>): ForgeClassificationDeps & {
  readFieldClassification: ReturnType<typeof vi.fn>;
} {
  const readFieldClassification = vi.fn(
    async (_orgId: string, objects: readonly string[]): Promise<OrgClassificationRead> => ({
      requests: objects.length,
      objects: new Map(
        objects.map((o) => [
          o,
          refused?.[o] !== undefined
            ? { fields: new Map(), refused: refused[o] }
            : {
                fields: new Map(
                  o === 'Contact'
                    ? [
                        ['reference__c', { name: 'Reference__c', classification: gdpr }],
                        ['accountid', { name: 'AccountId', classification: gdpr }],
                        ['age__c', { name: 'Age__c', classification: gdpr }],
                      ]
                    : [],
                ),
              },
        ]),
      ),
    }),
  );
  return {
    readFieldClassification,
    describeObject: vi.fn(async () => ({
      fields: [
        field('Reference__c', 'string'),
        field('AccountId', 'reference'),
        field('Age__c', 'double', false),
        field('Email', 'email'),
      ],
    })),
  };
}

describe('readForgeClassification', () => {
  it('keeps the classified fields a run writes, and leaves a lookup and a computed field out', async () => {
    const result = await readForgeClassification(deps(), 'src', ['Contact', 'Lead']);
    expect(result).toEqual({
      objects: [{ objectApiName: 'Contact', fields: { Reference__c: gdpr } }],
      requests: 2,
      refused: [],
    });
  });

  it('says an object whose read the org refused, and reads the others', async () => {
    const result = await readForgeClassification(
      deps({ Lead: 'INSUFFICIENT_ACCESS: View Setup and Configuration is required' }),
      'src',
      ['Contact', 'Lead'],
    );
    expect(result.refused).toEqual([
      {
        objectApiName: 'Lead',
        message: 'INSUFFICIENT_ACCESS: View Setup and Configuration is required',
      },
    ]);
    expect(result.objects.map((o) => o.objectApiName)).toEqual(['Contact']);
  });

  it('keeps the fields a refused object says it classifies, and says it refused once', async () => {
    const d = deps();
    const account = new Map([['reference__c', { name: 'Reference__c', classification: gdpr }]]);
    d.readFieldClassification.mockResolvedValue({
      requests: 2,
      objects: new Map([['Account', { fields: account, refused: 'REQUEST_LIMIT_EXCEEDED' }]]),
    });
    const refused = [{ objectApiName: 'Account', message: 'REQUEST_LIMIT_EXCEEDED' }];

    expect(await readForgeClassification(d, 'src', ['Account'])).toEqual({
      objects: [{ objectApiName: 'Account', fields: { Reference__c: gdpr } }],
      requests: 2,
      refused,
    });
    d.describeObject = vi.fn(async () => Promise.reject(new Error('socket hang up')));
    expect((await readForgeClassification(d, 'src', ['Account'])).refused).toEqual(refused);
  });

  it('names apart a classified field the describe does not show: not read, so not copied', async () => {
    const d = deps();
    d.describeObject = vi.fn(async () => ({ fields: [field('Reference__c', 'string')] }));
    const result = await readForgeClassification(d, 'src', ['Contact']);
    expect(result.objects).toEqual([{ objectApiName: 'Contact', fields: { Reference__c: gdpr } }]);
    expect(result.hidden).toEqual([
      { objectApiName: 'Contact', fieldApiName: 'AccountId', classification: gdpr },
      { objectApiName: 'Contact', fieldApiName: 'Age__c', classification: gdpr },
    ]);
  });

  it('names apart a checkbox and a time the org classifies, which a run copies as they are, and why', async () => {
    const d = deps();
    d.describeObject = vi.fn(async () => ({
      fields: [
        field('Reference__c', 'boolean'),
        field('AccountId', 'time'),
        field('Age__c', 'boolean', false),
      ],
    }));
    const result = await readForgeClassification(d, 'src', ['Contact']);
    expect(result.objects).toEqual([]);
    const said = { objectApiName: 'Contact', classification: gdpr };
    expect(result.copied).toEqual([
      { ...said, fieldApiName: 'Reference__c', kind: 'checkbox' },
      { ...said, fieldApiName: 'AccountId', kind: 'time' },
    ]);
  });

  it('tells an opt-out by its name or its label, and has a checkbox its name says personal anonymized in either mode', async () => {
    const d = deps();
    d.readFieldClassification.mockResolvedValue({
      requests: 1,
      objects: new Map([
        [
          'Contact',
          {
            fields: new Map(
              [
                'Religion_Opt_Out__c',
                'Flag_4__c',
                'Refus_Contact__c',
                'Marketing_Consent__c',
                'Has_Disability__c',
              ].map((name) => [name.toLowerCase(), { name, classification: gdpr }]),
            ),
          },
        ],
      ]),
    });
    d.describeObject = vi.fn(async () => ({
      fields: [
        field('Religion_Opt_Out__c', 'boolean'),
        { ...field('Flag_4__c', 'boolean'), label: 'Do not contact' },
        field('Refus_Contact__c', 'boolean'),
        field('Marketing_Consent__c', 'boolean'),
        field('Has_Disability__c', 'boolean'),
      ],
    }));
    const result = await readForgeClassification(d, 'src', ['Contact']);
    expect(result.objects).toEqual([
      { objectApiName: 'Contact', fields: { Has_Disability__c: gdpr } },
    ]);
    expect(result.copied?.map(({ fieldApiName, kind }) => [fieldApiName, kind])).toEqual([
      ['Religion_Opt_Out__c', 'optOut'],
      ['Flag_4__c', 'optOut'],
      ['Refus_Contact__c', 'optOut'],
      ['Marketing_Consent__c', 'optOut'],
    ]);
  });

  it('reads many objects in groups and adds up their requests', async () => {
    const d = deps();
    const objects = Array.from(
      { length: CLASSIFICATION_OBJECTS_PER_READ * 2 + 1 },
      (_, i) => `Object${i}__c`,
    );
    const result = await readForgeClassification(d, 'src', objects);
    expect(d.readFieldClassification).toHaveBeenCalledTimes(3);
    expect(result.requests).toBe(objects.length);
  });

  it('describes no object the org classifies nothing of', async () => {
    const d = deps();
    await readForgeClassification(d, 'src', ['Lead']);
    expect(d.describeObject).not.toHaveBeenCalled();
  });

  it('starts no read once stopped', async () => {
    const d = deps();
    const controller = new AbortController();
    controller.abort();
    const result = await readForgeClassification(d, 'src', ['Contact'], controller.signal);
    expect(d.readFieldClassification).not.toHaveBeenCalled();
    expect(result.requests).toBe(0);
  });
});

describe('forgeClassificationLines', () => {
  it('names each classified field with its groups, the requests, and each refusal', () => {
    expect(
      forgeClassificationLines({
        objects: [
          {
            objectApiName: 'Contact',
            fields: {
              Reference__c: gdpr,
              Department: {
                complianceGroups: [],
                sensitivityLevel: 'Restricted',
                classification: 'Confidential',
              },
            },
          },
        ],
        requests: 2,
        refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
      }),
    ).toEqual([
      "classification: 2 field(s) the source org classifies as personal, anonymized as the detector's are (2 Tooling request(s))",
      '  Contact.Reference__c: GDPR',
      '  Contact.Department: Restricted',
      '  classification not read for Lead (INSUFFICIENT_ACCESS): a field the source org alone ' +
        'classifies as personal in Setup is written as the source holds it. Give the user the ' +
        'source is read as the permission View Setup and Configuration to have it anonymized',
    ]);
  });

  it('names each field hidden from the user the source is read as, and how to have it read', () => {
    expect(
      forgeClassificationLines({
        objects: [],
        requests: 1,
        refused: [],
        hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c', classification: gdpr }],
      }),
    ).toContain(
      '  Contact.Secret__c: GDPR — classified by the org, hidden from you: not read, not copied. ' +
        'Grant Read on the field (field-level security) to copy it anonymized.',
    );
  });

  it('says of each checkbox, opt-out and time the org classifies that it is copied, and why, but for one the run leaves out', () => {
    const copied = (
      [
        ['Flag_3__c', 'checkbox'],
        ['Is_Insured__c', 'checkbox'],
        ['Survey_Opt_Out__c', 'optOut'],
        ['Rounds_At__c', 'time'],
      ] as const
    ).map(([fieldApiName, kind]) => ({
      objectApiName: 'Contact',
      fieldApiName,
      classification: gdpr,
      kind,
    }));
    const lines = forgeClassificationLines(
      { objects: [], requests: 1, refused: [], copied },
      { Contact: ['is_insured__c'] },
    );
    const said = 'GDPR — classified by the org, copied as the source holds it:';
    expect(lines.slice(1)).toEqual([
      `  Contact.Flag_3__c: ${said} the mode everything unticks it.`,
      `  Contact.Survey_Opt_Out__c: ${said} it says what the person chose, and unticked would say they chose otherwise.`,
      `  Contact.Rounds_At__c: ${said} no method replaces a time.`,
    ]);
  });
});

describe('classificationOfTheMetLines', () => {
  const NOTHING = { objects: [], requests: 1, refused: [] };

  it('names the objects met, then what the org said of them', () => {
    const read = {
      ...NOTHING,
      objects: [{ objectApiName: 'Product2', fields: { Origin_Note__c: gdpr } }],
    };
    expect(classificationOfTheMetLines(['PricebookEntry', 'Product2'], read)).toEqual([
      'met as the records were read, and asked about then: PricebookEntry, Product2',
      ...forgeClassificationLines(read),
    ]);
  });

  it('says nothing of objects the org classifies no field of', () => {
    expect(classificationOfTheMetLines(['Product2'], NOTHING)).toEqual([]);
  });
});
