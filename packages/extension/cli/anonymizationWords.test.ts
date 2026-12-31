import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anonymizedFieldsLine,
  anonymizedFieldsOf,
  anonymizationOfPlan,
  anonymizationWords,
  briefWords,
  cloneAnonymizationLines,
  cloneAnonymizationOf,
  copiedFieldsLines,
  fieldsNotListedLines,
  fieldsSetAsideLine,
  personalDataWords,
  optOutsCopiedOf,
  personalFieldsCopiedOf,
  replayMaskingWords,
} from './anonymizationWords';
import { RELAYED_BY_VARIABLE } from './scriptRunner';
import { PIIDetector } from '../src/core/precheck/PIIDetector.js';
import { replayMaskingOf } from '../src/modules/checkpoint/replay/replayMasking.js';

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
  it('says what a standard run replaces and leaves, and what replaces more, as its reader gives it', () => {
    expect(anonymizationWords('standard', 'anonymizeEverything: true')).toBe(
      "Replaced in the fields SandForge recognizes: people's first and last names, emails, phone " +
        "numbers, birthdates, a mailing or billing street, any field named Street (a lead's, a work " +
        "order's) and what the source org classifies as personal. Copied as they are: account and " +
        'company names, ' +
        'their websites, ticker symbols and D-U-N-S numbers, the name of an ' +
        "assistant, of an email's sender or on a quote, a name in a field such as Spouse_Name__c, " +
        'the Name of a custom object, the rest of the addresses, a birthdate in a field such as Born_On__c, the words typed in a ' +
        'phone field, such as "see Mrs Martin", a phone or an identity number in most Number ' +
        'fields, Mobile__c among them, every text whatever it holds, and any field SandForge does not recognize. anonymizeEverything: true replaces most of those too.',
    );
  });

  it('offers nothing more to a run in the mode everything, says what stays and has the texts read', () => {
    expect(anonymizationWords('everything', 'anonymizeEverything: true')).toBe(
      'Replaced in the fields SandForge recognizes: the names of people and accounts, the Name ' +
        'of a custom object whose own fields say its records are people, emails, phone numbers, the words typed in a phone field, birthdates, addresses, websites, a ' +
        'phone, a social security, a passport, a card or a bank account number held in a Number ' +
        'field, what the source org classifies as personal, and, ' +
        'in texts, emails, phone numbers, the social security, identity, passport, card and bank ' +
        'account numbers that a word names or their check digits prove, ' +
        "the IP addresses of the long ones, the record's own " +
        'names, the full names of the other people the run copies or its records point at and the ' +
        'company the record is tied to. ' +
        'Copied as they are: in a text, the first or last name alone of someone the record is not ' +
        'about (but for a last name after a title such as Mrs), the name of ' +
        "someone whose record the run does not read, a user's among them where it keeps the same " +
        'owners, a postal address, ' +
        'a date and most links; in a one-line text, an IP address and a phone number written as ' +
        'digits in a row; ' +
        'an External ID or a unique field no rule names, named when personal data is found in it; ' +
        'and any field SandForge does not recognize. ' +
        'Read the texts before you share the copy.',
    );
  });

  it('says the same in brief of a clone nobody asked more of, and promises all of it in no mode', () => {
    expect(briefWords('anonymizeEverything: true')).toBe(
      "People's names, emails, phone numbers and birthdates are replaced in the fields SandForge " +
        'recognizes; account names, most of each address and every text are copied as they are. ' +
        'anonymizeEverything: true replaces most of those too, never all.',
    );
    for (const words of [
      briefWords('--anonymize-everything'),
      anonymizationWords('standard'),
      anonymizationWords('everything'),
    ]) {
      expect(words).not.toMatch(/(?:every|all|no) personal|birthdates[^.]*\bnone\b/i);
    }
  });
});

