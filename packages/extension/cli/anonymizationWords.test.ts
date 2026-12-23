import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anonymizationOfPlan,
  anonymizationWords,
  copiedFieldsLines,
  personalDataWords,
  personalFieldsCopiedOf,
} from './anonymizationWords';
import { RELAYED_BY_VARIABLE } from './scriptRunner';

/** A node of a graph, its personal fields all anonymized unless `anonymizeFields` says fewer. */
const node = (objectApiName: string, piiFields: string[], anonymizeFields = piiFields) => ({
  objectApiName,
  included: true,
  piiFields,
  anonymizeFields,
});

const FIELDS: Record<string, Array<{ name: string; type: string }>> = {
  Account: [
    { name: 'Name', type: 'string' },
    { name: 'Phone', type: 'phone' },
    { name: 'BillingCity', type: 'string' },
    { name: 'Description', type: 'textarea' },
    { name: 'Website', type: 'url' },
  ],
  Contact: [
    { name: 'LastName', type: 'string' },
    { name: 'Email', type: 'email' },
  ],
};
const fieldsOf = async (object: string) => FIELDS[object] ?? [];

const STANDARD = { anonymizationMode: 'standard', fieldExclusions: {} } as const;
const EVERYTHING = { anonymizationMode: 'everything', fieldExclusions: {} } as const;

afterEach(() => vi.unstubAllEnvs());

describe('anonymizationWords', () => {
  it('says what a standard run replaces and leaves, and what replaces the rest, as its reader gives it', () => {
    expect(anonymizationWords('standard', 'anonymizeEverything: true')).toBe(
      'Replaced: the first and last names of people, email addresses, phone numbers, birthdates, ' +
        'the street of a mailing or billing address, and the fields the source org classifies as ' +
        'personal. Copied as they are: company names, the name of an assistant, the rest of the ' +
        'addresses, and texts such as a description or a comment, with the names, emails and ' +
        'phone numbers typed in them. anonymizeEverything: true replaces those too.',
    );
  });

  it('offers nothing more to a run that replaces everything, says what stays and has the texts read', () => {
    expect(anonymizationWords('everything', 'anonymizeEverything: true')).toBe(
      'Replaced: the names of people and companies, email addresses, phone numbers, birthdates, ' +
        'standard addresses, the fields the source org classifies as personal, and, in the ' +
        "texts, the email addresses, the phone numbers and the record's own names. Copied as " +
        'they are: websites, custom address fields, and names typed in a text unless they are ' +
        "the record's own: a contact's name in a case stays. Read the texts before you share " +
        'the copy.',
    );
  });
});

describe('personalFieldsCopiedOf', () => {
  const graph = { nodes: [node('Account', ['Phone']), node('Contact', ['Email', 'LastName'])] };

  it('names, per object, what the mode everything would replace besides, and no object with none', async () => {
    expect(await personalFieldsCopiedOf(graph, fieldsOf, STANDARD)).toEqual({
      Account: ['BillingCity', 'Description', 'Name'],
    });
  });

  it('names none of a run in the mode everything, whose nodes hold them all', async () => {
    const all = {
      nodes: [node('Account', ['Phone', 'Name', 'BillingCity', 'Description'])],
    };
    expect(await personalFieldsCopiedOf(all, fieldsOf, EVERYTHING)).toEqual({});
  });

  it('names a personal field its reader took out of the selection, in either mode', async () => {
    const unticked = { nodes: [node('Contact', ['Email', 'LastName'], ['Email'])] };
    expect(await personalFieldsCopiedOf(unticked, fieldsOf, STANDARD)).toEqual({
      Contact: ['LastName'],
    });
    expect(await personalFieldsCopiedOf(unticked, fieldsOf, EVERYTHING)).toEqual({
      Contact: ['LastName'],
    });
  });

  it('leaves out an object the run does not write, a field it does not copy and one the org classifies', async () => {
    const some = {
      nodes: [
        { ...node('Contact', [], []), included: false },
        node('Account', ['Phone', 'Description']),
      ],
    };
    expect(
      await personalFieldsCopiedOf(some, fieldsOf, {
        ...STANDARD,
        fieldExclusions: { Account: ['name'] },
      }),
    ).toEqual({ Account: ['BillingCity'] });
  });
});

describe('copiedFieldsLines', () => {
  const copied = { Contact: ['Description'], Account: ['BillingCity', 'Name'] };

  it('counts them per object, the most first, and names the flag that replaces them too', () => {
    expect(copiedFieldsLines({ mode: 'standard', copied }, { source: 'SRC' })).toEqual([
      'copies 3 field(s) of 2 object(s) that may hold personal data as SRC holds them: Account 2, ' +
        'Contact 1 (--json names each); --anonymize-everything replaces them too',
    ]);
  });

  it('names no flag where a template chose the fields, nor one its reader cannot give', () => {
    const [chosen] = copiedFieldsLines(
      { mode: 'standard', copied },
      { source: 'SRC', anonymizeFields: [] },
    );
    expect(chosen).toMatch(/\(--json names each\)$/);

    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');
    const [relayed] = copiedFieldsLines({ mode: 'standard', copied }, { source: 'SRC' });
    expect(relayed).toContain("this script's own --anonymize-everything replaces them too");
  });

  it('says nothing when none is copied', () => {
    expect(copiedFieldsLines({ mode: 'standard', copied: {} }, { source: 'SRC' })).toEqual([]);
  });
});

describe('personalDataWords', () => {
  const copied = { Account: ['BillingCity', 'Name'], Contact: ['Description'] };

  it('says of a standard run what it replaces of people, and how much it copies as it is', () => {
    expect(personalDataWords([], { mode: 'standard', copied })).toBe(
      'names, emails and phone numbers of people anonymized; 3 field(s) of 2 object(s) copied as ' +
        'they are: company names, the name of an assistant, the rest of the addresses, and texts ' +
        'such as a description or a comment, with the names, emails and phone numbers typed in them',
    );
    expect(personalDataWords([], { mode: 'standard', copied: {} })).toBe(
      'no personal field copied as it is',
    );
  });

  it('promises every personal field of the mode everything alone, less those taken out of it', () => {
    expect(personalDataWords([], { mode: 'everything', copied: {} })).toBe(
      'every personal field anonymized, company names, addresses and texts among them; a name ' +
        "typed in a text stays unless it is the record's own",
    );
    expect(personalDataWords([], { mode: 'everything', copied: { Contact: ['Email'] } })).toContain(
      'but for 1 field(s) of 1 object(s) left out of the selection',
    );
  });

  it('counts the personal fields of a run that anonymizes none', () => {
    expect(personalDataWords([{ fields: ['Email', 'Phone'] }], undefined)).toBe(
      '2 personal field(s) of 1 object(s) copied as they are',
    );
  });
});

describe('anonymizationOfPlan', () => {
  it('keeps the objects the run writes rows of alone', () => {
    const copied = { Account: ['Name'], Contact: ['Description'] };
    expect(
      anonymizationOfPlan({ mode: 'standard', copied }, [
        { objectApiName: 'Account', rows: 3 },
        { objectApiName: 'Contact', rows: 0 },
      ]),
    ).toEqual({ mode: 'standard', copied: { Account: ['Name'] } });
    expect(anonymizationOfPlan(undefined, [])).toBeUndefined();
  });
});
