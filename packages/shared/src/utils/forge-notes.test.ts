import { describe, expect, it } from 'vitest';
import { FORGE_LISTS, FORGE_SENTENCES, FORGE_WORDS_BEFORE_THE_ORGS } from './forge-notes.js';
import { runNoteWords } from './run-notes.js';

/** What a line of a clone's results is said by, or nothing for one left as it came. */
const said = (text: string): unknown => runNoteWords(text)?.words;

describe('the sentences of a clone', () => {
  it('tells why a row was held back, whatever the record it names met', () => {
    expect(
      said(
        'Not written: AccountId may not be left empty, and the Account it names is held back for ' +
          'Pricebook2, which the target org takes no insert of.',
      ),
    ).toEqual([
      {
        key: 'runNotes.forge.notWritten',
        params: {
          field: 'AccountId',
          why: [
            {
              key: 'runNotes.forge.held.heldFor',
              params: {
                parent: 'Account',
                why: [
                  { key: 'runNotes.forge.forWhat.noInsert', params: { excluded: 'Pricebook2' } },
                ],
              },
            },
          ],
        },
      },
    ]);
    expect(
      said(
        'Left aside, not written: Product2Id may not be left empty, and names a Product2 record ' +
          'outside the Product2 filter',
      ),
    ).toEqual([
      {
        key: 'runNotes.forge.leftAside',
        params: {
          field: 'Product2Id',
          parent: 'Product2',
          why: [{ key: 'runNotes.forge.aside.outsideTheFilter', params: { parent: 'Product2' } }],
        },
      },
    ]);
  });

  it('tells how many records of an object were left out, and what brings them', () => {
    expect(
      said(
        'At least 12 Account records under those cloned were left out: each names one of them in ' +
          'ParentId, and a clone does not go down a lookup of an object at itself. A query that ' +
          'chooses those Account records as well brings them, each under its parent.',
      ),
    ).toEqual([
      {
        key: 'runNotes.forge.leftOut.atLeastUnderItself',
        params: { count: 12, object: 'Account', field: 'ParentId' },
      },
      {
        key: 'runNotes.forge.leftOut.chooseThem',
        params: { count: 12, object: 'Account', field: 'ParentId' },
      },
    ]);
  });

  it('tells a sentence that ends on the org’s words before the shorter one it starts as', () => {
    const refusal = 'QUERY_TIMEOUT: Your query request was running for too long.';
    const start = 'Not looked up, so written as read: ';
    expect(
      said(`${start}a quote that syncs with its opportunity may hold a line twice. ${refusal}`),
    ).toEqual([{ key: 'runNotes.forge.quoteLinesUnread', params: { why: refusal } }]);
    expect(said(`${start}${refusal}`)).toEqual([
      { key: 'runNotes.forge.writtenAsRead', params: { why: refusal } },
    ]);
  });

  it('tells each name a line gives in quotes', () => {
    expect(
      said('No BusinessHours of the target org is named "EMEA, day", no name or "Night" either.'),
    ).toEqual([
      {
        key: 'runNotes.forge.reference.noneEither',
        params: {
          object: 'BusinessHours',
          quotes: [
            { key: 'runNotes.forge.reference.quoted', params: { quoted: 'EMEA, day' } },
            { key: 'runNotes.forge.reference.noName', params: {} },
            { key: 'runNotes.forge.reference.quoted', params: { quoted: 'Night' } },
          ],
        },
      },
    ]);
  });

  it('tells the lookup a record holds empty, and no refusal that ends as that line does', () => {
    expect(said('001000000000001AAA ParentId is empty')).toEqual([
      {
        key: 'runNotes.forge.lookup.isEmpty',
        params: { recordId: '001000000000001AAA', apiName: 'ParentId' },
      },
    ]);
    expect(said('Close Date is empty')).toBeUndefined();
    expect(said('FIELD_CUSTOM_VALIDATION_EXCEPTION: Reason is empty')).toBeUndefined();
  });

  it('gives every name it holds a hole of its own', () => {
    for (const { said: text } of [
      ...FORGE_SENTENCES,
      ...FORGE_WORDS_BEFORE_THE_ORGS,
      ...Object.values(FORGE_LISTS).flat(),
    ]) {
      const names = [...text.matchAll(/\{\{(\w+)/g)].map(([, name]) => name);
      const named = names.filter((name) => name !== '_');
      expect(new Set(named).size, text).toBe(named.length);
    }
  });
});
