import { createHash } from 'node:crypto';

import { describe, it, expect } from 'vitest';
import type { MaskingVerification } from '@sandforge/shared';

import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { KeptPeople } from './keptPeople.js';
import {
  MASKING_ATTESTATION_VERSION,
  attestationJson,
  attestationMarkdown,
  attestationOf,
  cannotSeeWords,
  markdownCell,
  type MaskingAttestation,
  verdictWordsOf,
} from './maskingAttestation.js';
import { verifyMasking, type MaskingToVerify, type VerifyReads } from './maskingVerification.js';

const ID_1 = '003000000000001AAA';
const ID_2 = '003000000000002AAA';
/** A record a run left as it was, its snapshot holding no copy of it. */
const LEFT_OUT = '003000000000009AAA';

/** What a masking kept of two contacts: the values the attestation must never hold. */
const KEPT = [
  { Id: ID_1, FirstName: 'Jeanne', LastName: 'Martinez', Email: 'jeanne.m@corp-sample.test' },
  { Id: ID_2, FirstName: 'Paul', LastName: 'Okafor', Email: 'p.okafor@corp-sample.test' },
];

/** The org after a masking that left one address, and copied another into a description. */
const NOW: Record<string, Record<string, unknown>> = {
  [ID_1]: {
    Id: ID_1,
    FirstName: 'Avery',
    LastName: 'Lane',
    Email: 'jeanne.m@corp-sample.test',
    Description: null,
  },
  [ID_2]: {
    Id: ID_2,
    FirstName: 'Robin',
    LastName: 'Hale',
    Email: 'robin.hale@example.invalid',
    Description: 'Wrote from p.okafor@corp-sample.test, signed Paul Okafor.',
  },
};

const READS: VerifyReads = {
  describe: async () => ({
    fields: [
      { name: 'Id', type: 'id' },
      { name: 'FirstName', type: 'string' },
      { name: 'LastName', type: 'string' },
      { name: 'Email', type: 'email' },
      { name: 'Description', type: 'textarea' },
    ],
  }),
  query: async (statement) => {
    const columns = /^SELECT (.+) FROM/.exec(statement)![1]!.split(', ');
    const ids = [...statement.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    const records = ids.map((id) =>
      Object.fromEntries(columns.map((c) => [c, NOW[id]?.[c] ?? null])),
    );
    return { totalSize: records.length, records };
  },
  kept: async () => ({
    async *[Symbol.asyncIterator]() {
      yield KEPT;
    },
  }),
};

/** The same org after a masking that left nothing. */
const CLEAN_READS: VerifyReads = {
  ...READS,
  query: async (statement) => {
    const records = [...statement.matchAll(/'([^']+)'/g)].map((m) => ({
      Id: m[1]!,
      FirstName: 'Avery',
      LastName: 'Lane',
      Email: 'avery.lane@example.invalid',
      Description: null,
    }));
    return { totalSize: records.length, records };
  },
};