describe('personalFieldsCopiedOf', () => {
  const graph = { nodes: [node('Account', ['Phone']), node('Contact', ['Email', 'LastName'])] };

  it('names, per object, what the mode everything would replace besides, and no object with none', async () => {
    expect(await personalFieldsCopiedOf(graph, fieldsOf, STANDARD)).toEqual({
      Account: ['Name', 'BillingCity', 'Description', 'Website'],
    });
  });

  it('names a checkbox the org classifies, which the mode everything unticks, and neither an opt-out nor a time', async () => {
    const said = {
      objectApiName: 'Contact',
      classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
    };
    const classification = {
      copied: [
        { ...said, fieldApiName: 'Flag_3__c', kind: 'checkbox' as const },
        { ...said, fieldApiName: 'Survey_Opt_Out__c', kind: 'optOut' as const },
        { ...said, fieldApiName: 'Rounds_At__c', kind: 'time' as const },
      ],
    };
    const read = { nodes: [node('Contact', ['Email', 'LastName'])], classification };
    expect(await personalFieldsCopiedOf(read, fieldsOf, STANDARD)).toEqual({
      Contact: ['Flag_3__c'],
    });
  });

  it('names none of a run in the mode everything, whose nodes hold them all', async () => {
    const all = {
      nodes: [node('Account', ['Phone', 'Name', 'BillingCity', 'Description', 'Website'])],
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
    ).toEqual({ Account: ['BillingCity', 'Website'] });
  });
});

describe('the checkboxes that say what a person chose, which a clone copies in either mode', () => {
  const chosen = (fieldApiName: string, objectApiName = 'Contact') => ({
    objectApiName,
    fieldApiName,
    classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
    kind: 'optOut' as const,
  });
  /** Contacts with one its name gives and two the org classifies, of which one is named by both. */
  const graph = {
    nodes: [
      {
        ...node('Contact', ['Email', 'LastName']),
        optOuts: ['Religion_Opt_Out__c', 'Refus_Contact__c'],
      },
      { ...node('Lead', []), included: false, optOuts: ['Religion_Opt_Out__c'] },
    ],
    classification: { copied: [chosen('Refus_Contact__c'), chosen('Marketing_Consent__c')] },
  };

  it('names them per object, but for one the run leaves out of its rows and an object it does not write', () => {
    expect(optOutsCopiedOf(graph, STANDARD)).toEqual({
      Contact: ['Marketing_Consent__c', 'Refus_Contact__c', 'Religion_Opt_Out__c'],
    });
    expect(
      optOutsCopiedOf(graph, { fieldExclusions: { Contact: ['religion_opt_out__c'] } }),
    ).toEqual({ Contact: ['Marketing_Consent__c', 'Refus_Contact__c'] });
  });

  it('are said of a clone in either mode, and in a line of their own but for those the classification named', async () => {
    for (const run of [STANDARD, EVERYTHING]) {
      const said = await cloneAnonymizationOf(graph, fieldsOf, run);
      expect(said.optOuts).toEqual(optOutsCopiedOf(graph, run));
      expect(cloneAnonymizationLines(graph, said, { source: 'SRC' }).at(-1)).toBe(
        'left as it is: Contact.Religion_Opt_Out__c, which says what the person chose (an ' +
          'opt-out, a refusal or a consent): unticked, the record would say they chose otherwise',
      );
      expect(personalDataWords([], said)).toContain(
        '3 checkbox(es) that say what a person chose, ',
      );
    }
  });

  it('are not mentioned of a clone that copies none', async () => {
    const none = { nodes: [node('Contact', ['Email', 'LastName'])] };
    const said = await cloneAnonymizationOf(none, fieldsOf, EVERYTHING);
    expect(said).toEqual({ mode: 'everything', copied: {} });
    expect(cloneAnonymizationLines(none, said, { source: 'SRC' })).toEqual([]);
  });
});

