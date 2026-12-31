import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  encryptedLeftOutLines,
  fieldsLeftEmptyNotes,
  leftOutEncrypted,
  lookupLeftEmptySchema,
  writtenAgainLines,
  writtenWithoutFieldsSchema,
} from './fieldsLeftEmpty.js';

/*
 * What the clone prints of these fields is read by its real run in
 * `sandforge-clone.fieldsNotWritten.test.ts`; here, what one run alone does
 * not show together.
 */

const MESSAGE = "; --json gives the org's message";

const refused = (field: string, refusedBy: string | undefined, rows: number, reason: string) => ({
  field,
  ...(refusedBy !== undefined ? { refusedBy } : {}),
  reason,
  rows,
});

describe('the fields a clone’s records went without, in lines', () => {
  it('counts the rows of a field once by what refused it, whatever the messages, and repeats none of them', () => {
    const writtenWithoutFields = writtenWithoutFieldsSchema.parse([
      {
        objectApiName: 'Account',
        rows: 8,
        fields: [
          refused('Kind__c', 'restricted-picklist', 2, 'bad value: Private one'),
          refused('Kind__c', 'restricted-picklist', 3, 'bad value: Private two'),
          refused('Kind__c', 'validation-rule', 1, 'Private rule'),
          refused('OwnerId', 'inactive-owner', 2, 'Private user [005000000000001AAA]'),
          refused('Email', 'invalid-email', 1, 'Private address'),
          // Of a clone before a picklist's refusal was told from a rule's.
          refused('Phone', undefined, 1, 'Private phone'),
        ],
      },
    ]);

    const notes = fieldsLeftEmptyNotes({ writtenWithoutFields }, false);

    expect(notes).toEqual([
      `Account: written without Kind__c on 5 rows: a restricted picklist refused its value${MESSAGE}`,
      `Account: written without Kind__c on 1 row: a validation rule refused it${MESSAGE}`,
      `Account: written without OwnerId on 2 rows: the target holds the owner it names inactive${MESSAGE}`,
      `Account: written without Email on 1 row: the target does not take its value as an email address${MESSAGE}`,
      `Account: written without Phone on 1 row: a validation rule refused it${MESSAGE}`,
    ]);
    expect(notes.join()).not.toMatch(/Private|005/);
  });

  it('tells a field that went in with the first value its record type takes, or of its list, from one left empty', () => {
    const writtenWithoutFields = writtenWithoutFieldsSchema.parse([
      {
        objectApiName: 'Account',
        rows: 6,
        fields: [
          {
            ...refused('Kind__c', 'restricted-picklist', 2, 'Private'),
            replacedWith: 'Low',
            firstOf: 'record-type',
          },
          {
            ...refused('Kind__c', 'restricted-picklist', 1, 'Private'),
            replacedWith: 'High',
            firstOf: 'record-type',
          },
          {
            ...refused('Kind__c', 'restricted-picklist', 1, 'Private'),
            replacedWith: 'Low',
            firstOf: 'list',
          },
          refused('Tier__c', 'restricted-picklist', 2, 'Private'),
        ],
      },
    ]);

    expect(fieldsLeftEmptyNotes({ writtenWithoutFields }, false)).toEqual([
      `Account: written with the first value its record type takes in Kind__c on 3 rows: a restricted picklist refused its value${MESSAGE}`,
      `Account: written with the first value of its list in Kind__c on 1 row: a restricted picklist refused its value${MESSAGE}`,
      `Account: written without Tier__c on 2 rows: a restricted picklist refused its value${MESSAGE}`,
    ]);
  });

  it('says in a clone’s summary each field a record was written again without, or with which value', () => {
    expect(writtenAgainLines([])).toEqual([]);
    expect(
      writtenAgainLines([
        {
          objectApiName: 'Account',
          rows: 3,
          fields: [
            { field: 'Kind__c', refusedBy: 'restricted-picklist', reason: 'bad', rows: 2 },
            {
              field: 'Tier__c',
              refusedBy: 'restricted-picklist',
              reason: 'bad',
              rows: 1,
              replacedWith: 'Low',
              firstOf: 'record-type',
            },
          ],
        },
      ]),
    ).toEqual([
      '',
      'written again without a field the target refused (1 object(s)):',
      '  Account.Kind__c  2 record(s) — a restricted picklist refused its value — bad',
      '  Account.Tier__c  1 record(s) — a restricted picklist refused its value — written with ' +
        '"Low", the first value its record type takes — bad',
    ]);
  });

  it('names a lookup once when a filter refused some of its rows as they went in, and others once every record was there', () => {
    const left = {
      writtenWithoutFields: writtenWithoutFieldsSchema.parse([
        {
          objectApiName: 'Account',
          rows: 1,
          fields: [refused('Partner__c', 'lookup-filter', 1, 'does not match')],
        },
      ]),
      // Every record whose lookup stayed empty: that one, and three after.
      lookupsLeftEmptyByFilter: z.array(lookupLeftEmptySchema).parse([
        { objectApiName: 'Account', field: 'Partner__c', records: 4, recordIds: [] },
        { objectApiName: 'Case', field: 'AssetId', records: 1, recordIds: [] },
      ]),
    };

    expect(fieldsLeftEmptyNotes(left, false)).toEqual([
      `Account: written without Partner__c on 4 rows: a lookup filter refused the record it names${MESSAGE}`,
      'Case: written without AssetId on 1 row: a lookup filter refused the record it names',
    ]);
  });

  it('names the fields that hold a file’s content, which a clone leaves empty, in the clone’s own words', () => {
    const left = {
      fileContentFieldsLeftOut: [
        { objectApiName: 'Attachment', fields: ['Body'] },
        { objectApiName: 'Contract__c', fields: ['Scan__c', 'Copy__c'] },
      ],
    };

    expect(fieldsLeftEmptyNotes(left, false)).toEqual([
      "Attachment: left empty, as they hold a file's content: Body",
      "Contract__c: left empty, as they hold a file's content: Scan__c, Copy__c",
    ]);
    expect(fieldsLeftEmptyNotes(left, true)[0]).toBe(
      "Attachment: would be left empty, as they hold a file's content: Body",
    );
  });

  it('names the encrypted fields read masked of a dry run as what a run would send without', () => {
    const encryptedFieldsLeftOut = [{ objectApiName: 'Contact', fields: ['SSN__c', 'Tax__c'] }];

    expect(fieldsLeftEmptyNotes({ encryptedFieldsLeftOut }, true)).toEqual([
      `Contact: would be sent without SSN__c, Tax__c: ${leftOutEncrypted(undefined)}`,
    ]);
    expect(fieldsLeftEmptyNotes({ encryptedFieldsLeftOut }, false)).toEqual([
      `Contact: sent without SSN__c, Tax__c: ${leftOutEncrypted(undefined)}`,
    ]);
  });

  it('says the source would not answer for its user, where it would not, and never that a permission lacks', () => {
    const encryptedFieldsLeftOut = [
      { objectApiName: 'Contact', fields: ['SSN__c'], encryptedUnread: 'ECONNRESET' },
    ];

    expect(fieldsLeftEmptyNotes({ encryptedFieldsLeftOut }, false)).toEqual([
      'Contact: sent without SSN__c: encrypted, never copied as masks: whether the user the ' +
        'source is read as has View Encrypted Data could not be read (ECONNRESET)',
    ]);
  });

  it('says nothing of a clone that left none', () => {
    expect(fieldsLeftEmptyNotes({}, false)).toEqual([]);
  });
});

describe('the encrypted fields left out, in lines', () => {
  it('say why once, then the fields of each object', () => {
    expect(
      encryptedLeftOutLines([
        { objectApiName: 'Contact', fields: ['SSN__c', 'Tax__c'] },
        { objectApiName: 'Lead', fields: ['SSN__c'] },
      ]),
    ).toEqual([
      `left out, ${leftOutEncrypted(undefined)} (2 object(s)):`,
      '  Contact  SSN__c, Tax__c',
      '  Lead  SSN__c',
    ]);
  });

  it('say nothing of a run that left none out', () => {
    expect(encryptedLeftOutLines(undefined)).toEqual([]);
    expect(encryptedLeftOutLines([])).toEqual([]);
  });
});