const TO_VERIFY: MaskingToVerify = {
  from: 'snapshot',
  backupId: 'run-1-snapshot',
  template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
  rules: [
    { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
    { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} },
    { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
  ],
  keptAt: '2026-12-01T10:00:00.000Z',
  runId: 'run-1',
  parts: [{ objectApiName: 'Contact', snapshotId: 'run-1-snapshot', records: 2 }],
};

/** A verification that found what the org above holds. */
async function verified() {
  return verifyMasking(READS, TO_VERIFY, {
    verificationId: 'v-1',
    org: { name: 'UAT', type: 'Sandbox' },
    now: () => Date.parse('2026-12-02T08:00:00.000Z'),
  });
}

/** Every value a record of the test held, before and after the masking, and every record Id. */
const NEVER_IN_AN_ATTESTATION = [
  ...KEPT.flatMap((row) => Object.values(row)),
  ...Object.values(NOW).flatMap((row) =>
    Object.values(row).filter((v): v is string => typeof v === 'string'),
  ),
  ID_1.slice(0, 15),
];

describe('the attestation of a masking', () => {
  it('holds the counts the verification found, the rules and the org by its name', async () => {
    const verification = await verified();
    expect(verification.verdict).toBe('left');

    const attested = attestationOf(verification);

    expect(attested).toMatchObject({
      sandforgeMaskingAttestation: MASKING_ATTESTATION_VERSION,
      verdict: 'left',
      org: { name: 'UAT', type: 'Sandbox' },
      template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
      run: { id: 'run-1' },
      backup: { id: 'run-1-snapshot', from: 'snapshot', keptAt: '2026-12-01T10:00:00.000Z' },
      totals: { kept: 2, verified: 2, valuesLeft: 1, foundElsewhere: 2 },
      history: null,
    });
    expect(attested.rules.map((r) => `${r.fieldApiName}:${r.method}`)).toEqual([
      'FirstName:fake',
      'LastName:fake',
      'Email:fake',
    ]);
    expect(attested.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'email', records: 1 },
      { fieldApiName: 'Description', as: 'name', records: 1 },
    ]);
  });

  it('says the masking anonymized everything with the automatic template, and standard otherwise', async () => {
    const standard = await verified();
    expect(attestationOf(standard).anonymizationMode).toBe('standard');
    expect(attestationMarkdown(standard)).toContain(
      "- Anonymization: standard, the template's rules",
    );

    const everything = await verifyMasking(
      READS,
      {
        ...TO_VERIFY,
        template: { id: 'tpl-auto-personal', name: 'Recognized personal fields (automatic)' },
      },
      { verificationId: 'v-2', org: { name: 'UAT', type: 'Sandbox' } },
    );
    expect(attestationOf(everything).anonymizationMode).toBe('everything');
    expect(attestationMarkdown(everything)).toContain(
      '- Anonymization: everything: the fields named under Rules, those SandForge recognized as ' +
        'personal when the run began, on 2026-12-01T10:00:00.000Z. A field it does not recognize ' +
        'is not among them, and keeps its value\n',
    );
    expect(attestationMarkdown(everything)).not.toContain('Not masked');
    expect(attestationOf(everything)).not.toHaveProperty('recognizedSince');
  });

  it('names the fields personal in the org since, which a resume left, and calls clean those it masked alone', async () => {
    const attest = async (since: Partial<MaskingToVerify>) => {
      const verification = await verifyMasking(
        CLEAN_READS,
        {
          ...TO_VERIFY,
          template: { id: 'tpl-auto-personal', name: 'Recognized personal fields (automatic)' },
          ...since,
        },
        { verificationId: 'v-3', org: { name: 'UAT', type: 'Sandbox' } },
      );
      expect(verification.verdict).toBe('clean');
      return { json: attestationOf(verification), markdown: attestationMarkdown(verification) };
    };

    const known = await attest({ recognizedSince: ['Contact.Title'] });
    expect(known.json.recognizedSince).toEqual(['Contact.Title']);
    expect(known.markdown).toContain(
      '- Not masked: Contact.Title: personal in the org since the run began, and not masked.',
    );
    expect(known.markdown).toContain('- Verdict: No value left in the fields the run masked:');
    expect(known.markdown).not.toContain('none holds a value it held before');

    const unknown = await attest({ recognizedSinceUnread: true });
    expect(unknown.json).toMatchObject({ recognizedSinceUnread: true });
    expect(unknown.markdown).toContain('- Not masked: whether the org had any personal fields');
    expect(unknown.markdown).toContain('- Verdict: No value left in the fields the run masked:');
  });

  it('attests the records tied to those masked, whose values the verdict does not count, and never one of their Ids', async () => {
    const verified = await verifyMasking(
      CLEAN_READS,
      { ...TO_VERIFY },
      {
        verificationId: 'v-4',
        org: { name: 'UAT', type: 'Sandbox' },
        readTied: async () => [
          {
            objectApiName: 'EmailMessage',
            read: 5,
            holding: 5,
            fields: [{ fieldApiName: 'ToAddress', as: 'email', records: 5, ids: [LEFT_OUT] }],
            neverChanged: true,
          },
        ],
      },
    );

    expect(verified.verdict).toBe('clean');
    const markdown = attestationMarkdown(verified);
    expect(markdown).toContain('- Verdict: No value left in the records masked:');
    expect(markdown).toContain('it took away: 5 EmailMessage.');
    expect(markdown).toContain('| EmailMessage | 5 | 5 | ToAddress (email address) on 5 |');
    expect(attestationOf(verified).tied).toEqual([
      {
        objectApiName: 'EmailMessage',
        read: 5,
        holding: 5,
        fields: [{ fieldApiName: 'ToAddress', as: 'email', records: 5 }],
        neverChanged: true,
      },
    ]);
    expect(attestationJson(verified).text).not.toContain(LEFT_OUT);
  });

  it('says which records the run left with no copy in its snapshot, and never that they are masked', async () => {
    const verification = await verifyMasking(
      {
        ...READS,
        query: async (statement) => ({
          totalSize: 1,
          records: [...statement.matchAll(/'([^']+)'/g)].map((m) => ({ Id: m[1]! })),
        }),
      },
      { ...TO_VERIFY, notInSnapshot: [{ objectApiName: 'Contact', records: 3, ids: [LEFT_OUT] }] },
      { verificationId: 'v-3', org: { name: 'UAT', type: 'Sandbox' } },
    );

    const { text } = attestationJson(verification);
    const attested = JSON.parse(text) as MaskingAttestation;
    const markdown = attestationMarkdown(verification);

    expect(attested).toMatchObject({
      verdict: 'incomplete',
      totals: { kept: 2, verified: 2, notKept: 3 },
      objects: [{ objectApiName: 'Contact', notKept: 3 }],
    });
    expect(markdown).toContain(
      '- Verdict: Incomplete: no value was found left, but records or fields were not read, no copy ' +
        'of them was kept, the name of someone they point at could not be read, or the run did not say all it left.',
    );
    expect(markdown).toContain(
      '3 record(s) of Contact are not in the snapshot: the run left them as they were, not ' +
        'masked. Another run masks them, and the verification of its own snapshot says so: this ' +
        'one stays incomplete.',
    );
    for (const said of [text, markdown]) {
      expect(said).not.toContain('No value left');
      expect(said).not.toContain(LEFT_OUT.slice(0, 15));
    }
  });

  it('names the texts the org shows masked, where no value was looked for', async () => {
    const verification = await verifyMasking(READS, TO_VERIFY, {
      verificationId: 'v-4',
      org: { name: 'UAT', type: 'Sandbox' },
    });
    const shown = {
      ...verification,
      objects: verification.objects.map((o) => ({ ...o, textsNotRead: ['Secret__c'] })),
    };
    const attested = JSON.parse(attestationJson(shown).text) as MaskingAttestation;
    expect(attested.objects[0]!.textsNotRead).toEqual(['Secret__c']);
    expect(attestationMarkdown(shown)).toContain(
      'Other text fields the org shows masked without View Encrypted Data, where no value was ' +
        'looked for: Secret__c.',
    );
    expect(attestationMarkdown(verification)).not.toContain('Other text fields');
  });

  it('says that the run did not say every record it left, and never that no value is left', async () => {
    const verification = await verifyMasking(
      READS,
      { ...TO_VERIFY, leftUnsaid: true },
      { verificationId: 'v-4', org: { name: 'UAT', type: 'Sandbox' } },
    );
    const { text } = attestationJson(verification);
    const markdown = attestationMarkdown(verification);

    expect(JSON.parse(text)).toMatchObject({ leftUnsaid: true });
    expect(markdown).toContain('The masking run did not say, with its snapshot, every record it');
    for (const said of [text, markdown]) expect(said).not.toContain('No value left');
    // One whose run said it carries no such mark.
    expect(attestationOf(await verified())).not.toHaveProperty('leftUnsaid');
  });

  it('says what a set stopped before its end did not reach, and never that no value is left', async () => {
    const verification = await verifyMasking(
      { ...READS, query: async () => ({ totalSize: 0, records: [] }) },
      {
        ...TO_VERIFY,
        from: 'slices',
        backupId: 'run-1',
        parts: [],
        slices: {
          restored: 0,
          notTaken: 0,
          notKept: 0,
          notReached: [{ objectApiName: 'Contact', records: 1500 }, { objectApiName: 'Lead' }],
          lateNotCounted: ['Account'],
        },
      },
      { verificationId: 'v-5', org: { name: 'UAT', type: 'Sandbox' } },
    );
    const { text } = attestationJson(verification);
    const markdown = attestationMarkdown(verification);

    expect(verification.verdict).toBe('incomplete');
    expect(JSON.parse(text)).toMatchObject({
      slices: {
        notReached: [{ objectApiName: 'Contact', records: 1500 }, { objectApiName: 'Lead' }],
        lateNotCounted: ['Account'],
      },
    });
    expect(markdown).toContain(
      'The run stopped before the end of its set: 1500 Contact record(s) no slice reached, Lead ' +
        'records no slice reached, how many is not known. They were not masked, and are counted ' +
        'nowhere above.',
    );
    expect(markdown).toContain(
      'Not counted: the Account records created during the run in a range its slices had masked, ' +
        'or past the last. Any such record was not masked.',
    );
    for (const said of [text, markdown]) expect(said).not.toContain('No value left');
    // A set read to its end carries neither.
    const whole = await verifyMasking(
      READS,
      { ...TO_VERIFY, from: 'slices', slices: { restored: 0, notTaken: 0, notKept: 0 } },
      { verificationId: 'v-6', org: { name: 'UAT', type: 'Sandbox' } },
    );
    expect(attestationOf(whole).slices).toEqual({ read: 1, restored: 0, notTaken: 0 });
  });

  it('holds no value read from the org and no record Id, in JSON or in Markdown', async () => {
    const verification = await verified();
    // The page is given the Ids of what is left: the attestation never.
    expect(JSON.stringify(verification)).toContain(ID_1);

    const { text } = attestationJson(verification);
    const markdown = attestationMarkdown(verification);

    for (const value of NEVER_IN_AN_ATTESTATION) {
      expect(text).not.toContain(String(value));
      expect(markdown).not.toContain(String(value));
    }
  });

  it('quotes in its Markdown the SHA-256 of its JSON, as sha256sum gives it', async () => {
    const verification = await verified();
    const { text, sha256 } = attestationJson(verification);

    expect(sha256).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    expect(attestationMarkdown(verification)).toContain(`\`${sha256}\``);
  });

  it('says what the field history still holds, per object, in JSON and in Markdown', async () => {
    const verification = {
      ...(await verified()),
      history: [
        { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 2 },
        { objectApiName: 'Lead', notTracked: true as const },
      ],
    };

    expect(attestationOf(verification).history).toEqual(verification.history);
    const markdown = attestationMarkdown(verification);
    expect(markdown).toContain('| Contact | ContactHistory | 2 |');
    expect(markdown).toContain('| Lead | not tracked | 0 |');
    expect(markdown).not.toContain('## Feed');
  });

  it('says apart the posts of the feed that still hold one, those people commented on among them', async () => {
    const verification = await verified();
    const feed = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };
    const markdown = attestationMarkdown({
      ...verification,
      totals: { ...verification.totals, feedLeft: 3 },
      history: [
        { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 0 },
        { ...feed, left: 3, commented: 1 },
      ],
    });

    expect(markdown).toContain('| Contact | ContactHistory | 0 |');
    expect(markdown).toContain('| Contact | ContactFeed | 3 | 1 |');
    expect(markdown).toContain('| Feed posts left |');
    expect(markdown).toContain('in their field history or in their feed');
  });

  it('names the objects whose feed was not read, the org not following them, in both forms', async () => {
    const verification = { ...(await verified()), history: [], feedsNotFollowed: ['Contact'] };

    expect(attestationOf(verification).feedsNotFollowed).toEqual(['Contact']);
    expect(attestationMarkdown(verification)).toContain(
      'Not read: the feed of Contact, which the org does not follow now.',
    );
    expect(attestationOf({ ...verification, feedsNotFollowed: undefined })).not.toHaveProperty(
      'feedsNotFollowed',
    );
  });

  it('escapes in a Markdown cell the backslash before the pipe, so no text can close the cell it sits in', () => {
    expect(markdownCell('a|b')).toBe('a\\|b');
    // A text ending in a backslash, then a pipe: the backslash escaped first,
    // the pipe after it stays escaped and the cell holds.
    expect(markdownCell('path\\|x')).toBe('path\\\\\\|x');
    expect(markdownCell('two\nlines')).toBe('two lines');
  });

  it('says in Markdown the verdict, the counts by field and the history not read', async () => {
    const markdown = attestationMarkdown(await verified());

    expect(markdown).toContain('Values left: records still hold a value');
    expect(markdown).toContain('| Email | fake | 2 | 1 | 0 |');
    expect(markdown).toContain('| Description | email address | 1 |');
    expect(markdown).toContain('## Field history');
  });
});

