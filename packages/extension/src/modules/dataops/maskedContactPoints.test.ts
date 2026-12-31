import { describe, expect, it } from 'vitest';

import {
  MaskedContactPoints,
  contactPointsSentence,
  type UpdateAnswer,
} from './maskedContactPoints.js';
import type { MaskingTally } from './maskingTally.js';
import type { FieldOfARefusal } from '../forge/stages/refusalReads.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';

const KEY = 'k'.repeat(64);

const FIELDS = [
  { name: 'Phone', type: 'phone', length: 40, nillable: true },
  { name: 'Email', type: 'email', length: 80, nillable: true },
  { name: 'LastName', type: 'string', length: 80, nillable: false },
];

const MASKED = new Set(FIELDS.map(({ name }) => name));

type Row = Record<string, unknown>;

const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** A validation rule's refusal, of the field it names, or of none. */
const refusal = (message: string, ...fields: string[]): UpdateAnswer => ({
  success: false,
  errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields }],
});

/** Mask `originals` as `masks` says, against an org that refuses what `refuses` answers for a row. */
async function mask(
  originals: Row[],
  masks: (row: Row) => Row,
  refuses: (row: Row) => UpdateAnswer | undefined,
  options: {
    fields?: typeof FIELDS;
    points?: MaskedContactPoints;
    halted?: () => boolean;
    tally?: Pick<MaskingTally, 'contactPoints' | 'sentAgain' | 'rulesRead'>;
  } = {},
) {
  const points = options.points ?? new MaskedContactPoints(options.fields ?? FIELDS, MASKED, KEY);
  const calls: Row[][] = [];
  const answer = (rows: Row[]): UpdateAnswer[] =>
    rows.map((row) => refuses(row) ?? { success: true, id: String(row.Id) });
  const rows: Row[] = originals.map((row) => ({ Id: row.Id, ...masks(row) }));
  const answers = answer(rows);
  const tally = options.tally ?? {};
  await points.sendAgain(
    rows,
    answers,
    (id) => originals.find((row) => row.Id === id),
    async (sent) => {
      calls.push(sent.map((row) => ({ ...row })));
      return answer(sent);
    },
    options.halted ?? (() => false),
    tally,
  );
  return { rows, answers, calls, tally };
}

const FRENCH = /^\+33 \d \d{2} \d{2} \d{2} \d{2}$/;
const FRENCH_WORDS = 'Phone must be written +33 X XX XX XX XX';

/** An org whose rule wants a French phone, its error on the field. */
const wantsFrench = (row: Row): UpdateAnswer | undefined =>
  row.Phone === null || FRENCH.test(String(row.Phone)) ? undefined : refusal(FRENCH_WORDS, 'Phone');

/** Four digits in pairs, as the end of a French number: `01 23`. */
const pairs = (n: number): string =>
  String(n)
    .padStart(4, '0')
    .replace(/(..)(..)/, '$1 $2');

const stars = (row: Row): Row => ({ Phone: `****${String(row.Phone).slice(-4)}` });

