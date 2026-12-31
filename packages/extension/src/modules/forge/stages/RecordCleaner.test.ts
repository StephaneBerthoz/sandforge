import { describe, it, expect, vi } from 'vitest';
import { targetDescribesNoField } from '../../../core/metadata/describesNoField.js';
import {
  cleanNodeRecords,
  describeTargetFieldSets,
  intersect,
  settledTargetFieldSets,
  targetFieldSetsOf,
  type CleanNodeRecordsInput,
} from './RecordCleaner.js';
import { IdRemapper } from '../IdRemapper.js';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { ContactPointNeutralizer } from './ContactPointNeutralizer.js';

const FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  { name: 'Name', queryable: true, createable: true, isReference: false },
  {
    name: 'AccountId',
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo: ['Account'],
  },
  {
    name: 'RecordTypeId',
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo: ['RecordType'],
  },
];

function makeInput(overrides?: Partial<CleanNodeRecordsInput>): CleanNodeRecordsInput {
  return {
    objectApiName: 'Contact',
    records: [],
    fieldInfos: FIELDS,
    remapper: new IdRemapper(),
    referenceFallback: 'nullify',
    ownerMappings: {},
    excludedFields: new Set(),
    fieldRename: {},
    creatableFields: new Set(['Id', 'Name', 'AccountId', 'RecordTypeId']),
    picklistValuesByField: null,
    ...overrides,
  };
}

