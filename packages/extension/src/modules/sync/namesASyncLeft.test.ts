import { describe, expect, it } from 'vitest';

import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import type { SourceOrg } from '../forge/RunVerifier.js';
import { NamesASyncLeft, type RecordOfTheRun } from './namesASyncLeft.js';

type Row = Record<string, unknown>;

const ISAURE = '003000000000001AAA';
const ROSE = '003000000000002AAA';
const MARK = '003000000000003AAA';
const EMAIL = '02s000000000001AAA';

const reference = (name: string, ...referenceTo: string[]) => ({
  name,
  type: 'reference',
  referenceTo,
});
const DESCRIBED: Record<string, { fields: Array<Record<string, unknown>> }> = {
  EmailMessage: {
    fields: [
      { name: 'Id' },
      { name: 'HtmlBody', type: 'textarea' },
      reference('Met__c', 'Contact'),
    ],
  },
  Contact: { fields: [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }] },
};
const CONTACTS: Row[] = [
  { Id: ISAURE, FirstName: 'Isaure', LastName: 'Quillfeather' },
  { Id: ROSE, FirstName: 'Rose', LastName: 'Ferrancourt' },
  { Id: MARK, FirstName: 'Mark', LastName: 'Stone' },
];

/** A source of the two contacts, or one that gives none of them. */
function sourceOf(refuses = false): SourceOrg & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    describe: async (name) => DESCRIBED[name] ?? { fields: [] },
    query: async (soql) => {
      asked.push(soql);
      if (refuses && / FROM Contact /.test(soql)) {
        throw Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' });
      }
      const parsed = parseSoql(soql);
      const records = selectFrom(parsed.object === 'Contact' ? CONTACTS : [], parsed);
      return { totalSize: records.length, records };
    },
  };
}

const BODY = '<p>Bonjour Isaure Quillfeather,</p><p>Rose pâle, à demain.</p>';

/** What a run that wrote `now` over `was` in the body of an email about `who` is said to have left. */
async function leftIn(
  now: string,
  {
    was = BODY,
    who = ISAURE,
    source = sourceOf(),
    anonymized = {} as Record<string, string[]>,
  } = {},
) {
  const names = new NamesASyncLeft(source, { EmailMessage: ['HtmlBody'], ...anonymized });
  const record: RecordOfTheRun = {
    read: { Id: EMAIL, HtmlBody: was, Met__c: who },
    sent: { HtmlBody: was },
    now: { Id: '02s000000000009AAA', HtmlBody: now },
  };
  const said = await names.leftIn(
    {
      objectApiName: 'EmailMessage',
      described: DESCRIBED.EmailMessage,
      anonymized: ['HtmlBody'],
      texts: ['HtmlBody'],
    },
    [record],
  );
  return { ...said, ...names.notRead() };
}

