import { describe, expect, it } from 'vitest';
import type { MaskingVerification } from '@sandforge/shared';

import { isMaskingVerification, verificationLines, withoutRecordIds } from './verificationWords.js';

/*
 * A verification read back from what a command answered, and the same with
 * the Ids of its records left out: what reaches beyond this machine names no
 * record. Its lines are held to the terminal's in `dataopsVerify.test.ts`.
 */

const LEFT_ID = '003000000000001AAA';
const ELSEWHERE_ID = '003000000000002AAA';

const VERIFICATION: MaskingVerification = {
  verificationId: 'v-1',
  backupId: 'run-1-snapshot',
  from: 'snapshot',
  org: { name: 'UAT' },
  rules: [],
  objects: [
    {
      objectApiName: 'Contact',
      kept: 2,
      verified: 2,
      gone: 0,
      notRead: 0,
      textFields: 3,
      fields: [
        {
          fieldApiName: 'Email',
          compared: 2,
          left: 1,
          asItsRuleWrites: 0,
          leftIds: [LEFT_ID],
        },
      ],
      elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [ELSEWHERE_ID] }],
    },
  ],
  totals: {
    kept: 2,
    verified: 2,
    valuesLeft: 1,
    foundElsewhere: 1,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
  },
  reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 500 },
  verdict: 'left',
  verifiedAt: '2026-12-02T08:00:00.000Z',
  history: null,
};