describe('a masked record the org refuses for its phone or its email', () => {
  it('goes again with a number kept for fiction, in the layout of the one it replaces, the same for the same number', async () => {
    const originals = [
      { Id: contact(1), Phone: '+33 1 23 45 67 89' },
      { Id: contact(2), Phone: '+33 4 56 78 91 23' },
      { Id: contact(3), Phone: '+33 1 23 45 67 89' },
    ];

    const { rows, answers, calls, tally } = await mask(originals, stars, wantsFrench);

    expect(calls).toHaveLength(1);
    expect(answers.every(({ success }) => success)).toBe(true);
    for (const row of rows) expect(row.Phone).toMatch(/^\+33 6 39 98 \d{2} \d{2}$/);
    expect(rows[2].Phone).toBe(rows[0].Phone);
    expect(rows[1].Phone).not.toBe(rows[0].Phone);
    expect(tally.contactPoints).toEqual({
      fields: [{ field: 'Phone', kind: 'phone', otherForm: 3, emptied: 0 }],
      otherFormIds: originals.map(({ Id }) => Id),
      emptiedIds: [],
    });
  });

  it('goes again with a number kept for fiction where the one it replaces is typed in the digits of another script', async () => {
    const originals = [
      { Id: contact(1), Phone: '٠٥٠ ١٢٣ ٤٥٦٧' },
      { Id: contact(2), Phone: '٠٥٥ ٧٦٥ ٤٣٢١' },
    ];

    const { rows, answers } = await mask(originals, stars, ({ Phone }) =>
      /^\+?[\d ()]+$/.test(String(Phone)) ? undefined : refusal('Digits alone', 'Phone'),
    );

    expect(answers.every(({ success }) => success)).toBe(true);
    for (const row of rows) expect(row.Phone).toMatch(/^\+3363998\d{4}$/);
    expect(rows[1].Phone).not.toBe(rows[0].Phone);
  });

  it('goes again with the phone empty once every form is refused, its other fields masked all the same', async () => {
    const { rows, answers, tally } = await mask(
      [{ Id: contact(1), Phone: '01 23 45 67 89', LastName: 'Doe' }],
      () => ({ Phone: '**********6789', LastName: 'Roe' }),
      ({ Phone }) => (Phone === null ? undefined : refusal('No phone here', 'Phone')),
    );

    expect(answers[0].success).toBe(true);
    expect(rows[0]).toEqual({ Id: contact(1), Phone: null, LastName: 'Roe' });
    expect(tally.contactPoints).toEqual({
      fields: [{ field: 'Phone', kind: 'phone', otherForm: 0, emptied: 1 }],
      otherFormIds: [],
      emptiedIds: [contact(1)],
    });
  });

  it('stays refused, and is counted as nothing else, where the phone may not be empty and every form is refused', async () => {
    const { answers, tally } = await mask(
      [{ Id: contact(1), Phone: '01 23 45 67 89' }],
      stars,
      () => refusal('No phone here', 'Phone'),
      { fields: FIELDS.map((field) => ({ ...field, nillable: false })) },
    );

    expect(answers[0].success).toBe(false);
    expect(tally.contactPoints).toBeUndefined();
  });

  it('keeps its email where a rule that names no field takes the phone empty', async () => {
    const { rows, tally } = await mask(
      [{ Id: contact(1), Phone: '01 23 45 67 89', Email: 'jane@acme.example' }],
      () => ({ Phone: '****6789', Email: 'fake-1@example.invalid' }),
      ({ Phone }) => (Phone === null ? undefined : refusal('Contact not valid')),
    );

    expect(rows[0].Phone).toBeNull();
    expect(rows[0].Email).toBe('fake-1@example.test');
    expect(tally.contactPoints?.fields).toEqual([
      { field: 'Phone', kind: 'phone', otherForm: 0, emptied: 1 },
      { field: 'Email', kind: 'email', otherForm: 1, emptied: 0 },
    ]);
  });

  it.each([
    ['a made-up one goes under .test', 'fake-1@example.invalid', /^fake-1@example\.test$/],
    [
      'one masked by stars, which is no address, becomes one',
      '*****',
      /^user-\w{16}@example\.test$/,
    ],
    ['one the template empties too', null, /^user-\w{16}@example\.test$/],
  ])('writes an address the org takes: %s', async (_case, masked, written) => {
    const { rows } = await mask(
      [{ Id: contact(1), Email: 'jane@acme.example' }],
      () => ({ Email: masked }),
      ({ Email }) =>
        /^[^@]+@[^@]+\.[a-z]{2,4}$/.test(String(Email))
          ? undefined
          : {
              success: false,
              errors: [
                {
                  statusCode: 'INVALID_EMAIL_ADDRESS',
                  message: 'Email: invalid',
                  fields: ['Email'],
                },
              ],
            },
    );

    expect(rows[0].Email).toMatch(written);
  });

  describe('by a rule that names neither, read in the org', () => {
    const row = {
      Id: contact(1),
      Phone: '01 23 45 67 89',
      Email: 'jane@acme.example',
      LastName: 'Doe',
    };
    const masks = (): Row => ({
      Phone: '**********6789',
      Email: 'user-1@example.com',
      LastName: 'Roe',
    });
    const WORDS = 'Write it the way we do';

    /** The points of a run into an org that holds one rule, of this formula, over these fields. */
    const ruled = (formula: string, fields?: FieldOfARefusal[]) => {
      const org = new ValidationRulesOrg([
        { object: 'Contact', name: 'Our_Way', message: WORDS, formula },
      ]);
      const points = new MaskedContactPoints(FIELDS, MASKED, KEY, undefined, {
        objectApiName: 'Contact',
        rules: new RefusingRules(org.reads(fields ? { fields } : {})),
      });
      return { points, org };
    };

    it('has the reads of the rules counted when it is left refused, those a stop came before among them', async () => {
      const refused = (): UpdateAnswer => refusal(WORDS);
      const { points, org } = ruled('NOT(REGEX(Phone, "\\+33 .*"))');
      const whole = await mask([row], masks, refused, { points });
      const stopped = await mask([row], masks, refused, {
        points: ruled('NOT(REGEX(Phone, "\\+33 .*"))').points,
        halted: () => true,
      });
      const taken = await mask([row], masks, () => undefined, { points });
      const named = await mask([row], masks, () => refusal('No phone here', 'Phone'), {
        points: ruled('TRUE').points,
      });

      expect(org.asked).toHaveLength(2);
      expect(whole.tally.rulesRead).toBe(2);
      expect(stopped.tally.rulesRead).toBe(2);
      expect(taken.tally.rulesRead).toBeUndefined();
      // A refusal that names the phone has no rule read.
      expect(named.tally.rulesRead).toBeUndefined();
    });

    it('has only what the rule reads written another way, on whatever field it shows its error', async () => {
      for (const shownOn of [[], ['LastName']]) {
        const { points } = ruled('NOT(REGEX(Phone, "\\+33 .*"))');

        const { rows, calls, tally } = await mask(
          [row],
          masks,
          ({ Phone }) => (Phone === null ? undefined : refusal(WORDS, ...shownOn)),
          { points },
        );

        expect(rows[0]).toEqual({ Id: contact(1), ...masks(), Phone: null });
        for (const [sent] of calls) expect(sent.Email).toBe('user-1@example.com');
        expect(tally.contactPoints?.fields).toEqual([
          { field: 'Phone', kind: 'phone', otherForm: 0, emptied: 1 },
        ]);
      }
    });

    it('is not sent again for a rule that reads neither, and keeps its refusal', async () => {
      const { points, org } = ruled('ISBLANK(LastName)');

      const { calls, answers, tally } = await mask([row], masks, () => refusal(WORDS), { points });

      expect(calls).toEqual([]);
      expect(answers[0].success).toBe(false);
      expect(tally.contactPoints).toBeUndefined();
      expect(org.asked).toHaveLength(2);
    });

    it('has every phone and email written another way, emptied last, for a rule that reads a formula field', async () => {
      for (const shownOn of [[], ['LastName']]) {
        const { points } = ruled('NOT(Email_Is_Fine__c)', [
          { name: 'Email_Is_Fine__c', calculated: true },
        ]);

        const { rows, calls, answers } = await mask(
          [row],
          masks,
          ({ Email }) => (Email === null ? undefined : refusal(WORDS, ...shownOn)),
          { points },
        );

        expect(answers[0].success).toBe(true);
        expect(rows[0]).toMatchObject({ LastName: 'Roe', Email: null });
        expect(calls[0][0]).toMatchObject({
          Email: 'user-1@example.com.test',
          Phone: expect.stringMatching(/^06 39 98 /),
        });
      }
    });

    it('has every phone and email written another way on words of no rule of the org', async () => {
      const { points } = ruled('ISBLANK(LastName)');

      const { rows } = await mask(
        [row],
        masks,
        ({ Phone }) => (FRENCH.test(String(Phone)) ? undefined : refusal('A trigger said no')),
        { points },
      );

      expect(rows[0].LastName).toBe('Roe');
      expect(rows[0].Email).not.toBe('user-1@example.com');
    });
  });

  it('is never given back what it held, a number already kept for fiction included', async () => {
    const original = '+33 6 39 98 12 34';
    const sent: unknown[] = [];

    await mask([{ Id: contact(1), Phone: original }], stars, ({ Phone }) => {
      sent.push(Phone);
      return refusal('No phone here', 'Phone');
    });

    expect(sent.length).toBeGreaterThan(2);
    expect(sent).not.toContain(original);
  });

  it.each([
    ['another field', refusal('Name too short', 'LastName')],
    [
      'a phone and another field',
      {
        success: false,
        errors: [
          ...(refusal(FRENCH_WORDS, 'Phone').errors ?? []),
          { statusCode: 'STRING_TOO_LONG', message: 'Last Name: too long', fields: ['LastName'] },
        ],
      },
    ],
    ['a lock', { success: false, errors: [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'busy' }] }],
  ] as Array<[string, UpdateAnswer]>)(
    'is not sent again when it is refused for %s',
    async (_what, answer) => {
      const { calls } = await mask(
        [{ Id: contact(1), Phone: '01 23 45 67 89', LastName: 'Doe' }],
        (row) => ({ ...stars(row), LastName: 'Roe' }),
        () => answer,
      );

      expect(calls).toEqual([]);
    },
  );

  it('counts how many times one left refused went again, those a stop came before among them, and none of one taken', async () => {
    const originals = [{ Id: contact(1), Phone: '01 23 45 67 89' }];
    const refused = (): UpdateAnswer => refusal('No phone here', 'Phone');
    const taken = await mask([{ ...originals[0], Phone: '+33 1 23 45 67 89' }], stars, wantsFrench);
    const whole = await mask(originals, stars, refused);
    const stopped = await mask(originals, stars, refused, { halted: () => true });

    expect(taken.tally.sentAgain).toBeUndefined();
    expect(whole.calls.length).toBeGreaterThan(1);
    expect(whole.tally.sentAgain).toBe(whole.calls.length);
    // A resume tries them again: as many calls as the run would have sent.
    expect(stopped.calls).toHaveLength(0);
    expect(stopped.tally.sentAgain).toBe(whole.calls.length);
  });

  it('is sent no more once the run is stopped', async () => {
    const { calls, answers } = await mask(
      [{ Id: contact(1), Phone: '01 23 45 67 89' }],
      stars,
      wantsFrench,
      { halted: () => true },
    );

    expect(calls).toEqual([]);
    expect(answers[0].success).toBe(false);
  });

  it('tries first, from then on, the form that had a record taken, and stops trying a refusal nothing cured', async () => {
    const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
    const compact = ({ Phone }: Row): UpdateAnswer | undefined =>
      /^\+33\d{9}$/.test(String(Phone)) ? undefined : refusal('Digits only', 'Phone');
    const rows = (from: number, count: number): Row[] =>
      Array.from({ length: count }, (_, i) => ({
        Id: contact(from + i),
        Phone: `01 23 45 ${String(from + i).padStart(4, '0')}`,
      }));

    const first = await mask(rows(1, 2), stars, compact, { points });
    const second = await mask(rows(3, 2), stars, compact, { points });
    expect(first.calls.length).toBeGreaterThan(1);
    expect(second.calls).toHaveLength(1);

    const closed = (): UpdateAnswer => refusal('This contact is closed');
    const tried = await mask(rows(100, 200), stars, closed, { points });
    const after = await mask(rows(300, 200), stars, closed, { points });
    expect(tried.calls.length).toBeGreaterThan(1);
    expect(after.calls).toEqual([]);
  });

  it.each([
    ['takes an empty phone', (row: Row) => wantsFrench(row)],
    [
      'refuses an empty phone too',
      (row: Row) => (row.Phone === null ? refusal(FRENCH_WORDS, 'Phone') : wantsFrench(row)),
    ],
  ])(
    'tries a layout of its own, however many records of another it was refused in: a rule that %s',
    async (_rule, refuses) => {
      const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
      const older = Array.from({ length: 200 }, (_, i) => ({
        Id: contact(i),
        Phone: `01 23 45 ${pairs(i)}`,
      }));
      const later = Array.from({ length: 50 }, (_, i) => ({
        Id: contact(1000 + i),
        Phone: `+33 1 23 46 ${pairs(i)}`,
      }));

      await mask(older, stars, refuses, { points });
      const { rows, answers, tally } = await mask(later, stars, refuses, { points });

      expect(answers.every(({ success }) => success)).toBe(true);
      for (const { Phone } of rows) expect(Phone).toMatch(/^\+33 6 39 98 \d{2} \d{2}$/);
      expect(tally.contactPoints?.fields).toEqual([
        { field: 'Phone', kind: 'phone', otherForm: 50, emptied: 0 },
      ]);
    },
  );

  it('counts against a form the refusals of its field alone, not a lock met as it went', async () => {
    const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
    const originals = (from: number): Row[] =>
      Array.from({ length: 200 }, (_, i) => ({
        Id: contact(from + i),
        Phone: `+33 1 23 45 ${pairs(i)}`,
      }));
    const busy = {
      success: false,
      errors: [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'busy' }],
    };

    await mask(originals(0), stars, (row) => wantsFrench(row) ?? busy, { points });
    const { answers } = await mask(originals(1000), stars, wantsFrench, { points });

    expect(answers.every(({ success }) => success)).toBe(true);
  });

  it('gives a number to every record, past the ten thousand kept for fiction too, and the same to the same number', async () => {
    const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
    const numbered = (from: number, count: number): Row[] =>
      Array.from({ length: count }, (_, i) => ({
        Id: contact(from + i),
        Phone: `+33 1 2${Math.floor((from + i) / 10_000)} 45 ${pairs((from + i) % 10_000)}`,
      }));

    const taken: Row[] = [];
    for (let from = 0; from < 10_400; from += 200) {
      const { rows } = await mask(numbered(from, 200), stars, wantsFrench, { points });
      taken.push(...rows);
    }
    const again = await mask(numbered(10_300, 1), stars, wantsFrench, { points });

    expect(taken.filter(({ Phone }) => Phone === null)).toEqual([]);
    // The org takes French numbers alone: past the ten thousand, two records may hold one.
    expect(new Set(taken.map(({ Phone }) => Phone)).size).toBeGreaterThanOrEqual(9_990);
    expect(again.rows[0].Phone).toBe(taken[10_300].Phone);
  });

  it('gives each a number of its own past the ten thousand, where the org takes any', async () => {
    const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
    const taken = new Set<unknown>();
    for (let from = 0; from < 10_400; from += 200) {
      const numbered = Array.from({ length: 200 }, (_, i) => ({
        Id: contact(from + i),
        Phone: `+33 1 2${Math.floor((from + i) / 10_000)} 45 ${pairs((from + i) % 10_000)}`,
      }));
      const { rows } = await mask(
        numbered,
        stars,
        ({ Phone }) => (/\*/.test(String(Phone)) ? refusal(FRENCH_WORDS, 'Phone') : undefined),
        { points },
      );
      for (const { Phone } of rows) taken.add(Phone);
    }

    expect(taken.size).toBe(10_400);
    expect(taken.has(null)).toBe(false);
  });

  it('gives another number to a record that held one kept for fiction, as an earlier masking left it', async () => {
    const originals = Array.from({ length: 200 }, (_, i) => ({
      Id: contact(i),
      Phone: ['+33 6 39 98 ', '+33 (0)6 39 98 ', '0033 6 39 98 '][i % 3] + pairs(i),
    }));

    const { rows, answers, tally } = await mask(originals, stars, ({ Phone }) =>
      /^(\+|00)33 (\(0\))?\d( \d\d){4}$/.test(String(Phone))
        ? undefined
        : refusal(FRENCH_WORDS, 'Phone'),
    );

    expect(answers.every(({ success }) => success)).toBe(true);
    for (const [at, { Phone }] of rows.entries()) {
      expect(Phone).toMatch(/^(\+|00)33 (\(0\))?6 39 98 \d{2} \d{2}$/);
      expect(Phone).not.toBe(originals[at].Phone);
    }
    expect(tally.contactPoints?.fields).toEqual([
      { field: 'Phone', kind: 'phone', otherForm: 200, emptied: 0 },
    ]);
  });

  it('counts those taken before a call that breaks', async () => {
    const points = new MaskedContactPoints(FIELDS, MASKED, KEY);
    const tally: Pick<MaskingTally, 'contactPoints'> = {};
    const originals = [
      { Id: contact(1), Phone: '+33 1 23 45 67 89' },
      { Id: contact(2), Phone: '(415) 555-2671' },
    ];
    const rows: Row[] = originals.map((row) => ({ Id: row.Id, ...stars(row) }));
    const answers = rows.map((row) => wantsFrench(row) ?? { success: true });
    let calls = 0;

    await expect(
      points.sendAgain(
        rows,
        answers,
        (id) => originals.find((row) => row.Id === id),
        async (sent) => {
          calls += 1;
          if (calls === 2) throw new Error('socket hang up');
          return sent.map((row) => wantsFrench(row) ?? { success: true });
        },
        () => false,
        tally,
      ),
    ).rejects.toThrow('socket hang up');

    expect(answers.map(({ success }) => success)).toEqual([true, false]);
    expect(tally.contactPoints?.otherFormIds).toEqual([contact(1)]);
  });

  it('is said field by field, with what the records hold instead', () => {
    const tally = {
      objectApiName: 'Contact',
      contactPoints: {
        fields: [
          { field: 'Phone', kind: 'phone', otherForm: 240, emptied: 10 },
          { field: 'Email', kind: 'email', otherForm: 3, emptied: 0 },
        ],
        otherFormIds: [],
        emptiedIds: [],
      },
    } as unknown as MaskingTally;

    expect(contactPointsSentence([tally])).toBe(
      ' The org refused what the template writes in some fields, so another value was written: ' +
        'Contact.Phone, 240 record(s) hold a number kept for fiction, 10 record(s) hold nothing there; ' +
        'Contact.Email, 3 record(s) hold another unreachable address.',
    );
    expect(contactPointsSentence([{ objectApiName: 'Contact' } as MaskingTally])).toBe('');
  });
});