describe('cleanNodeRecords', () => {
  describe('contact points', () => {
    const withContactPoints: FieldInfo[] = [
      ...FIELDS,
      { name: 'Email', queryable: true, createable: true, isReference: false, type: 'email' },
      { name: 'Phone__c', queryable: true, createable: true, isReference: false, type: 'phone' },
    ];
    const row = { Id: '003A', Name: 'X', Email: 'jane@acme.com', Phone__c: '0612345678' };
    const creatable = new Set(['Name', 'Email', 'Phone', 'Phone__c']);

    it('neutralizes the email addresses and phone numbers of the rows it cleans', () => {
      const [out] = cleanNodeRecords(
        makeInput({
          records: [row],
          fieldInfos: withContactPoints,
          creatableFields: creatable,
          contactPoints: new ContactPointNeutralizer('salt'),
        }),
      );

      expect(out.cleaned).toEqual({
        Name: 'X',
        Email: 'jane@acme.com.invalid',
        Phone__c: expect.stringMatching(/^063998\d{4}$/),
      });
      // The row as read stays as read: the payload is what changes.
      expect(out.source).toEqual(row);
    });

    it('names the contact points it drew, never an address it only gave .invalid after', () => {
      // Held as if read in the payload, a fictional number a duplicate refusal
      // named passed for the value read, and the row was linked by it.
      const [drew, keptAsRead] = cleanNodeRecords(
        makeInput({
          records: [row, { Id: '003B', Name: 'Y' }],
          fieldInfos: withContactPoints,
          creatableFields: creatable,
          contactPoints: new ContactPointNeutralizer('salt'),
        }),
      );
      const [withoutStage] = cleanNodeRecords(
        makeInput({ records: [row], fieldInfos: withContactPoints, creatableFields: creatable }),
      );

      expect(drew.contactPointsDrawn).toEqual(['Phone__c']);
      expect(keptAsRead).not.toHaveProperty('contactPointsDrawn');
      expect(withoutStage).not.toHaveProperty('contactPointsDrawn');
    });

    it('neutralizes a renamed field under the name the payload holds it by', () => {
      const [out] = cleanNodeRecords(
        makeInput({
          records: [row],
          fieldInfos: withContactPoints,
          creatableFields: creatable,
          fieldRename: { Phone__c: 'Phone' },
          contactPoints: new ContactPointNeutralizer('salt'),
        }),
      );

      expect(out.cleaned['Phone']).toMatch(/^063998\d{4}$/);
      expect(out.cleaned).not.toHaveProperty('Phone__c');
    });

    it('writes them as read without a neutralizer: the run keeps them', () => {
      const [out] = cleanNodeRecords(
        makeInput({ records: [row], fieldInfos: withContactPoints, creatableFields: creatable }),
      );

      expect(out.cleaned).toEqual({ Name: 'X', Email: 'jane@acme.com', Phone__c: '0612345678' });
    });

    it('gives an upsert key too long for .invalid the same short address in every run, and no other field', () => {
      // Salted per run, the short address of the key matched nothing the run
      // before had written, and the upsert created the record a second time.
      const keyed: FieldInfo[] = [
        ...FIELDS,
        {
          name: 'Login_Email__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'email',
          length: 40,
          externalId: true,
        },
        {
          name: 'Backup_Email__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'email',
          length: 40,
        },
      ];
      const long = 'jane.doe.from.the.accounts.team@acme-holdings.com';
      const keyRow = { Id: '003A', Name: 'X', Login_Email__c: long, Backup_Email__c: long };
      const cleanedBy = (neutralizer: ContactPointNeutralizer) =>
        cleanNodeRecords(
          makeInput({
            records: [keyRow],
            fieldInfos: keyed,
            creatableFields: new Set(['Name', 'Login_Email__c', 'Backup_Email__c']),
            contactPoints: neutralizer,
          }),
        )[0].cleaned;

      const first = cleanedBy(new ContactPointNeutralizer('first run', { upsertKeys: true }));
      const next = cleanedBy(new ContactPointNeutralizer('next run', { upsertKeys: true }));

      expect(first['Login_Email__c']).toMatch(/^user-[0-9a-f]{16}@example\.invalid$/);
      expect(next['Login_Email__c']).toBe(first['Login_Email__c']);
      // A field no upsert matches by keeps the run's own key.
      expect(next['Backup_Email__c']).not.toBe(first['Backup_Email__c']);
      for (const value of [...Object.values(first), ...Object.values(next)]) {
        expect(String(value)).not.toContain('jane.doe');
      }
      // A run that does not upsert draws the key with its own key as well.
      expect(cleanedBy(new ContactPointNeutralizer('first run'))['Login_Email__c']).not.toBe(
        first['Login_Email__c'],
      );
    });
  });

  it('remaps lookup values through the IdRemapper', () => {
    const remapper = new IdRemapper();
    remapper.add('001OLD', '001NEW');
    const [out] = cleanNodeRecords(
      makeInput({ records: [{ Id: '003A', AccountId: '001OLD', Name: 'X' }], remapper }),
    );
    expect(out.cleaned.AccountId).toBe('001NEW');
  });

  it('nullifies orphan FKs and records them for pass 2 (nullify fallback)', () => {
    const [out] = cleanNodeRecords(
      makeInput({ records: [{ Id: '003A', AccountId: '001ORPHAN', Name: 'X' }] }),
    );
    expect('AccountId' in out.cleaned).toBe(false);
    expect(out.nullifiedFks).toEqual([
      { field: 'AccountId', sourceRefId: '001ORPHAN', targetObjects: ['Account'] },
    ]);
  });

  it('keeps orphan FK values under the keep fallback', () => {
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', AccountId: '001ORPHAN' }],
        referenceFallback: 'keep',
      }),
    );
    expect(out.cleaned.AccountId).toBe('001ORPHAN');
    expect(out.nullifiedFks).toEqual([]);
  });

  it('leaves out, under the keep fallback, a lookup naming a record outside the run the target holds none of, and says which', () => {
    // Carried, the source's account id had the target refuse every contact of
    // a table copied alone between two unrelated orgs. A text holding the
    // same id is no lookup, and a nullifying run owes the lookup to the second
    // pass as before.
    const fieldInfos: FieldInfo[] = [
      ...FIELDS,
      { name: 'Legacy_Id__c', queryable: true, createable: true, isReference: false },
    ];
    const input = makeInput({
      records: [
        { Id: '003A', Name: 'Gone', AccountId: '001GONE', Legacy_Id__c: '001GONE' },
        { Id: '003B', Name: 'Held', AccountId: '001HELD' },
      ],
      fieldInfos,
      referenceFallback: 'keep',
      targetLacks: new Set(['001GONE']),
      creatableFields: new Set(['Name', 'AccountId', 'Legacy_Id__c']),
    });

    const [gone, held] = cleanNodeRecords(input);

    expect(gone.cleaned).toEqual({ Name: 'Gone', Legacy_Id__c: '001GONE' });
    expect(gone.lookupsOutsideTheRun).toEqual(['AccountId']);
    expect(gone).not.toHaveProperty('lookupsNotCarried');
    expect(gone.nullifiedFks).toEqual([]);
    expect(held.cleaned).toEqual({ Name: 'Held', AccountId: '001HELD' });
    expect(held).not.toHaveProperty('lookupsOutsideTheRun');

    const [nullified] = cleanNodeRecords({ ...input, referenceFallback: 'nullify' });
    expect(nullified).not.toHaveProperty('lookupsOutsideTheRun');
    expect(nullified.nullifiedFks).toEqual([
      { field: 'AccountId', sourceRefId: '001GONE', targetObjects: ['Account'] },
    ]);
  });

  it('empties a lookup at an object that failed in the run under the keep fallback, and keeps the others', () => {
    // The run tried to write the account and could not: its source id names
    // nothing the run wrote. An id at an object that did not fail is carried
    // across as the keep fallback says, and so is an account the run wrote.
    const remapper = new IdRemapper();
    remapper.add('001WRITTEN', '001NEW');
    const fieldInfos: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'Territory__c',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Territory__c'],
      },
    ];
    const [lost, written] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', AccountId: '001FAILED', Territory__c: 'a0TKEPT' },
          { Id: '003B', AccountId: '001WRITTEN', Territory__c: 'a0TKEPT' },
        ],
        fieldInfos,
        remapper,
        referenceFallback: 'keep',
        failedObjects: new Set(['Account']),
        creatableFields: new Set(['Name', 'AccountId', 'Territory__c']),
      }),
    );

    expect(lost.cleaned).toEqual({ Territory__c: 'a0TKEPT' });
    expect(lost.nullifiedFks).toEqual([
      { field: 'AccountId', sourceRefId: '001FAILED', targetObjects: ['Account'] },
    ]);
    expect(written.cleaned).toEqual({ AccountId: '001NEW', Territory__c: 'a0TKEPT' });
    expect(written.nullifiedFks).toEqual([]);
  });

  it('empties a lookup at an object the run writes under the keep fallback, for the second pass to fill in', () => {
    // The account is written later in the run: its source id names, in the
    // target, nothing or a record other than the copy. Kept across are the
    // ids of what the run does not write, and a lookup that can name several
    // objects, whose id may be any of theirs.
    const fieldInfos: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'Territory__c',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Territory__c'],
      },
      {
        name: 'WhatId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account', 'Case'],
      },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', AccountId: '001LATER', Territory__c: 'a0TKEPT', WhatId: '500KEPT' },
        ],
        fieldInfos,
        referenceFallback: 'keep',
        writtenObjects: new Set(['Account', 'Contact']),
        creatableFields: new Set(['Name', 'AccountId', 'Territory__c', 'WhatId']),
      }),
    );

    expect(out.cleaned).toEqual({ Territory__c: 'a0TKEPT', WhatId: '500KEPT' });
    expect(out.nullifiedFks).toEqual([
      { field: 'AccountId', sourceRefId: '001LATER', targetObjects: ['Account'] },
    ]);
  });

  it('writes empty, and owes no second pass, a lookup at a record of a drawn object its sample does not hold, a lookup that names several objects too', () => {
    const fieldInfos: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'WhatId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account', 'Case'],
      },
    ];
    const remapper = new IdRemapper();
    remapper.add('001INPLAN', '001TARGET');
    const outside = new Set(['001OUTSIDE', '500OUTSIDE']);
    const [kept, left] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', AccountId: '001INPLAN', WhatId: '500LATER' },
          { Id: '003B', AccountId: '001OUTSIDE', WhatId: '500OUTSIDE', RecordTypeId: '012X' },
        ],
        fieldInfos,
        remapper,
        referenceFallback: 'keep',
        writtenObjects: new Set(['Account', 'Contact', 'Case']),
        creatableFields: new Set(['Name', 'AccountId', 'WhatId', 'RecordTypeId']),
        outsideTheSample: (_field, value) => outside.has(value),
      }),
    );

    // In the plan: remapped, or owed to the second pass as before.
    expect(kept.cleaned).toEqual({ AccountId: '001TARGET', WhatId: '500LATER' });
    expect(kept.lookupsOutsideTheSample).toBeUndefined();
    // Outside it: empty, said, owed nothing; the record type is never asked about.
    expect(left.cleaned).toEqual({ RecordTypeId: '012X' });
    expect(left.nullifiedFks).toEqual([]);
    expect(left.lookupsOutsideTheSample).toEqual(['AccountId', 'WhatId']);
  });

  it('writes empty, owes no second pass and never carries the source id of, a lookup at a record a clone of the whole org holds back, a lookup that names several objects too', () => {
    // Run for real, tasks naming an opportunity of a record type closed to
    // the user went with the source's id, carried as read, and were refused.
    const fieldInfos: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'WhatId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Opportunity', 'Case'],
      },
    ];
    const remapper = new IdRemapper();
    remapper.add('006WRITTEN', '006TARGET');
    const held = new Set(['006HELD']);
    const [written, heldBack] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '00TA', WhatId: '006WRITTEN' },
          { Id: '00TB', WhatId: '006HELD', RecordTypeId: '012X' },
        ],
        fieldInfos,
        remapper,
        referenceFallback: 'keep',
        writtenObjects: new Set(['Opportunity', 'Case']),
        creatableFields: new Set(['Name', 'WhatId', 'RecordTypeId']),
        heldByTheRun: (value) => held.has(value),
      }),
    );

    expect(written.cleaned).toEqual({ WhatId: '006TARGET' });
    expect(written.lookupsHeldBack).toBeUndefined();
    expect(heldBack.cleaned).toEqual({ RecordTypeId: '012X' });
    expect(heldBack.nullifiedFks).toEqual([]);
    expect(heldBack.lookupsHeldBack).toEqual(['WhatId']);
  });

  it('owes a lookup at one of several objects that names a record the run did not write, whatever keep says', () => {
    const fieldInfos: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      ...[
        { name: 'WhatId', referenceTo: ['Account', 'Case'] },
        { name: 'OwnerId', referenceTo: ['User', 'Group'] },
      ].map((field) => ({
        ...field,
        queryable: true,
        createable: true,
        updateable: true,
        isReference: true,
      })),
    ];
    const asked: string[] = [];
    const [refused, notRead] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '00T1', WhatId: '001REFUSED', OwnerId: '005A' },
          { Id: '00T2', WhatId: '001NOTREAD', OwnerId: '005A' },
        ],
        fieldInfos,
        referenceFallback: 'keep',
        writtenObjects: new Set(['Account', 'Case']),
        creatableFields: new Set(['WhatId', 'OwnerId']),
        readNotWritten: (id) => {
          asked.push(id);
          return id === '001REFUSED';
        },
      }),
    );

    expect(refused.cleaned).toEqual({ OwnerId: '005A' });
    expect(refused.nullifiedFks).toEqual([
      { field: 'WhatId', sourceRefId: '001REFUSED', targetObjects: ['Account', 'Case'] },
    ]);
    expect(notRead.cleaned).toEqual({ WhatId: '001NOTREAD', OwnerId: '005A' });
    expect(notRead.nullifiedFks).toEqual([]);
    // No copy writes a user: none is one the run failed to write.
    expect(asked).toEqual(['001REFUSED', '001NOTREAD']);
  });

  it('never nullifies RecordTypeId and never remaps it through the generic remapper', () => {
    const remapper = new IdRemapper();
    remapper.add('012SOURCE', '012ACCIDENTAL');
    const [out] = cleanNodeRecords(
      makeInput({ records: [{ Id: '003A', RecordTypeId: '012SOURCE' }], remapper }),
    );
    expect(out.cleaned.RecordTypeId).toBe('012SOURCE');
    expect(out.nullifiedFks).toEqual([]);
  });

  it('applies owner mappings before insert', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'OwnerId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['User'],
      },
    ];
    const remapper = new IdRemapper();
    remapper.add('005EX_EMPLOYEE', '005REMAPPED');
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', OwnerId: '005EX_EMPLOYEE' }],
        fieldInfos: fields,
        remapper,
        ownerMappings: { '005REMAPPED': '005FINAL' },
        creatableFields: new Set(['Id', 'OwnerId']),
      }),
    );
    expect(out.cleaned.OwnerId).toBe('005FINAL');
  });

  it('sends one of two mutually exclusive fields, keeping the authoritative one', () => {
    const fields: FieldInfo[] = [
      { name: 'Quantity', queryable: true, createable: true, isReference: false },
      { name: 'UnitPrice', queryable: true, createable: true, isReference: false },
      { name: 'TotalPrice', queryable: true, createable: true, isReference: false },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        objectApiName: 'OpportunityLineItem',
        records: [{ Quantity: 2, UnitPrice: 7.85, TotalPrice: 15.7 }],
        fieldInfos: fields,
        creatableFields: new Set(['Quantity', 'UnitPrice', 'TotalPrice']),
      }),
    );
    // TotalPrice is UnitPrice x Quantity, so the unit price is the one that
    // reproduces the other.
    expect(out.cleaned).toEqual({ Quantity: 2, UnitPrice: 7.85 });
  });

  it("names among a line's converted fields only the price it sends, its opportunity gone in another currency", () => {
    // The currency line of an opportunity's products listed TotalPrice among
    // the fields converted, a field the write never sent.
    const fields: FieldInfo[] = [
      { name: 'OpportunityId', queryable: true, createable: true, isReference: true },
      { name: 'Quantity', queryable: true, createable: true, isReference: false },
      { name: 'UnitPrice', queryable: true, createable: true, isReference: false },
      { name: 'TotalPrice', queryable: true, createable: true, isReference: false },
    ];
    const remapper = new IdRemapper();
    remapper.add('006A', '006T');
    const [out] = cleanNodeRecords(
      makeInput({
        objectApiName: 'OpportunityLineItem',
        records: [
          {
            OpportunityId: '006A',
            CurrencyIsoCode: 'GBP',
            Quantity: 2,
            UnitPrice: 79,
            TotalPrice: 158,
          },
        ],
        fieldInfos: fields,
        remapper,
        creatableFields: new Set(['OpportunityId', 'Quantity', 'UnitPrice', 'TotalPrice']),
        currencyFields: new Map([
          ['UnitPrice', 2],
          ['TotalPrice', 2],
        ]),
        parentCurrencies: {
          changeOf: (id) =>
            id === '006A'
              ? {
                  from: 'GBP',
                  to: 'USD',
                  chosenBy: 'corporate',
                  fields: ['Amount'],
                  factor: 1 / 0.79,
                }
              : undefined,
        },
      }),
    );

    expect(out.cleaned).toEqual({ OpportunityId: '006T', Quantity: 2, UnitPrice: 100 });
    expect(out.currencyChange?.fields).toEqual(['UnitPrice']);
  });

  describe("an email's task", () => {
    const EMAIL_FIELDS: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Subject', queryable: true, createable: true, isReference: false },
      {
        name: 'ActivityId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Task'],
      },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Case'],
      },
      {
        name: 'RelatedToId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Quote', 'Opportunity', 'Case'],
      },
    ];
    const emailInput = (
      records: Record<string, unknown>[],
      remapper: IdRemapper,
    ): CleanNodeRecordsInput =>
      makeInput({
        objectApiName: 'EmailMessage',
        records,
        fieldInfos: EMAIL_FIELDS,
        remapper,
        creatableFields: new Set(['Subject', 'ActivityId', 'ParentId', 'RelatedToId']),
      });

    it('is never sent with an email that is not on a case, nor left for the second pass', () => {
      // Run for real, the one email of an opportunity went with the task it
      // names and the target refused it: "you cannot modify this field".
      const remapper = new IdRemapper();
      remapper.add('00TWRITTEN', '00TNEW');
      remapper.add('0Q0QUOTE', '0Q0NEW');
      const [written, waiting] = cleanNodeRecords(
        emailInput(
          [
            { Id: '02sA', Subject: 'Offer', ActivityId: '00TWRITTEN', RelatedToId: '0Q0QUOTE' },
            { Id: '02sB', Subject: 'Offer', ActivityId: '00TLATER', RelatedToId: '0Q0QUOTE' },
          ],
          remapper,
        ),
      );

      expect(written.cleaned).toEqual({ Subject: 'Offer', RelatedToId: '0Q0NEW' });
      expect(waiting.cleaned).toEqual({ Subject: 'Offer', RelatedToId: '0Q0NEW' });
      expect(waiting.nullifiedFks).toEqual([]);
    });

    it('goes with an email on a case, which may name it', () => {
      const remapper = new IdRemapper();
      remapper.add('00TWRITTEN', '00TNEW');
      remapper.add('500CASE', '500NEW');
      const [out] = cleanNodeRecords(
        emailInput(
          [{ Id: '02sA', Subject: 'Reply', ActivityId: '00TWRITTEN', ParentId: '500CASE' }],
          remapper,
        ),
      );

      expect(out.cleaned).toEqual({ Subject: 'Reply', ActivityId: '00TNEW', ParentId: '500NEW' });
    });

    it('stays behind an email on a case that is to be tied, whose task Salesforce writes again', () => {
      const remapper = new IdRemapper();
      remapper.add('00TWRITTEN', '00TNEW');
      remapper.add('500CASE', '500NEW');
      const email = { Subject: 'Reply', ActivityId: '00TWRITTEN', ParentId: '500CASE' };
      const [tied, other] = cleanNodeRecords({
        ...emailInput(
          [
            { Id: '02sA', ...email },
            { Id: '02sB', ...email },
          ],
          remapper,
        ),
        tiedEmails: new Set(['02sA']),
      });

      expect(tied.cleaned).toEqual({ Subject: 'Reply', ParentId: '500NEW' });
      expect(tied.nullifiedFks).toEqual([]);
      expect(other.cleaned['ActivityId']).toBe('00TNEW');
    });

    it('goes with an email related to a case through RelatedToId alone, which is on it', () => {
      // Told by ParentId alone, the email went without its task, though the
      // platform takes the task of an email whose RelatedToId is a case.
      const remapper = new IdRemapper();
      remapper.add('00TWRITTEN', '00TNEW');
      remapper.add('500CASE', '500NEW');
      const [out] = cleanNodeRecords(
        emailInput(
          [{ Id: '02sA', Subject: 'Reply', ActivityId: '00TWRITTEN', RelatedToId: '500CASE' }],
          remapper,
        ),
      );

      expect(out.cleaned).toEqual({
        Subject: 'Reply',
        ActivityId: '00TNEW',
        RelatedToId: '500NEW',
      });
      expect(out.nullifiedFks).toEqual([]);
    });
  });

  it('keeps a lone total price when no unit price travels with it', () => {
    const fields: FieldInfo[] = [
      { name: 'TotalPrice', queryable: true, createable: true, isReference: false },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        objectApiName: 'OpportunityLineItem',
        records: [{ TotalPrice: 15.7 }],
        fieldInfos: fields,
        creatableFields: new Set(['TotalPrice']),
      }),
    );
    expect(out.cleaned).toEqual({ TotalPrice: 15.7 });
  });

  it('applies an owner mapping whose User was never cloned', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'OwnerId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['User'],
      },
    ];
    // No remapper entry: the case the flag exists for. A User is never
    // cloned, so its source ID is never in the remapper, and the mapping
    // has nothing but the source value to key on.
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', OwnerId: '005SOURCE' }],
        fieldInfos: fields,
        ownerMappings: { '005SOURCE': '005TARGET' },
        creatableFields: new Set(['Id', 'OwnerId']),
      }),
    );
    expect(out.cleaned.OwnerId).toBe('005TARGET');
  });

  it('writes a split with the user and the type the run found in the target, and owes neither to pass 2', () => {
    // Left to the rules for a lookup at a user, the split went without its
    // owner, and the target refused it: "You can't create an Opportunity
    // Split for a user unless they're part of the opportunity team". Its type,
    // which no write of the run maps, was emptied and owed to pass 2.
    const lookupAt = (name: string, target: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      updateable: name === 'SplitTypeId',
      isReference: true,
      referenceTo: [target],
    });
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      lookupAt('OpportunityId', 'Opportunity'),
      lookupAt('SplitOwnerId', 'User'),
      lookupAt('SplitTypeId', 'OpportunitySplitType'),
      { name: 'SplitPercentage', queryable: true, createable: true, isReference: false },
    ];
    const remapper = new IdRemapper();
    remapper.add('006SOURCE', '006TARGET', 'Opportunity');
    const row = {
      Id: '049SOURCE',
      OpportunityId: '006SOURCE',
      SplitOwnerId: '005SOURCE',
      SplitTypeId: '149SOURCE',
      SplitPercentage: 40,
    };
    const unresolved = { ...row, Id: '049OTHER' };

    const [out, other] = cleanNodeRecords(
      makeInput({
        objectApiName: 'OpportunitySplit',
        records: [row, unresolved],
        fieldInfos: fields,
        remapper,
        resolvedLookups: new Map([[row, { SplitOwnerId: '005TARGET', SplitTypeId: '149TARGET' }]]),
        creatableFields: new Set([
          'OpportunityId',
          'SplitOwnerId',
          'SplitTypeId',
          'SplitPercentage',
        ]),
      }),
    );

    expect(out.cleaned).toEqual({
      OpportunityId: '006TARGET',
      SplitOwnerId: '005TARGET',
      SplitTypeId: '149TARGET',
      SplitPercentage: 40,
    });
    expect(out.nullifiedFks).toEqual([]);
    // A row the run found nothing for goes by the rules, as before.
    expect(other.cleaned).toEqual({ OpportunityId: '006TARGET', SplitPercentage: 40 });
    expect(other.nullifiedFks.map((f) => f.field)).toEqual(['SplitTypeId']);
  });

  it('does not queue a lookup at an uncopyable object for pass 2', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'OwnerId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['User'],
      },
      {
        name: 'AccountId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
      },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', OwnerId: '005SOURCE', AccountId: '001ORPHAN' }],
        fieldInfos: fields,
        creatableFields: new Set(['OwnerId', 'AccountId']),
      }),
    );
    // Account can be cloned by a later wave, so its orphan FK is a real
    // debt. No wave will ever produce a User, so pass 2 must not be told
    // to wait for one.
    expect(out.nullifiedFks.map((f) => f.field)).toEqual(['AccountId']);
    expect(out.cleaned.OwnerId).toBeUndefined();
  });

  it('does not queue a lookup at an object every copy leaves out', () => {
    // Run for real: `LastAmountChangedHistoryId` waited for an
    // `OpportunityHistory` no wave writes, and was reported unresolved.
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'LastAmountChangedHistoryId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['OpportunityHistory'],
      },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '006A', LastAmountChangedHistoryId: '008SOURCE' }],
        fieldInfos: fields,
        creatableFields: new Set(['LastAmountChangedHistoryId']),
      }),
    );
    expect(out.nullifiedFks).toEqual([]);
  });

  it('never owes the second pass a lookup no write can set', () => {
    // A person account's contact, read with the account: the platform writes
    // it with the account and fills the lookup, and refuses an update of it.
    // A lookup an update can set is owed as before.
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'PersonContactId',
        queryable: true,
        createable: false,
        updateable: false,
        isReference: true,
        referenceTo: ['Contact'],
        nillable: true,
      },
      {
        name: 'Key_Contact__c',
        queryable: true,
        createable: false,
        updateable: true,
        isReference: true,
        referenceTo: ['Contact'],
        nillable: true,
      },
    ];
    const [out] = cleanNodeRecords(
      makeInput({
        objectApiName: 'Account',
        records: [{ Id: '001A', PersonContactId: '003SOURCE', Key_Contact__c: '003SOURCE' }],
        fieldInfos: fields,
        creatableFields: new Set(),
        writtenObjects: new Set(['Account', 'Contact']),
      }),
    );

    expect(out.nullifiedFks).toEqual([
      { field: 'Key_Contact__c', sourceRefId: '003SOURCE', targetObjects: ['Contact'] },
    ]);
    expect(out.cleaned).toEqual({});
  });

  it('never owes the second pass a lookup the user excluded', () => {
    // Left out of the insert, it was filled in by the second pass once its
    // record came after: written all the same.
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', Name: 'X', AccountId: '001LATER' }],
        excludedFields: new Set(['AccountId']),
        creatableFields: new Set(['Name', 'AccountId']),
      }),
    );

    expect(out.nullifiedFks).toEqual([]);
    expect(out.cleaned).toEqual({ Name: 'X' });
  });

  it('owes the second pass a renamed lookup under the name the target has', () => {
    // Owed under the source's name, the update named a field the target has
    // not, or gives to another one.
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', AccountId: '001LATER' }],
        fieldRename: { AccountId: 'Parent_Account__c' },
        creatableFields: new Set(['Name']),
        updatableFields: new Set(['Parent_Account__c']),
      }),
    );

    expect(out.nullifiedFks).toEqual([
      { field: 'Parent_Account__c', sourceRefId: '001LATER', targetObjects: ['Account'] },
    ]);
    // Emptied for the second pass, it goes under neither name at insert.
    expect(out.cleaned).toEqual({});
  });

  it.each([
    ['before', ['Legacy__c', 'Other__c']],
    ['after', ['Other__c', 'Legacy__c']],
  ])(
    'writes a renamed field over the own value of the name it takes, its column %s that one',
    (_, columns) => {
      // The last of the two in the row's columns stayed: an upsert then
      // matched the target's records by a value the map had replaced.
      const values: Record<string, string> = { Legacy__c: 'L-1', Other__c: 'O-1' };
      const clean = (row: Record<string, unknown>, excluded: string[] = [], upserts = false) =>
        cleanNodeRecords(
          makeInput({
            records: [{ Id: '003A', ...row }],
            fieldInfos: columns.map((name) => ({
              name,
              queryable: true,
              createable: true,
              isReference: false,
              externalId: name === 'Other__c',
            })),
            excludedFields: new Set(excluded),
            upserts,
            creatableFields: new Set(columns),
            fieldRename: { Legacy__c: 'Other__c' },
          }),
        )[0]?.cleaned;
      const row = Object.fromEntries(columns.map((name) => [name, values[name]]));

      expect(clean(row)).toEqual({ Other__c: 'L-1' });
      // Read empty, the field mapped there leaves the name its own value.
      expect(clean({ ...row, Legacy__c: null })).toEqual({ Other__c: 'O-1' });
      // But for a name an upsert may match by: it holds no value the map replaces.
      expect(clean(row, [], true)).toEqual({ Other__c: 'L-1' });
      expect(clean({ ...row, Legacy__c: null }, [], true)).toEqual({});
      // Left out of the run, it takes nothing's place.
      expect(clean(row, ['Legacy__c'])).toEqual({ Other__c: 'O-1' });
    },
  );

  it('owes the second pass, under a name another lookup takes, that one alone', () => {
    const lookupAt = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['Account'],
    });
    const out = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', AccountId: '001OWN', Buyer__c: '001BUYER' },
          // With no buyer, the name keeps the account it held.
          { Id: '003B', AccountId: '001OWN', Buyer__c: null },
        ],
        fieldInfos: [lookupAt('AccountId'), lookupAt('Buyer__c')],
        fieldRename: { Buyer__c: 'AccountId' },
        creatableFields: new Set(['AccountId']),
        updatableFields: new Set(['AccountId']),
      }),
    );

    expect(out.map((row) => row.nullifiedFks)).toEqual([
      [{ field: 'AccountId', sourceRefId: '001BUYER', targetObjects: ['Account'] }],
      [{ field: 'AccountId', sourceRefId: '001OWN', targetObjects: ['Account'] }],
    ]);
  });

  describe("what the second pass is owed, read from the target's describe", () => {
    /** A lookup the user the run reads as may not set: read-only to it in the source. */
    const readOnlyInTheSource: FieldInfo = {
      name: 'Reviewer__c',
      queryable: true,
      createable: false,
      updateable: false,
      isReference: true,
      referenceTo: ['Contact'],
      nillable: true,
    };

    it('owes it a lookup the source user may not set and the target user may', () => {
      // Read from the source's describe alone, no write could set it, and the
      // second pass never filled it in, though the target let it.
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: '003A', Reviewer__c: '003SOURCE' }],
          fieldInfos: [readOnlyInTheSource],
          creatableFields: new Set(),
          updatableFields: new Set(['Reviewer__c']),
          writtenObjects: new Set(['Contact']),
        }),
      );

      expect(out.nullifiedFks).toEqual([
        { field: 'Reviewer__c', sourceRefId: '003SOURCE', targetObjects: ['Contact'] },
      ]);
      expect(out.cleaned).toEqual({});
    });

    it('owes it such a lookup at a record the run has written already, which the insert could not carry', () => {
      const remapper = new IdRemapper();
      remapper.add('003SOURCE', '003TARGET');
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: '003A', Reviewer__c: '003SOURCE' }],
          fieldInfos: [readOnlyInTheSource],
          creatableFields: new Set(),
          updatableFields: new Set(['Reviewer__c']),
          remapper,
        }),
      );

      expect(out.nullifiedFks).toEqual([
        { field: 'Reviewer__c', sourceRefId: '003SOURCE', targetObjects: ['Contact'] },
      ]);
    });

    it('owes it nothing of a lookup the target user may not set either', () => {
      // Owed, it went in an update the target refused, which took the row's
      // other lookups of that update down with it.
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: '003A', AccountId: '001ORPHAN' }],
          creatableFields: new Set(['Name']),
          updatableFields: new Set(['Name']),
        }),
      );

      expect(out.nullifiedFks).toEqual([]);
      expect(out.cleaned).toEqual({});
    });

    it('marks a lookup only an insert sets, whose record is not written yet, for the second pass to say it is left empty', () => {
      // An email's case: createable, not updateable. The second pass cannot
      // fill it in, and sent, its update was refused.
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: '003A', AccountId: '001LATER' }],
          creatableFields: new Set(['AccountId']),
          updatableFields: new Set(),
        }),
      );

      expect(out.nullifiedFks).toEqual([
        {
          field: 'AccountId',
          sourceRefId: '001LATER',
          targetObjects: ['Account'],
          insertOnly: true,
        },
      ]);
    });

    it("reads it from the source's describe when the target's could not be read", () => {
      const fields: FieldInfo[] = [
        { ...readOnlyInTheSource, name: 'Case__c', createable: true, referenceTo: ['Case'] },
        { ...readOnlyInTheSource, name: 'Owner__c', referenceTo: ['Contact'] },
      ];
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: '003A', Case__c: '500LATER', Owner__c: '003LATER' }],
          fieldInfos: fields,
          creatableFields: new Set(['Case__c']),
        }),
      );

      expect(out.nullifiedFks).toEqual([
        { field: 'Case__c', sourceRefId: '500LATER', targetObjects: ['Case'], insertOnly: true },
      ]);
    });
  });

  it('strips non-createable fields, exclusions and null values', () => {
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', Name: null, AccountId: '001ORPHAN' }],
        excludedFields: new Set(['Name']),
        creatableFields: new Set(['Name', 'AccountId']),
      }),
    );
    // Id not createable, Name excluded, AccountId nullified → null → omitted.
    expect(out.cleaned).toEqual({});
  });

  it('writes renamed fields under the target API name, bypassing the source createable check', () => {
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', Region__c: 'EMEA' }],
        fieldRename: { Region__c: 'Region__pc' },
        creatableFields: new Set(['Region__c']),
      }),
    );
    expect(out.cleaned).toEqual({ Region__pc: 'EMEA' });
  });

  it('treats IsPersonAccount 1 as a person account and null as a business account', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false },
      { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
      { name: 'Custom__pc', queryable: true, createable: true, isReference: false },
    ];
    const creatableFields = new Set(['Name', 'Custom__pc']);

    const [person] = cleanNodeRecords(
      makeInput({
        objectApiName: 'Account',
        records: [{ Id: '001C', Name: 'Jane Roe', IsPersonAccount: 1, Custom__pc: 'y' }],
        fieldInfos: fields,
        creatableFields,
      }),
    );
    expect(person.cleaned).toEqual({ Custom__pc: 'y' });

    const [business] = cleanNodeRecords(
      makeInput({
        // An org without Person Accounts enabled returns no value at all.
        objectApiName: 'Account',
        records: [{ Id: '001D', Name: 'Globex', IsPersonAccount: null, Custom__pc: 'y' }],
        fieldInfos: fields,
        creatableFields,
      }),
    );
    expect(business.cleaned).toEqual({ Name: 'Globex' });
  });

  it('strips __pc fields from business accounts but keeps them on person accounts (string coercion)', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Name', queryable: true, createable: true, isReference: false },
      { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
      { name: 'PersonEmail', queryable: true, createable: true, isReference: false },
      { name: 'Custom__pc', queryable: true, createable: true, isReference: false },
    ];
    const creatableFields = new Set(['Name', 'PersonEmail', 'Custom__pc']);
    const [business] = cleanNodeRecords(
      makeInput({
        objectApiName: 'Account',
        records: [{ Id: '001A', Name: 'Acme', IsPersonAccount: false, Custom__pc: 'x' }],
        fieldInfos: fields,
        creatableFields,
      }),
    );
    expect(business.cleaned).toEqual({ Name: 'Acme' });

    const [person] = cleanNodeRecords(
      makeInput({
        // jsforce SOAP-normalized string 'true' must still count as person account.
        objectApiName: 'Account',
        records: [{ Id: '001B', Name: 'John Doe', IsPersonAccount: 'true', Custom__pc: 'x' }],
        fieldInfos: fields,
        creatableFields,
      }),
    );
    // Name is auto-computed on person accounts → dropped; __pc kept.
    expect(person.cleaned).toEqual({ Custom__pc: 'x' });
  });

  it('sends a person account the target takes as a business one as such: its name kept, no field only a person account holds', () => {
    // The target computes no name for it, and refused it without one — or
    // with a field a business account cannot hold. Another person account
    // goes as before.
    const text = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
    });
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'IsPersonAccount', queryable: true, createable: false, isReference: false },
      ...['Name', 'FirstName', 'LastName', 'Salutation', 'PersonEmail', 'Tier__pc', 'Phone'].map(
        text,
      ),
    ];
    const read = {
      Name: 'John Doe',
      IsPersonAccount: true,
      FirstName: 'John',
      LastName: 'Doe',
      Salutation: 'Mr.',
      PersonEmail: 'person@example.com',
      Tier__pc: 'Gold',
      Phone: '555-0100',
    };
    const takenAsBusiness = { Id: '001B', ...read };
    const [business, person] = cleanNodeRecords(
      makeInput({
        objectApiName: 'Account',
        records: [takenAsBusiness, { Id: '001C', ...read }],
        fieldInfos: fields,
        creatableFields: new Set(fields.filter((f) => f.createable).map((f) => f.name)),
        businessAccounts: new Set([takenAsBusiness]),
      }),
    );

    expect(business.cleaned).toEqual({ Name: 'John Doe', Phone: '555-0100' });
    expect(person.cleaned).toEqual({
      FirstName: 'John',
      LastName: 'Doe',
      Salutation: 'Mr.',
      PersonEmail: 'person@example.com',
      Tier__pc: 'Gold',
      Phone: '555-0100',
    });
  });

  it('drops picklist values the target org does not accept', () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Status', queryable: true, createable: true, isReference: false },
    ];
    const picklistValuesByField = new Map([['Status', new Set(['Open', 'Closed'])]]);
    const [kept, dropped] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', Status: 'Open' },
          { Id: '003B', Status: 'SourceOnlyValue' },
        ],
        fieldInfos: fields,
        creatableFields: new Set(['Status']),
        picklistValuesByField,
      }),
    );
    expect(kept.cleaned.Status).toBe('Open');
    expect('Status' in dropped.cleaned).toBe(false);
  });

  it("applies the user's decisions to a whole row before its picklist values are checked", () => {
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Status', queryable: true, createable: true, isReference: false },
      { name: 'RecordTypeId', queryable: true, createable: true, isReference: true },
    ];
    const seen: Array<{ row: Record<string, unknown>; recordTypeId: string | undefined }> = [];
    const [mapped, mappedAway] = cleanNodeRecords(
      makeInput({
        records: [
          { Id: '003A', Status: 'SourceOnlyValue', RecordTypeId: '012000000000001AAA' },
          { Id: '003B', Status: 'Open' },
        ],
        fieldInfos: fields,
        creatableFields: new Set(['Status', 'RecordTypeId']),
        picklistValuesByField: new Map([['Status', new Set(['Open', 'Closed'])]]),
        decide: (row, recordTypeId) => {
          seen.push({ row: { ...row }, recordTypeId });
          // A value mapped to one the target holds is kept; one mapped to a
          // value it refuses is left out by the check after.
          row['Status'] = row['Status'] === 'SourceOnlyValue' ? 'Closed' : 'AlsoRefused';
          return [];
        },
      }),
    );

    expect(seen).toEqual([
      {
        row: { Status: 'SourceOnlyValue', RecordTypeId: '012000000000001AAA' },
        recordTypeId: '012000000000001AAA',
      },
      { row: { Status: 'Open' }, recordTypeId: undefined },
    ]);
    expect(mapped.cleaned['Status']).toBe('Closed');
    expect(mapped.picklistChanges).toEqual([]);
    expect('Status' in mappedAway.cleaned).toBe(false);
    expect(mappedAway.picklistChanges).toEqual([
      { field: 'Status', reason: 'not-in-target', values: ['AlsoRefused'] },
    ]);
  });

  describe('picklist values and the record type a row goes in with', () => {
    const SOURCE_RETAIL = '012000000000001AAA';
    const SOURCE_TRADE = '012000000000002AAA';
    const fields: FieldInfo[] = [
      { name: 'Id', queryable: true, createable: false, isReference: false },
      { name: 'Status__c', queryable: true, createable: true, isReference: false },
      {
        name: 'RecordTypeId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['RecordType'],
      },
    ];
    const restricted = new Map([
      ['Status__c', { multi: false, restricted: true, required: false }],
    ]);
    const retail = {
      recordType: 'Retail',
      picklists: new Map([['Status__c', { values: ['New', 'Open'], defaultValue: 'New' }]]),
    };

    it('checks a row against the record type it was read with, and says what it changed', () => {
      const [ofRetail, ofTrade, untyped] = cleanNodeRecords(
        makeInput({
          records: [
            { Id: 'a01A', Status__c: 'Old', RecordTypeId: SOURCE_RETAIL },
            { Id: 'a01B', Status__c: 'Old', RecordTypeId: SOURCE_TRADE },
            { Id: 'a01C', Status__c: 'Old' },
          ],
          fieldInfos: fields,
          creatableFields: new Set(['Status__c', 'RecordTypeId']),
          picklistValuesByField: new Map([['Status__c', new Set(['New', 'Open', 'Old'])]]),
          picklistFields: restricted,
          recordTypeValues: new Map([[SOURCE_RETAIL, retail]]),
        }),
      );

      // Still the source's record type: the record type mapping translates it after.
      expect(ofRetail.cleaned).toEqual({ Status__c: 'New', RecordTypeId: SOURCE_RETAIL });
      expect(ofRetail.picklistChanges).toEqual([
        {
          field: 'Status__c',
          reason: 'record-type',
          values: ['Old'],
          recordType: 'Retail',
          replacedBy: 'New',
          replacement: 'default',
        },
      ]);
      // A record type that was not read, and none: the values of the field, as before.
      expect(ofTrade.cleaned).toEqual({ Status__c: 'Old', RecordTypeId: SOURCE_TRADE });
      expect(untyped.cleaned).toEqual({ Status__c: 'Old' });
      expect(ofTrade.picklistChanges).toEqual([]);
      expect(untyped.picklistChanges).toEqual([]);
    });

    it('says a value it left out for want of a place among the values of the field', () => {
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: 'a01A', Status__c: 'Gone' }],
          fieldInfos: fields,
          creatableFields: new Set(['Status__c']),
          picklistValuesByField: new Map([['Status__c', new Set(['New'])]]),
        }),
      );

      expect(out.cleaned).toEqual({});
      expect(out.picklistChanges).toEqual([
        { field: 'Status__c', reason: 'not-in-target', values: ['Gone'] },
      ]);
    });

    it('keeps a selection of values the target holds, one value at a time', () => {
      // Looked up whole, `Red;Blue` is no value of the field, and every
      // selection of more than one value was dropped.
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: 'a01A', Colors__c: 'Red;Blue' }],
          fieldInfos: [
            { name: 'Colors__c', queryable: true, createable: true, isReference: false },
          ],
          creatableFields: new Set(['Colors__c']),
          picklistValuesByField: new Map([['Colors__c', new Set(['Red', 'Blue'])]]),
          picklistFields: new Map([
            ['Colors__c', { multi: true, restricted: false, required: false }],
          ]),
        }),
      );

      expect(out.cleaned).toEqual({ Colors__c: 'Red;Blue' });
    });

    it('leaves a value written under a rename to the field map', () => {
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: 'a01A', Legacy__c: 'Gone', RecordTypeId: SOURCE_RETAIL }],
          fieldInfos: fields,
          creatableFields: new Set(['Status__c', 'RecordTypeId']),
          fieldRename: { Legacy__c: 'Status__c' },
          picklistValuesByField: new Map([['Status__c', new Set(['New'])]]),
          picklistFields: restricted,
          recordTypeValues: new Map([[SOURCE_RETAIL, retail]]),
        }),
      );

      expect(out.cleaned).toEqual({ Status__c: 'Gone', RecordTypeId: SOURCE_RETAIL });
      expect(out.picklistChanges).toEqual([]);
    });

    it('checks the own value a name keeps where the field mapped there is empty', () => {
      const [out] = cleanNodeRecords(
        makeInput({
          records: [{ Id: 'a01A', Status__c: 'Gone', Legacy__c: null }],
          fieldInfos: [
            ...fields,
            { name: 'Legacy__c', queryable: true, createable: true, isReference: false },
          ],
          creatableFields: new Set(['Status__c', 'RecordTypeId']),
          fieldRename: { Legacy__c: 'Status__c' },
          picklistValuesByField: new Map([['Status__c', new Set(['New'])]]),
          picklistFields: restricted,
        }),
      );

      expect(out.cleaned).toEqual({});
      expect(out.picklistChanges).toEqual([
        { field: 'Status__c', reason: 'not-in-target', values: ['Gone'] },
      ]);
    });
  });
});