describe('the objects whose Name a clone replaces as a person’s', () => {
  const people = (objectApiName: string, over = {}) => ({
    ...node(objectApiName, ['Name', 'DOB__c']),
    anonymizeFields: ['Name', 'DOB__c'],
    piiFieldFacts: { Name: { type: 'string', ofItsPeople: true as const } },
    ...over,
  });
  const graph = {
    nodes: [
      people('Patient__c'),
      people('Membre__c'),
      people('Student__c', { included: false }),
      people('Invoice__c', { piiFieldFacts: { Name: { type: 'string' } } }),
    ],
  };

  it('are named, those it writes alone, in a line of their own', async () => {
    const said = await cloneAnonymizationOf(graph, fieldsOf, EVERYTHING);
    expect(said.personObjects).toEqual(['Membre__c', 'Patient__c']);
    expect(cloneAnonymizationLines(graph, said, { source: 'SRC' }).at(-1)).toBe(
      "replaced as people's names: Membre__c.Name, Patient__c.Name, since each object has a first " +
        'or last name, a birthdate or a personal email or phone, so its records are treated ' +
        'as people; a number typed there is replaced too',
    );
    expect(
      anonymizationOfPlan(said, [
        { objectApiName: 'Patient__c', rows: 3 },
        { objectApiName: 'Membre__c', rows: 0 },
      ])?.personObjects,
    ).toEqual(['Patient__c']);
  });
});