describe('cannotSeeWords', () => {
  it('names who no verification finds, and a name alone in the texts it is not looked for in', () => {
    const alone =
      'a first or a last name alone of someone the record is not about (but for a last name ' +
      'after a title), nor ';
    expect(cannotSeeWords({ from: 'snapshot' })).toBe(
      `This verification cannot see, in a text, ${alone}the name of someone this masking did not mask.`,
    );
    expect(cannotSeeWords({ from: 'slices' })).toBe(cannotSeeWords({ from: 'snapshot' }));
    const copied = 'the name of someone the run did not copy';
    // Whom the records point at is looked for by the automatic template, and in the mode everything.
    const template = { id: 'tpl-auto-personal', name: 'Recognized personal fields (automatic)' };
    expect(cannotSeeWords({ from: 'snapshot', template })).toBe(
      `This verification cannot see, in a text, ${alone}the name of someone this masking did not ` +
        'mask and no record it masked points at.',
    );
    expect(cannotSeeWords({ from: 'clone', anonymizationMode: 'everything' })).toBe(
      `This verification cannot see, in a text, ${alone}the name of someone the run did not copy ` +
        'and no record it copied points at, nor that of a company the record is not tied to.',
    );
    for (const anonymizationMode of ['standard', undefined] as const) {
      expect(cannotSeeWords({ from: 'clone', anonymizationMode })).toBe(
        `This verification cannot see, in a text, a first or a last name alone, nor ${copied}, ` +
          'nor that of a company, which this mode copies as it is.',
      );
    }
  });

  it('says what the search of a copy and of a masked record misses, and no more', () => {
    const CONTACT = '003000000000001AAA';
    const CASE = '500000000000001AAA';
    const copied = new PeopleOfTheRun(true);
    copied.addPerson(CONTACT, 'Astrid', 'Lindqvist');
    const masked = new KeptPeople();
    masked.takeFrom('Contact', { Id: CONTACT, FirstName: 'Astrid', LastName: 'Lindqvist' }, [
      'FirstName',
      'LastName',
    ]);
    const isFound = (text: string, record: Record<string, unknown>): [boolean, boolean] => [
      copied.foundIn(text, record).size > 0,
      masked.heldIn(text, record),
    ];
    const hers = { Id: CASE, ContactId: CONTACT };
    const another = { Id: CASE, ContactId: null };
    for (const alone of ['Lindqvist rappelle demain', 'Astrid rappelle demain']) {
      // Of someone the record is about, it is looked for; of someone else, it is not.
      expect(isFound(alone, hers), alone).toEqual([true, true]);
      expect(isFound(alone, another), alone).toEqual([false, false]);
    }
    // But for a last name after a title; and a full name is in any text.
    expect(isFound('Mme Lindqvist rappelle', another)).toEqual([true, true]);
    expect(isFound('Astrid Lindqvist rappelle', another)).toEqual([true, true]);
    // Someone the run does not hold.
    expect(isFound('Mme Okafor rappelle, Tor Okafor aussi', hers)).toEqual([false, false]);
  });
});