describe('describeTargetFieldSets', () => {
  it('throws of a target whose describe names no field, as of one that failed: each record went in with nothing in it', async () => {
    const describeFields = vi.fn<ForgeExecutorDeps['describeFields']>().mockResolvedValue([]);

    await expect(describeTargetFieldSets(describeFields, 'tgt', 'Case')).rejects.toThrow(
      targetDescribesNoField('Case'),
    );
  });

  it('returns the createable set and picklist whitelists', async () => {
    const describeFields = vi.fn<ForgeExecutorDeps['describeFields']>().mockResolvedValue([
      { name: 'Id', queryable: true, createable: false, isReference: false },
      {
        name: 'Status',
        queryable: true,
        createable: true,
        isReference: false,
        picklistValues: ['Open'],
      },
    ]);
    const sets = await describeTargetFieldSets(describeFields, 'tgt', 'Case');
    expect(describeFields).toHaveBeenCalledWith('tgt', 'Case');
    expect(sets.creatable).toEqual(new Set(['Status']));
    expect(sets.picklistValuesByField?.get('Status')).toEqual(new Set(['Open']));
  });

  it('settles into the sets or into what the describe threw, for one started before what waits for it', async () => {
    const refused = new Error('INVALID_TYPE: Case');
    const describeFields = vi
      .fn<ForgeExecutorDeps['describeFields']>()
      .mockResolvedValueOnce([
        { name: 'Status', queryable: true, createable: true, isReference: false },
      ])
      .mockRejectedValueOnce(refused);

    const described = await settledTargetFieldSets(describeFields, 'tgt', 'Case');
    expect(described.ok && described.sets.creatable).toEqual(new Set(['Status']));
    expect(await settledTargetFieldSets(describeFields, 'tgt', 'Case')).toEqual({
      ok: false,
      error: refused,
    });
  });

  it('says which fields an update can set in the target, an unsaid flag reading as one it can', () => {
    const sets = targetFieldSetsOf(
      [
        {
          name: 'ParentId',
          queryable: true,
          createable: true,
          isReference: true,
          updateable: false,
        },
        {
          name: 'ContactId',
          queryable: true,
          createable: true,
          isReference: true,
          updateable: true,
        },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
      ],
      'Task',
    );

    expect(sets.updateable).toEqual(new Set(['ContactId', 'Subject']));
    expect(sets.creatable).toEqual(new Set(['ParentId', 'ContactId', 'Subject']));
  });

  it("keeps the target's describe whole, for what a simulation checks the rows against", () => {
    const described: FieldInfo[] = [
      { name: 'Subject', queryable: true, createable: true, isReference: false, length: 80 },
    ];

    expect(targetFieldSetsOf(described, 'Task').fields).toBe(described);
  });

  it('takes no value of a restricted picklist the target lists none of, and any of one it does not restrict', () => {
    const picklist = (name: string, restrictedPicklist: boolean) => ({
      name,
      type: 'picklist',
      queryable: true,
      createable: true,
      isReference: false,
      picklistValues: [],
      restrictedPicklist,
    });
    const { picklistValuesByField } = targetFieldSetsOf(
      [picklist('ValidatedFromAddress', true), picklist('Kind__c', false)],
      'EmailMessage',
    );

    expect(picklistValuesByField?.get('ValidatedFromAddress')).toEqual(new Set());
    expect(picklistValuesByField?.has('Kind__c')).toBe(false);
  });

  it('says which picklist fields of the target are restricted, required and dependent', async () => {
    const describeFields = vi.fn<ForgeExecutorDeps['describeFields']>().mockResolvedValue([
      { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
      {
        name: 'Status__c',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'picklist',
        picklistValues: ['Open', 'Closed'],
        restrictedPicklist: true,
        nillable: false,
      },
      {
        name: 'Reason__c',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'picklist',
        picklistValues: ['Late'],
        restrictedPicklist: true,
        controllerName: 'Status__c',
      },
    ]);

    const sets = await describeTargetFieldSets(describeFields, 'tgt', 'Order__c');

    expect(Object.fromEntries(sets.picklistFields)).toEqual({
      Status__c: {
        multi: false,
        restricted: true,
        required: true,
        listed: new Set(['Open', 'Closed']),
      },
      Reason__c: { multi: false, restricted: true, required: false, controllerName: 'Status__c' },
    });
  });

  it('returns a null picklist map when no restricted picklist exists', async () => {
    const describeFields = vi
      .fn<ForgeExecutorDeps['describeFields']>()
      .mockResolvedValue([{ name: 'Name', queryable: true, createable: true, isReference: false }]);
    const sets = await describeTargetFieldSets(describeFields, 'tgt', 'Account');
    expect(sets.picklistValuesByField).toBeNull();
  });

  it('propagates describe failures so the caller can fall back to source schema', async () => {
    const describeFields = vi
      .fn<ForgeExecutorDeps['describeFields']>()
      .mockRejectedValue(new Error('auth expired'));
    await expect(describeTargetFieldSets(describeFields, 'tgt', 'Account')).rejects.toThrow(
      'auth expired',
    );
  });
});

describe('intersect', () => {
  it('keeps only values present in both sets', () => {
    expect(intersect(new Set(['a', 'b', 'c']), new Set(['b', 'c', 'd']))).toEqual(
      new Set(['b', 'c']),
    );
  });
});

describe('lookups at objects no clone creates', () => {
  const ownerField: FieldInfo[] = [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    {
      name: 'OwnerId',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['User'],
    },
  ];

  it('drops OwnerId so the platform fills it in', () => {
    // A source-org User id written into a target org points at nobody. On a
    // real UAT → DEV run this is what made the second pass report "cycle FK
    // could not be resolved" and lose the record. Dropped, Salesforce sets the
    // owner to the running user — which is what seeding a sandbox wants.
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', OwnerId: '005SOURCEONLY' }],
        fieldInfos: ownerField,
        referenceFallback: 'nullify',
        creatableFields: new Set(['OwnerId']),
      }),
    );

    expect('OwnerId' in out.cleaned).toBe(false);
  });

  it('keeps it when the caller asked to carry ids across as they are', () => {
    // `keep` answers a different question — an FK whose target was in the
    // graph and was not cloned — and is meaningful when both orgs are one.
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', OwnerId: '005SOURCEONLY' }],
        fieldInfos: ownerField,
        referenceFallback: 'keep',
        creatableFields: new Set(['OwnerId']),
      }),
    );

    expect(out.cleaned.OwnerId).toBe('005SOURCEONLY');
  });

  it('leaves a lookup at an object a clone can create alone', () => {
    const [out] = cleanNodeRecords(
      makeInput({
        records: [{ Id: '003A', AccountId: '001SOURCE' }],
        fieldInfos: [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          {
            name: 'AccountId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Account'],
          },
        ],
        referenceFallback: 'keep',
        creatableFields: new Set(['AccountId']),
      }),
    );

    expect(out.cleaned.AccountId).toBe('001SOURCE');
  });

  it("owes a lookup at a managed package's object the run writes to the second pass, as one at any object it writes", () => {
    // A party naming a party of a later page: a clone of the whole org writes
    // the package's objects, and fills the lookup in once the other is in.
    const PARTY = 'vlocity_cmt__Party__c';
    const input = makeInput({
      objectApiName: PARTY,
      records: [{ Id: 'a0VA', ParentParty__c: 'a0VLATER' }],
      fieldInfos: [
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'ParentParty__c',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: [PARTY],
          nillable: true,
        },
      ],
      referenceFallback: 'keep',
      writtenObjects: new Set([PARTY]),
      creatableFields: new Set(['ParentParty__c']),
    });

    // Left out of every other copy by its namespace, the lookup goes as read.
    const [asRead] = cleanNodeRecords(input);
    expect(asRead.cleaned['ParentParty__c']).toBe('a0VLATER');
    expect(asRead.nullifiedFks).toEqual([]);

    const [owed] = cleanNodeRecords({
      ...input,
      neverCopied: (objectApiName) => objectApiName !== PARTY,
    });
    expect('ParentParty__c' in owed.cleaned).toBe(false);
    expect(owed.nullifiedFks.map((fk) => fk.field)).toEqual(['ParentParty__c']);
  });
});