describe('copiedFieldsLines', () => {
  const copied = { Contact: ['Description'], Account: ['BillingCity', 'Name'] };

  it('counts them per object, the most first, and names the flag that replaces them too', () => {
    expect(copiedFieldsLines({ mode: 'standard', copied }, { source: 'SRC' })).toEqual([
      'copies as SRC holds them 3 field(s) of 2 object(s) it recognizes as personal: Account 2, ' +
        'Contact 1 (--json names each); --anonymize-everything replaces them too',
    ]);
  });

  it('names no flag in the mode that is that flag, nor one its reader cannot give', () => {
    const [everything] = copiedFieldsLines({ mode: 'everything', copied }, { source: 'SRC' });
    expect(everything).toMatch(/\(--json names each\)$/);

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

  it('says of a standard run what it replaces of people, how much it recognizes and copies, and what it does not name', () => {
    expect(personalDataWords([], { mode: 'standard', copied })).toBe(
      "people's names, emails and phone numbers anonymized in the fields SandForge recognizes; " +
        'copied as they are: 3 field(s) of 2 object(s) such as account names, addresses and long ' +
        'texts, every text of one line, and any field SandForge does not recognize',
    );
    // None it recognizes: the answer still says what it copies.
    expect(personalDataWords([], { mode: 'standard', copied: {} })).toBe(
      "people's names, emails and phone numbers anonymized in the fields SandForge recognizes; " +
        'copied as they are: every text of one line, and any field SandForge does not recognize',
    );
  });

  it('promises of the mode everything what SandForge recognizes, less those taken out of it, and says what stays', () => {
    const left =
      '; copied as they are: in a text, the first or last name alone of someone the record is ' +
      'not about (but for a last name after a title such as Mrs) and the name of someone whose record the clone does not read, and any field SandForge does not recognize';
    expect(personalDataWords([], { mode: 'everything', copied: {} })).toBe(
      'names, emails, phone numbers, addresses and texts anonymized in the fields SandForge ' +
        `recognizes${left}`,
    );
    expect(personalDataWords([], { mode: 'everything', copied: { Contact: ['Email'] } })).toBe(
      'names, emails, phone numbers, addresses and texts anonymized in the fields SandForge ' +
        `recognizes, but for 1 field(s) of 1 object(s) left out of the selection${left}`,
    );
  });

  it('counts the personal fields of a run that anonymizes none, and says of none recognized that all is copied', () => {
    expect(personalDataWords([{ fields: ['Email', 'Phone'] }], undefined)).toBe(
      '2 personal field(s) of 1 object(s) copied as they are',
    );
    expect(personalDataWords([], undefined)).toBe(
      'every field copied as it is, none recognized as personal',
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
    const optOuts = { Account: ['Refus_Contact__c'], Contact: ['Religion_Opt_Out__c'] };
    expect(
      anonymizationOfPlan({ mode: 'everything', copied: {}, optOuts }, [
        { objectApiName: 'Account', rows: 3 },
      ]),
    ).toEqual({
      mode: 'everything',
      copied: {},
      optOuts: { Account: ['Refus_Contact__c'] },
    });
    expect(anonymizationOfPlan(undefined, [])).toBeUndefined();
  });
});

describe('the fields a clone anonymizes', () => {
  it('are named by object the clone writes, and counted, the most first', () => {
    const node = (objectApiName: string, anonymizeFields: string[], included = true) => ({
      objectApiName,
      anonymizeFields,
      included,
    });
    const nodes = [
      node('Account', ['Phone']),
      node('Contact', ['LastName', 'Email', 'Email']),
      node('Case', []),
      node('Lead', ['Email'], false),
    ] as unknown as Parameters<typeof anonymizedFieldsOf>[0]['nodes'];
    const fields = anonymizedFieldsOf({ nodes });

    expect(fields).toEqual({ Account: ['Phone'], Contact: ['Email', 'LastName'] });
    expect(anonymizedFieldsLine(fields)).toBe(
      'anonymizes 3 field(s) of 2 object(s) it writes: Contact 2, Account 1 (--json names each)',
    );
    expect(anonymizedFieldsLine({})).toContain('anonymizes no field');
  });
});

describe('the lists of a template a clone sets aside', () => {
  const aside = {
    template: 'Accounts',
    fields: [
      { objectApiName: 'Account', fieldNames: ['Phone'] },
      { objectApiName: 'Contact', fieldNames: ['Email', 'LastName'] },
    ],
    askedBy: [],
  };

  it('are said with what would have them apply, all of it, and with nothing where the template asks for everything', () => {
    const said =
      '  fields to anonymize: the list the template "Accounts" holds for Account, Contact is set ' +
      'aside, everything being asked for: the run anonymizes there what SandForge recognizes as ' +
      'personal.';

    expect(fieldsSetAsideLine(aside)).toBe(said);
    const askedBy = ['--anonymize-everything', 'SANDFORGE_ANONYMIZATION=everything'];
    expect(fieldsSetAsideLine({ ...aside, askedBy })).toBe(
      `${said} Without --anonymize-everything and SANDFORGE_ANONYMIZATION=everything, that list applies.`,
    );
  });

  it('are told apart from what the clone anonymizes, by object, and not where they named it all', () => {
    const anonymized = {
      Account: ['Description', 'Name', 'Phone'],
      Contact: ['Email', 'LastName'],
      Lead: ['Email'],
    };

    expect(fieldsNotListedLines(aside, anonymized)).toEqual([
      'among them, those the template "Accounts" does not list:',
      '  Account: Description, Name',
    ]);
    expect(fieldsNotListedLines(aside, { Contact: ['Email'] })).toEqual([]);
  });

  it('are said to name none when they do, once', () => {
    const none = {
      ...aside,
      fields: [{ objectApiName: 'Account', fieldNames: [] }],
      namesNone: true as const,
      askedBy: ['--anonymize-everything'],
    };

    expect(fieldsSetAsideLine(none)).toBe(
      '  fields to anonymize: the template "Accounts" lists on Account no field SandForge ' +
        'recognizes as personal: its lists are set aside, and the run anonymizes there those it ' +
        'recognizes.',
    );
    expect(fieldsNotListedLines(none, { Account: ['Name'] })).toEqual([]);
    expect(fieldsNotListedLines(undefined, { Account: ['Name'] })).toEqual([]);
  });
});

describe('replayMaskingWords', () => {
  it('says what a clone in the mode says, but that the long texts are redacted in the mode standard too', () => {
    expect(replayMaskingWords('standard')).toBe(
      `${anonymizationWords('standard').replace('every text whatever it holds', 'every text of one line')} ` +
        'The long texts are redacted.',
    );
    expect(replayMaskingWords('standard')).not.toContain('every text whatever it holds');
    expect(replayMaskingWords('everything')).toBe(anonymizationWords('everything'));
  });

  it('says so as a replay masks: the long text in either mode, the subject read in everything alone', () => {
    const written = [
      { name: 'Subject', type: 'string', createable: true },
      { name: 'Description', type: 'textarea', createable: true },
    ];
    for (const mode of ['standard', 'everything'] as const) {
      const masked = replayMaskingOf('Case', written, new Map(), mode, new PIIDetector());
      expect(masked.redacted, mode).toEqual(['Description']);
      expect(
        masked.fields.map((field) => field.name),
        mode,
      ).not.toContain('Subject');
      expect(
        masked.texts.map((field) => field.name),
        mode,
      ).toEqual(mode === 'everything' ? ['Subject'] : []);
    }
  });
});