describe('the attestation of a clone', () => {
  /** A clone's verification: its copies set against the source they were made from. */
  async function ofAClone(): Promise<MaskingVerification> {
    const verification = await verified();
    // A clone masks with no template: what it anonymized is its mode.
    const rest: MaskingVerification = { ...verification };
    delete rest.template;
    return {
      ...rest,
      from: 'clone',
      backupId: 'forge-run-1',
      runId: 'forge-run-1',
      source: { name: 'Production copy', type: 'Sandbox' },
      anonymizationMode: 'everything',
      objects: verification.objects.map((object) => ({
        ...object,
        changedInSource: 1,
        sourceGone: 1,
        reachable: [{ fieldApiName: 'Phone', as: 'phone' as const, records: 1, ids: [ID_2] }],
      })),
      totals: { ...verification.totals, changedInSource: 1, sourceGone: 1, reachable: 1 },
    };
  }

  it('names the org copied from, the run and what the clone anonymized, in its JSON', async () => {
    const attested = attestationOf(await ofAClone());

    expect(attested).toMatchObject({
      template: null,
      anonymizationMode: 'everything',
      source: { name: 'Production copy', type: 'Sandbox' },
      run: { id: 'forge-run-1' },
      backup: { id: 'forge-run-1', from: 'clone' },
      totals: { changedInSource: 1, sourceGone: 1, reachable: 1 },
    });
    expect(attested.objects[0]).toMatchObject({
      changedInSource: 1,
      sourceGone: 1,
      reachable: [{ fieldApiName: 'Phone', as: 'phone', records: 1 }],
    });
  });

  it('gives the numbers of a clone already fictional in its source, copied as they are, per field', async () => {
    const clone = await ofAClone();
    const said: MaskingVerification = {
      ...clone,
      objects: clone.objects.map((o) => ({
        ...o,
        fields: [
          {
            fieldApiName: 'MobilePhone',
            compared: 4,
            left: 0,
            asItsRuleWrites: 4,
            alreadyFictional: 3,
          },
        ],
      })),
      totals: { ...clone.totals, alreadyFictional: 3 },
    };

    const attested = attestationOf(said);
    expect(attested.totals.alreadyFictional).toBe(3);
    expect(attested.objects[0]?.fields[0]).toMatchObject({ alreadyFictional: 3 });
    const markdown = attestationMarkdown(said);
    expect(markdown).toContain(
      'Already fictional: numbers the source held in the range kept for fiction, copied as they ' +
        'are, counted under "As its rule writes" above.',
    );
    expect(markdown).toContain('| MobilePhone | 3 |');
    expect(attestationMarkdown(clone)).not.toContain('Already fictional');
  });

  it('gives the texts to read again, per field and with no Id, and says the verdict does not count them', async () => {
    const clone = await ofAClone();
    const said: MaskingVerification = {
      ...clone,
      objects: clone.objects.map((o) => ({
        ...o,
        toReadAgain: [{ fieldApiName: 'Subject', as: 'sender' as const, records: 2, ids: [ID_2] }],
      })),
      totals: { ...clone.totals, toReadAgain: 2 },
    };

    const attested = attestationOf(said);
    expect(attested.verdict).toBe(clone.verdict);
    expect(attested.totals.toReadAgain).toBe(2);
    expect(attested.objects[0]?.toReadAgain).toEqual([
      { fieldApiName: 'Subject', as: 'sender', records: 2 },
    ]);
    const markdown = attestationMarkdown(said);
    expect(markdown).toContain(
      "To read again, not counted in the verdict: a name given on a web form or by an email's " +
        'sender, in a text about another message. It may be a person or a tool.',
    );
    expect(markdown).toContain('| Subject | 2 |');
    expect(markdown).not.toContain(ID_2);
    expect(attestationMarkdown(clone)).not.toContain('To read again');
  });

  it('gives the words that may be a name in a table of their own', async () => {
    const clone = await ofAClone();
    const said: MaskingVerification = {
      ...clone,
      objects: clone.objects.map((o) => ({
        ...o,
        toReadAgain: [
          { fieldApiName: 'Subject', as: 'sender' as const, records: 2, ids: [ID_2] },
          { fieldApiName: 'Description', as: 'words' as const, records: 3, ids: [ID_2] },
        ],
      })),
      totals: { ...clone.totals, toReadAgain: 5 },
    };

    expect(attestationOf(said).objects[0]?.toReadAgain).toEqual([
      { fieldApiName: 'Subject', as: 'sender', records: 2 },
      { fieldApiName: 'Description', as: 'words', records: 3 },
    ]);
    const markdown = attestationMarkdown(said);
    const words = markdown.indexOf(
      'To read again, not counted in the verdict: words that may be the name of someone ' +
        'anonymized, or say something else, "please mark stone as delivered", or that name in a ' +
        'link, which is left as it was.',
    );
    expect(words).toBeGreaterThan(markdown.indexOf('| Subject | 2 |'));
    expect(markdown.indexOf('| Description | 3 |')).toBeGreaterThan(words);
    expect(markdown).not.toContain(ID_2);
  });

  it('gives the numbers that may be of someone in a table of their own', async () => {
    const clone = await ofAClone();
    const again = { fieldApiName: 'Description', as: 'number' as const, records: 3, ids: [ID_2] };
    const markdown = attestationMarkdown({
      ...clone,
      objects: clone.objects.map((o) => ({ ...o, toReadAgain: [again] })),
      totals: { ...clone.totals, toReadAgain: 3 },
    });

    const said = markdown.indexOf(
      "To read again, not counted in the verdict: a number that may be someone's, a phone, an " +
        'identity or an account number, that no other field of the record holds.',
    );
    expect(said).toBeGreaterThan(-1);
    expect(markdown.indexOf('| Description | 3 |')).toBeGreaterThan(said);
    expect(markdown).not.toContain(ID_2);
  });

  it('names the fields the target does not show, which the run wrote to no copy, in JSON and in Markdown', async () => {
    const clone = await ofAClone();
    const said = {
      ...clone,
      objects: clone.objects.map((o) => ({ ...o, fieldsNotWritten: ['Birthdate', 'Fax'] })),
    };

    expect(attestationOf(said).objects[0]).toMatchObject({
      fieldsNotWritten: ['Birthdate', 'Fax'],
    });
    expect(attestationMarkdown(said)).toContain(
      'Fields to anonymize that the target does not show, so the run wrote none of them: ' +
        'Birthdate, Fax.',
    );
  });

  it('names the fields the run was to anonymize and copied as the source holds them, in JSON and in Markdown', async () => {
    const clone = await ofAClone();
    const said = {
      ...clone,
      objects: clone.objects.map((o) => ({ ...o, fieldsNotAnonymized: ['Name', 'Description'] })),
    };

    expect(attestationOf(said).objects[0]).toMatchObject({
      fieldsNotAnonymized: ['Name', 'Description'],
    });
    expect(attestationMarkdown(said)).toContain(
      'Fields the run did not anonymize, though its mode covers them, copied as the source holds ' +
        'them: Name, Description.',
    );
    expect(attestationOf(clone).objects[0]).not.toHaveProperty('fieldsNotAnonymized');
  });

  it('says beside its verdict what the verification cannot see, in its JSON and in its Markdown', async () => {
    const clone: MaskingVerification = { ...(await ofAClone()), verdict: 'clean' };
    const words = cannotSeeWords(clone);
    expect(attestationOf(clone)).toMatchObject({ verdict: 'clean', cannotSee: words });
    const markdown = attestationMarkdown(clone);
    expect(markdown).toContain('no value looked for was found in one, nor an address');
    expect(markdown).toContain(`reaches someone.\n- ${words}\n`);
    expect(markdown).not.toContain('personal value of it');
  });

  it('says how many names were looked for in the texts about their own message alone', async () => {
    const clone = await ofAClone();
    expect(attestationOf(clone)).not.toHaveProperty('sendersApart');
    expect(attestationMarkdown(clone)).not.toContain('Looked for less widely');

    const said = { ...clone, sendersApart: 3 };
    expect(attestationOf(said).sendersApart).toBe(3);
    expect(attestationMarkdown(said)).toContain(
      "\nLooked for less widely: 3 name(s) given on a web form or by an email's sender, with an " +
        'address that does not say the name is theirs, looked for in the texts about their own ' +
        'message alone: a text about something else may still say one.\n',
    );
  });

  it('excepts the names of users from a clean verdict of a clone that kept the same owners', async () => {
    const clean = { ...(await ofAClone()), verdict: 'clean' as const };
    expect(attestationMarkdown(clean)).toContain(
      '- Verdict: No value left: every copy was read and set against its source record',
    );

    const kept = attestationMarkdown({ ...clean, ownersKept: true as const });
    expect(kept).toContain(
      '- Verdict: No value left but the names of users: every copy was read and set against its ' +
        'source record, and none holds another personal value of it',
    );
    expect(kept).toContain('the texts keep the names of the users their records point at');
    // What it found is said as it is, whoever it looked for.
    const left = { ...clean, verdict: 'left' as const };
    expect(verdictWordsOf({ ...left, ownersKept: true as const })).toBe(verdictWordsOf(left));
  });

  it('says the people it could look for nowhere, how many and on which objects', async () => {
    const clone = await ofAClone();
    expect(attestationOf(clone)).not.toHaveProperty('peopleNotRead');
    expect(attestationOf(clone)).not.toHaveProperty('ownersKept');
    expect(attestationMarkdown(clone)).not.toContain('Not looked for');

    const peopleNotRead = [
      { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 1, from: ['Case'] },
      { objectApiName: 'CaseContactRole', code: 'INSUFFICIENT_ACCESS', from: ['Case'] },
    ];
    const said = {
      ...clone,
      verdict: 'incomplete' as const,
      peopleNotRead,
      ownersKept: true as const,
    };
    expect(attestationOf(said)).toMatchObject({ peopleNotRead, ownersKept: true });
    const markdown = attestationMarkdown(said);
    expect(markdown).toContain(
      '\nNot looked for: the name of 1 Contact record the Case records point at, which could ' +
        'not be read (INVALID_FIELD).\n',
    );
    expect(markdown).toContain(
      '\nNot looked for: the names the Case records lead to through CaseContactRole, which ' +
        'could not be read (INSUFFICIENT_ACCESS). A text may still hold one of these names',
    );
    expect(markdown).toContain(
      '\nNot looked for: the names of users: the run kept the same owners.\n',
    );
    expect(markdown).toContain(
      'or the name of someone or of a company they point at could not be read.',
    );
  });

  it('says in Markdown what the copies were set against, and counts what a clone counts', async () => {
    const markdown = attestationMarkdown(await ofAClone());

    expect(markdown).toContain('- Copied from: Production copy (Sandbox)');
    expect(markdown).toContain('- Clone run: forge-run-1');
    expect(markdown).toContain(
      '- Anonymization: everything: the fields named under Rules, those SandForge recognizes as ' +
        'personal. A field it does not recognize is not among them, and keeps its value\n',
    );
    expect(markdown).toContain(
      '| Records copied | Verified | Values left | Found elsewhere | Gone from the copy | Not read | Gone from the source | Changed in the source | Reaching someone |',
    );
    expect(markdown).toContain('| Phone | phone number | 1 |');
    expect(markdown).toContain(
      'Values left: copies still hold a value of their source record, in an anonymized field ' +
        'or in another text field, or an address or a number that reaches someone.',
    );
    expect(markdown).not.toContain('Values kept in');
    expect(markdown).not.toContain('History lines left');
  });

  it('holds no value of either org and no record Id of the copies, in JSON or in Markdown', async () => {
    const verification = await ofAClone();
    expect(JSON.stringify(verification)).toContain(ID_2);

    const { text } = attestationJson(verification);
    const markdown = attestationMarkdown(verification);

    for (const value of [...NEVER_IN_AN_ATTESTATION, ID_2.slice(0, 15)]) {
      expect(text).not.toContain(String(value));
      expect(markdown).not.toContain(String(value));
    }
  });
});