describe('an owner the target holds inactive', () => {
  /*
   * A sandbox made from a production holds the production's users, its
   * inactive ones inactive: it refuses a record such a user owns, and every
   * record under it then fails for want of its parent.
   */
  const INACTIVE = '005000000000001AAA';
  const ACTIVE = '005000000000002AAA';
  const MAPPED_TO = '005000000000009AAA';
  const withOwner: FieldInfo[] = [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    { name: 'Name', queryable: true, createable: true, isReference: false },
    {
      name: 'OwnerId',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['Group', 'User'],
    },
    {
      name: 'Approver__c',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['User'],
    },
  ];
  const ownersInput = (overrides: Partial<CleanNodeRecordsInput> = {}): CleanNodeRecordsInput =>
    makeInput({
      objectApiName: 'Station__c',
      fieldInfos: withOwner,
      referenceFallback: 'keep',
      creatableFields: new Set(['Name', 'OwnerId', 'Approver__c']),
      inactiveOwners: new Set([INACTIVE]),
      ...overrides,
    });

  it('sends a row without the key of an owner the target holds inactive, and says whose, keeping an active one', () => {
    const [inactive, active] = cleanNodeRecords(
      ownersInput({
        records: [
          { Id: 'a01A', Name: 'North', OwnerId: INACTIVE },
          { Id: 'a01B', Name: 'South', OwnerId: ACTIVE },
        ],
      }),
    );

    // Left out, never sent empty: the target refuses an empty owner.
    expect('OwnerId' in inactive.cleaned).toBe(false);
    expect(inactive.cleaned).toEqual({ Name: 'North' });
    expect(inactive.ownerInactive).toBe(INACTIVE);
    expect(inactive).not.toHaveProperty('lookupsNotCarried');
    expect(inactive.nullifiedFks).toEqual([]);
    expect(active.cleaned).toEqual({ Name: 'South', OwnerId: ACTIVE });
    expect(active).not.toHaveProperty('ownerInactive');
  });

  it('gives a mapped owner the user it is mapped to, whatever the target holds of the source one', () => {
    const [out] = cleanNodeRecords(
      ownersInput({
        records: [{ Id: 'a01A', Name: 'North', OwnerId: INACTIVE }],
        ownerMappings: { [INACTIVE]: MAPPED_TO },
      }),
    );

    expect(out.cleaned).toEqual({ Name: 'North', OwnerId: MAPPED_TO });
    expect(out).not.toHaveProperty('ownerInactive');
  });

  it('keeps a lookup at a user other than the owner naming the same user', () => {
    const [out] = cleanNodeRecords(
      ownersInput({
        records: [{ Id: 'a01A', Name: 'North', OwnerId: INACTIVE, Approver__c: INACTIVE }],
      }),
    );

    expect(out.cleaned).toEqual({ Name: 'North', Approver__c: INACTIVE });
    expect(out.ownerInactive).toBe(INACTIVE);
  });

  it('leaves a run that nullifies as it was: the owner never goes, and none is said inactive', () => {
    const [out] = cleanNodeRecords(
      ownersInput({
        records: [{ Id: 'a01A', Name: 'North', OwnerId: INACTIVE }],
        referenceFallback: 'nullify',
      }),
    );

    expect(out.cleaned).toEqual({ Name: 'North' });
    expect(out).not.toHaveProperty('ownerInactive');
  });

  it('does nothing where the owner is not createable: the detail side of a master-detail', () => {
    const [out] = cleanNodeRecords(
      ownersInput({
        records: [{ Id: 'a01A', Name: 'North', OwnerId: INACTIVE }],
        creatableFields: new Set(['Name', 'Approver__c']),
      }),
    );

    expect(out.cleaned).toEqual({ Name: 'North' });
    expect(out).not.toHaveProperty('ownerInactive');
  });

  it('says an owner the target lacks as one it lacks, not as one it holds inactive', () => {
    const [out] = cleanNodeRecords(
      ownersInput({
        records: [{ Id: 'a01A', Name: 'North', OwnerId: INACTIVE }],
        targetLacks: new Set([INACTIVE]),
      }),
    );

    expect(out.cleaned).toEqual({ Name: 'North' });
    expect(out.lookupsNotCarried).toEqual(['OwnerId']);
    expect(out).not.toHaveProperty('ownerInactive');
  });
});