describe('the lines of a verification', () => {
  it('say per object the records the run left with no copy in its snapshot, what masks them, and no verdict of a whole masking', () => {
    const lines = verificationLines({
      ...VERIFICATION,
      verdict: 'incomplete',
      objects: VERIFICATION.objects.map((object) => ({
        ...object,
        fields: [],
        elsewhere: [],
        notKept: 3,
      })),
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, notKept: 3 },
    });

    expect(lines).toContain(
      '    not masked by this run: 3 record(s) the snapshot holds no copy of, left as they were; ' +
        'another run of it masks them: verify the snapshot of that run, as this one stays incomplete',
    );
    expect(lines.at(-1)).toBe(
      'Incomplete: no value was found left, but records or fields were not read, no copy of them ' +
        'was kept, the name of someone they point at could not be read, or the run did not say all it left.',
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('not masked by this run');
  });

  it('name the texts the org shows masked, where no value was looked for', () => {
    const [object] = VERIFICATION.objects;
    const lines = verificationLines({
      ...VERIFICATION,
      objects: [{ ...object!, textsNotRead: ['Secret__c', 'Known_As__c'] }],
    });
    expect(lines).toContain(
      '    not read, shown masked without View Encrypted Data: Secret__c, Known_As__c. No value was looked for there',
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('No value was looked for');
  });

  it('name the objects whose feed was not read, the org not following them now, and how to read it', () => {
    const said = verificationLines({ ...VERIFICATION, history: [], feedsNotFollowed: ['Contact'] });
    expect(said.join('\n')).toMatch(
      /\n {2}Not read: the feed of Contact, which the org does not follow now\. .*turn on feed tracking/,
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('feed tracking');
  });

  it('say the posts of the feed that still hold a masked value, and the run that deletes them', () => {
    const feed = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };
    const history = { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 0 };
    const said = (of: object) =>
      verificationLines({ ...VERIFICATION, history: [history, of as never] });

    const lines = said({ ...feed, left: 4, commented: 1 });
    expect(lines).toContain(
      '  field history of Contact: 0 line(s) of ContactHistory still hold a value of a masked field',
    );
    expect(lines).toContain(
      '  feed of Contact: 4 post(s) of ContactFeed still hold a value of a masked field, 1 of ' +
        'them commented on by people',
    );
    expect(lines).toContain(
      '    another run asked with --purge-history deletes those posts, and with ' +
        '--purge-commented-posts beside it those people commented on, their comments with them',
    );
    expect(said({ ...feed, left: 0 }).join('\n')).not.toContain('--purge-history');
    expect(said({ ...feed, unread: 'MAX_REQUESTS' })).toContain(
      '  feed of Contact: not read (MAX_REQUESTS)',
    );
  });

  it('say that the run did not say every record it left, and what does', () => {
    const lines = verificationLines({ ...VERIFICATION, verdict: 'incomplete', leftUnsaid: true });

    expect(lines).toContainEqual(
      expect.stringMatching(
        /^ {2}the run did not say, with this snapshot, every record it left.*--resume .* or a new run/,
      ),
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('did not say');
  });

  it('say per object what a set stopped before its end did not reach, and what masks it', () => {
    const lines = verificationLines({
      ...VERIFICATION,
      from: 'slices',
      verdict: 'incomplete',
      slices: {
        read: 1,
        restored: 0,
        notTaken: 0,
        notReached: [{ objectApiName: 'Contact', records: 1500 }, { objectApiName: 'Lead' }],
        lateNotCounted: ['Account'],
      },
    });

    expect(lines).toContain(
      '  not masked: 1500 Contact record(s) no slice reached, Lead records no slice reached, how ' +
        'many is not known. A --resume of the set to its end masks them; given up, a new run does',
    );
    expect(lines).toContain(
      '  not counted: the Account records created during the run in a range its slices had ' +
        'masked, or past the last; any such record was not masked. A --resume of the set counts ' +
        'them and masks them; given up, a new run does',
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('no slice reached');
  });
});

describe('the lines of the records tied to those verified', () => {
  const tied = [
    {
      objectApiName: 'Task',
      read: 2,
      holding: 1,
      fields: [{ fieldApiName: 'Description', as: 'name' as const, records: 1, ids: ['00T1'] }],
      toReadAgain: [{ fieldApiName: 'Subject', as: 'words' as const, records: 1, ids: ['00T2'] }],
    },
  ];

  it('say which still hold a value, and the verdict says them after what it says of the others', () => {
    const lines = verificationLines({ ...VERIFICATION, verdict: 'clean', tied });
    expect(lines).toContain("      Description (person's name) on 1 record(s) — 00T1");
    expect(lines.at(-1)).toMatch(
      /^No value left in the records masked: .* it took away: 1 Task\.$/,
    );
  });

  it('name no record beyond this machine', () => {
    const without = withoutRecordIds({ ...VERIFICATION, tied });
    expect(JSON.stringify(without)).not.toContain('00T');
    expect(without.tied).toMatchObject([{ objectApiName: 'Task', read: 2, holding: 1 }]);
    expect(isMaskingVerification(without)).toBe(true);
  });
});

describe('the lines of a clone’s verification', () => {
  it('say how many names were looked for in the texts about their own message alone', () => {
    const lines = verificationLines({ ...VERIFICATION, from: 'clone', sendersApart: 2 });
    expect(lines).toContainEqual(
      expect.stringMatching(/^ {2}2 name\(s\) given on a web form .* may still say one$/),
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('web form');
  });
});

describe('the people a clone’s verification could not look for', () => {
  it('are said by how many they are and who points at them, the verdict naming them too', () => {
    const lines = verificationLines({
      ...VERIFICATION,
      from: 'clone',
      verdict: 'incomplete',
      peopleNotRead: [
        { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 2, from: ['Case'] },
      ],
      ownersKept: true,
    });

    expect(lines).toContain(
      '  not looked for: the names of 2 Contact records the Case records point at, which could ' +
        'not be read (INVALID_FIELD). A text may still hold one of these names: give the user who ' +
        'reads them access to these records and to the fields that hold their names, then verify again',
    );
    expect(lines).toContain('  not looked for: the names of users: the run kept the same owners');
    expect(lines.at(-1)).toMatch(
      /^Incomplete: .* or the name of someone or of a company they point at could/,
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('not looked for');
  });
});

describe('a verification read back', () => {
  it('is one a command answered, and nothing of another shape', () => {
    expect(isMaskingVerification(VERIFICATION)).toBe(true);
    expect(isMaskingVerification(JSON.parse(JSON.stringify(VERIFICATION)))).toBe(true);
    expect(isMaskingVerification({ verdict: 'clean' })).toBe(false);
    expect(isMaskingVerification({ ...VERIFICATION, verdict: 'fine' })).toBe(false);
    expect(isMaskingVerification(undefined)).toBe(false);
  });

  it('names no record once its Ids are left out, its counts as they were', () => {
    const stripped = withoutRecordIds(VERIFICATION);

    expect(JSON.stringify(stripped)).not.toContain(LEFT_ID);
    expect(JSON.stringify(stripped)).not.toContain(ELSEWHERE_ID);
    expect(stripped.totals).toEqual(VERIFICATION.totals);
    expect(stripped.objects[0]?.fields[0]).toMatchObject({ left: 1, compared: 2 });
    // The terminal's lines name the first records; the stripped ones, none.
    expect(verificationLines(VERIFICATION).join('\n')).toContain(LEFT_ID);
    expect(verificationLines(stripped).join('\n')).not.toContain(LEFT_ID);
  });

  it('names no copy of a clone once its Ids are left out, those a contact point reaches someone on too', () => {
    const REACHED_ID = '003000000000003AAA';
    const clone: MaskingVerification = {
      ...VERIFICATION,
      from: 'clone',
      source: { name: 'Production copy' },
      objects: VERIFICATION.objects.map((object) => ({
        ...object,
        reachable: [{ fieldApiName: 'Phone', as: 'phone', records: 1, ids: [REACHED_ID] }],
      })),
    };

    const stripped = withoutRecordIds(clone);

    expect(isMaskingVerification(clone)).toBe(true);
    expect(JSON.stringify(stripped)).not.toContain(REACHED_ID);
    expect(stripped.objects[0]?.reachable).toEqual([
      { fieldApiName: 'Phone', as: 'phone', records: 1 },
    ]);
    expect(verificationLines(clone).join('\n')).toContain(REACHED_ID);
  });

  it('says the phone numbers of a clone the source already held as fiction, copied as they are, before a verdict that is still true of them', () => {
    const clone: MaskingVerification = {
      ...VERIFICATION,
      from: 'clone',
      source: { name: 'Production copy' },
      objects: [
        {
          ...VERIFICATION.objects[0]!,
          fields: [
            {
              fieldApiName: 'Phone',
              compared: 3,
              left: 0,
              asItsRuleWrites: 3,
              alreadyFictional: 2,
            },
          ],
          elsewhere: [],
        },
      ],
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, alreadyFictional: 2 },
      verdict: 'clean',
    };

    const lines = verificationLines(clone);

    expect(lines).toContain(
      '    already fictional: Phone held a number of the range kept for fiction ' +
        '(+33 6 39 98 …) in the source on 2 record(s), copied as it is',
    );
    // A number copied is a value of the source: the verdict says those looked for.
    expect(lines.at(-1)).toBe(
      'No value left: every copy was read and set against its source record, and no value looked ' +
        'for was found in one, nor an address or a number that reaches someone.',
    );
    // What no verification sees, right before it.
    const unseen =
      'the name of someone the run did not copy, nor that of a company, which this mode copies as it is.';
    expect(verificationLines({ ...clone, anonymizationMode: 'standard' }).at(-2)).toBe(
      `  This verification cannot see, in a text, a first or a last name alone, nor ${unseen}`,
    );
    const alone =
      'a first or a last name alone of someone the record is not about (but for a last name ' +
      'after a title), nor ';
    expect(verificationLines({ ...clone, anonymizationMode: 'everything' }).at(-2)).toBe(
      `  This verification cannot see, in a text, ${alone}the name of someone the run did not copy ` +
        'and no record it copied points at, nor that of a company the record is not tied to.',
    );
    expect(verificationLines(VERIFICATION).at(-2)).toBe(
      `  This verification cannot see, in a text, ${alone}the name of someone this masking did not mask.`,
    );
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('already fictional');
    expect(withoutRecordIds(clone).objects[0]?.fields[0]).toMatchObject({ alreadyFictional: 2 });
  });

  it('says the texts of a clone to read again, why and what to do, the verdict its own, and names no copy once the Ids are left out', () => {
    const COPY_ID = '500000000000003AAA';
    const clone: MaskingVerification = {
      ...VERIFICATION,
      from: 'clone',
      source: { name: 'Production copy' },
      objects: [
        {
          ...VERIFICATION.objects[0]!,
          objectApiName: 'Case',
          fields: [],
          elsewhere: [],
          toReadAgain: [{ fieldApiName: 'Subject', as: 'sender', records: 2, ids: [COPY_ID] }],
        },
      ],
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, toReadAgain: 2 },
      verdict: 'clean',
    };

    const lines = verificationLines(clone);
    expect(lines).toContain(
      "    to read again: Subject holds a name given on a web form or by an email's sender, on " +
        `2 record(s) — ${COPY_ID}, …`,
    );
    expect(lines).toContain(
      '  to read again: no address given with such a name says it is theirs, so the run looks for ' +
        'it in the texts about its own message alone; ' +
        'elsewhere it may be a tool\'s, "Install Microsoft Teams". The verdict does not count it. ' +
        "Open these records, and change by hand a name that is a person's",
    );
    expect(lines.at(-1)).toMatch(/^No value left/);
    expect(verificationLines(VERIFICATION).join('\n')).not.toContain('to read again');

    const stripped = withoutRecordIds(clone);
    expect(JSON.stringify(stripped)).not.toContain(COPY_ID);
    expect(stripped.objects[0]?.toReadAgain).toEqual([
      { fieldApiName: 'Subject', as: 'sender', records: 2 },
    ]);
  });

  it('says the words that may be a name, of a masking too, and why the verdict does not count them', () => {
    const RECORD = '00T000000000001AAA';
    const masking: MaskingVerification = {
      ...VERIFICATION,
      objects: [
        {
          ...VERIFICATION.objects[0]!,
          objectApiName: 'Task',
          fields: [],
          elsewhere: [],
          toReadAgain: [{ fieldApiName: 'Description', as: 'words', records: 1, ids: [RECORD] }],
        },
      ],
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, toReadAgain: 1 },
      verdict: 'clean',
    };

    const lines = verificationLines(masking);
    expect(lines).toContain(
      '    to read again: Description holds words that may be the name of someone anonymized, on ' +
        `1 record(s) — ${RECORD}`,
    );
    expect(lines).toContain(
      '  to read again: these words may be the name of someone anonymized, or say something ' +
        'else, "please mark stone as delivered" where a contact is named Mark Stone; or the name ' +
        'is in a link, which is left as it was. The verdict does not count them. Open these ' +
        'records, and change by hand what is a name',
    );
    expect(lines.join('\n')).not.toContain('web form');
    expect(JSON.stringify(withoutRecordIds(masking))).not.toContain(RECORD);
  });

  it('says the texts that hold a number of someone, and where it may come from', () => {
    const RECORD = '00T000000000001AAA';
    const lines = verificationLines({
      ...VERIFICATION,
      objects: [
        {
          ...VERIFICATION.objects[0]!,
          objectApiName: 'Task',
          fields: [],
          elsewhere: [],
          toReadAgain: [{ fieldApiName: 'Description', as: 'number', records: 1, ids: [RECORD] }],
        },
      ],
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, toReadAgain: 1 },
      verdict: 'clean',
    });

    expect(lines).toContain(
      "    to read again: Description holds a number that may be someone's, a phone, an identity " +
        `or an account number, on 1 record(s) — ${RECORD}`,
    );
    expect(lines).toContain(
      '  to read again: no other field of these records holds these numbers: they were typed since ' +
        'the run, or left by a version of SandForge that did not read them, and one may be a ' +
        'code. The verdict does not count them. Open these records, and change by hand a number ' +
        "that is someone's",
    );
    expect(lines.join('\n')).not.toMatch(/Mark Stone|web form/);
    expect(lines.at(-1)).toMatch(/^No value left/);
  });
});