describe('NamesASyncLeft', () => {
  it.each([
    ['whole', 'Isaure Quillfeather'],
    ['its first name before a made-up last one', 'Isaure Perrin'],
    ['its last name after a made-up first one', 'Xavier Quillfeather'],
    ['its first name alone', 'Isaure'],
  ])('counts the name of whom a record points at, %s', async (_, name) => {
    expect(await leftIn(BODY.replace('Isaure Quillfeather', name))).toEqual({
      namesLeft: [{ field: 'HtmlBody', records: 1 }],
    });
  });

  it('counts a name its field cut at the very end of a text as long as it', async () => {
    const was = 'Relance du devis de Rose Ferrancou';
    const names = async (now: string, length: number) => {
      const read = new NamesASyncLeft(sourceOf(), { EmailMessage: ['HtmlBody'] });
      const fields = DESCRIBED.EmailMessage.fields.map((field) => ({ ...field, length }));
      return read.leftIn(
        {
          objectApiName: 'EmailMessage',
          described: { fields },
          anonymized: ['HtmlBody'],
          texts: ['HtmlBody'],
        },
        [
          {
            read: { Id: EMAIL, HtmlBody: was, Met__c: ROSE },
            sent: { HtmlBody: was },
            now: { Id: '02s000000000009AAA', HtmlBody: now },
          },
        ],
      );
    };
    const left = { namesLeft: [{ field: 'HtmlBody', records: 1 }] };
    expect(await names('Relance du devis de Xavier Ferrancou', was.length)).toEqual(left);
    expect(await names('Relance du devis de Xavier Perrin', was.length)).toEqual({});
  });

  it('finds nothing in a text whose names were replaced, a word of the sentence left', async () => {
    expect(await leftIn(BODY.replace('Isaure Quillfeather', 'Xavier Perrin'))).toEqual({});
    const was = 'Rose pâle pour Rose Ferrancourt';
    expect(await leftIn('Rose pâle pour Xavier Perrin', { was, who: ROSE })).toEqual({});
  });

  it('lists the words that may be a name to read again', async () => {
    const names = new NamesASyncLeft(sourceOf(), { EmailMessage: ['HtmlBody'] });
    const of = (n: number, who: string, was: string, now: string): RecordOfTheRun => ({
      read: { Id: `02s00000000000${n}AAA`, HtmlBody: was, Met__c: who },
      sent: { HtmlBody: was },
      now: { HtmlBody: now },
    });
    const words = 'please mark stone as delivered';
    expect(
      await names.leftIn(
        {
          objectApiName: 'EmailMessage',
          described: DESCRIBED.EmailMessage,
          anonymized: ['HtmlBody'],
          texts: ['HtmlBody'],
        },
        [of(1, MARK, 'Bonjour Mark Stone', 'Bonjour Xavier Perrin'), of(2, ISAURE, words, words)],
      ),
    ).toEqual({ namesToRead: [{ field: 'HtmlBody', records: 1 }] });
  });

  it('counts the name of the record itself, whose own it replaced', async () => {
    const names = new NamesASyncLeft(sourceOf(), {
      Contact: ['FirstName', 'LastName', 'Description'],
    });
    const texts = ['Description'];
    const anonymized = ['FirstName', 'LastName', 'Description'];
    const of = (Description: string): RecordOfTheRun => {
      const sent = {
        FirstName: 'Adèle',
        LastName: 'Boulanger',
        Description: 'Adèle Boulanger préfère le matin',
      };
      return {
        read: { Id: '003000000000008AAA', ...sent },
        sent,
        now: { FirstName: 'Xavier', LastName: 'Perrin', Description },
      };
    };
    const object = { objectApiName: 'Contact', described: DESCRIBED.Contact, anonymized, texts };
    expect(await names.leftIn(object, [of('Adèle Perrin préfère le matin')])).toEqual({
      namesLeft: [{ field: 'Description', records: 1 }],
    });
    expect(await names.leftIn(object, [of('Xavier Perrin préfère le matin')])).toEqual({});
  });

  it('counts the Name of a record that is someone, whose birthdate the run gave a constant', async () => {
    const described = {
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Name', type: 'string' },
        { name: 'Birthdate__c', type: 'date' },
        { name: 'Note__c', type: 'textarea' },
      ],
    };
    const of = (n: number, Name: string, made: string, Note__c: string): RecordOfTheRun => {
      const sent = { Name, Note__c };
      return {
        read: { Id: `a0100000000000${n}AAA`, Birthdate__c: '1984-02-09', ...sent },
        sent,
        now: { Name: made, Birthdate__c: '1970-01-01', Note__c },
      };
    };
    const records = [
      of(1, 'Paul Okafor', 'Robin Hale', ''),
      of(2, 'Jeanne Martinez', 'Avery Lane', 'With Paul Okafor.'),
    ];
    const anonymized = ['Name', 'Note__c'];
    const leftOf = (objectApiName: string) =>
      new NamesASyncLeft(sourceOf(), { [objectApiName]: anonymized }).leftIn(
        { objectApiName, described, anonymized, texts: ['Note__c'] },
        records,
      );
    expect(await leftOf('Patient__c')).toEqual({ namesLeft: [{ field: 'Note__c', records: 1 }] });
    expect(await leftOf('Pet__c')).toEqual({});
  });

  it('looks for no one of an object whose names the run left as read', async () => {
    const source = sourceOf();
    const said = await leftIn(BODY, { source, anonymized: { Contact: ['FirstName', 'Email'] } });
    expect(said).toEqual({});
    expect(source.asked.filter((soql) => / FROM Contact /.test(soql))).toEqual([]);
  });

  it('says whose name the source did not give', async () => {
    expect(await leftIn(BODY, { source: sourceOf(true) })).toEqual({
      peopleNotRead: [
        {
          objectApiName: 'Contact',
          code: 'INSUFFICIENT_ACCESS',
          people: 1,
          from: ['EmailMessage'],
        },
      ],
    });
  });

  it('asks nothing for an object with no text of its writing', async () => {
    const source = sourceOf();
    const names = new NamesASyncLeft(source, { Contact: ['LastName'] });
    const object = {
      objectApiName: 'Contact',
      described: DESCRIBED.Contact,
      anonymized: ['LastName'],
      texts: [],
    };
    expect(await names.leftIn(object, [{ read: {}, sent: {}, now: {} }])).toEqual({});
    expect(source.asked).toEqual([]);
  });
});
