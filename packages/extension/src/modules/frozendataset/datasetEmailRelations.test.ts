import { describe, expect, it } from 'vitest';
import { emailRelationUntied } from '../../core/common/emailRelations.js';
import { RowsLeftToThePlatform, leftToThePlatformNote } from '../../core/common/platformRecords.js';
import {
  leaveOutUntiedRelations,
  leaveOutUntypedRelation,
  relationsLeftWithoutAddress,
  relationsTiedToNobody,
  tiesToSend,
  relationsWithoutAddress,
  takeAsSettled,
  tiesAnEmail,
} from './datasetEmailRelations.js';

const RELATION = 'EmailMessageRelation';

/** What was said of the relations left out. */
const saidOf = (left: RowsLeftToThePlatform): string[] =>
  left.counts(RELATION).map(({ why, count }) => leftToThePlatformNote(count, why));

describe('tiesAnEmail', () => {
  it('names the lookup of a relation at its contact, and no other', () => {
    expect(tiesAnEmail(RELATION, 'RelationId')).toBe(true);
    expect(tiesAnEmail(RELATION, 'EmailMessageId')).toBe(false);
    expect(tiesAnEmail('TaskRelation', 'RelationId')).toBe(false);
  });
});

describe('leaveOutUntiedRelations', () => {
  it('takes out the relations at a record the dataset does not hold', () => {
    const relations = new Map<string, Record<string, unknown>>([
      ['r1', { RelationId: 'c1' }],
      ['r2', { RelationId: 'u1' }],
      ['r3', { RelationId: 'l1' }],
    ]);
    const left = new RowsLeftToThePlatform();

    leaveOutUntiedRelations(
      new Map([
        [RELATION, relations],
        ['Contact', new Map([['c1', {}]])],
        ['Lead', new Map([['l1', {}]])],
      ]),
      left,
    );

    expect([...relations.keys()]).toEqual(['r1', 'r3']);
    expect(saidOf(left)).toEqual([
      expect.stringContaining('1 email relation tied to nobody: the dataset does not hold'),
    ]);
  });

  it('has nothing to say of a dataset without them', () => {
    const left = new RowsLeftToThePlatform();
    leaveOutUntiedRelations(new Map([['Contact', new Map([['c1', {}]])]]), left);
    expect(left.counts()).toEqual([]);
  });
});

describe('relationsLeftWithoutAddress', () => {
  const relation = (n: number, fields: Record<string, unknown>) => ({
    referenceId: `${RELATION}-00000${n}`,
    fields: { EmailMessageId: 'EmailMessage-000001', RelationType: 'ToAddress', ...fields },
  });
  const email = (n: number, fields: Record<string, unknown>) => ({
    referenceId: `EmailMessage-00000${n}`,
    fields,
  });
  const contacts = [
    { referenceId: 'Contact-000001', fields: { Email: 'kim@example.com' } },
    { referenceId: 'Contact-000002', fields: { LastName: 'Lee' } },
  ];
  const left = (
    relations: ReturnType<typeof relation>[],
    emails: ReturnType<typeof email>[],
    reused: string[] = [],
  ) => [
    ...relationsLeftWithoutAddress(
      new Map([
        [RELATION, relations],
        ['EmailMessage', emails],
        ['Contact', contacts],
      ]),
      new Set(reused),
    ),
  ];
  const kim = { RelationId: 'Contact-000001', RelationAddress: 'kim@example.com' };

  it('names those of an address their email goes in without, each by its own email', () => {
    const emails = [
      email(1, { CcAddress: 'kim@example.com' }),
      email(2, { ToAddress: 'Kim <kim@example.com>' }),
    ];

    expect(
      left(
        [relation(1, kim), relation(2, { ...kim, EmailMessageId: 'EmailMessage-000002' })],
        emails,
      ),
    ).toEqual([`${RELATION}-000001`]);
  });

  it('goes by whom one names when it gives no address', () => {
    const emails = [email(1, { ToAddress: 'kim@example.com' })];
    const without = (contact: string) => ({ RelationId: contact, RelationAddress: null });

    expect(
      left(
        [relation(1, without('Contact-000001')), relation(2, without('Contact-000002'))],
        emails,
      ),
    ).toEqual([`${RELATION}-000002`]);
  });

  it('names none of an email the target holds, nor of a kind no list holds', () => {
    const emails = [email(1, {})];

    expect(left([relation(1, kim)], emails, ['EmailMessage-000001'])).toEqual([]);
    expect(left([relation(1, { ...kim, RelationType: 'OtherAddress' })], emails)).toEqual([]);
  });
});

describe('relationsTiedToNobody', () => {
  const relation = (n: number, RelationId: string) => ({
    referenceId: `${RELATION}-00000${n}`,
    fields: {
      EmailMessageId: 'EmailMessage-000001',
      RelationId,
      RelationType: 'CcAddress',
      RelationAddress: 'kim@example.com',
    },
  });
  /** A load of an email that goes in without its addresses copied to, and of one contact. */
  const sent = new Map([
    ['EmailMessage', [{ referenceId: 'EmailMessage-000001', fields: {} }]],
    ['Contact', [{ referenceId: 'Contact-000001', fields: {} }]],
    [
      RELATION,
      [
        relation(1, 'Contact-000001'),
        relation(2, 'Contact-000002'),
        relation(3, 'Contact-000003'),
        relation(4, 'Contact-000003'),
      ],
    ],
  ]);
  const reused = new Set(['Contact-000002', `${RELATION}-000004`]);

  it('names those of somebody the load neither sends nor links', () => {
    expect([...relationsTiedToNobody(sent, reused)]).toEqual([`${RELATION}-000003`]);
    expect([...relationsTiedToNobody(new Map(), reused)]).toEqual([]);
  });

  it('tells them apart from those of an address their email goes in without', () => {
    expect([...relationsLeftWithoutAddress(sent, reused)]).toEqual([
      `${RELATION}-000001`,
      `${RELATION}-000002`,
    ]);
  });
});

describe('leaveOutUntypedRelation', () => {
  const record = (fields: Record<string, unknown>) => ({ referenceId: 'r1', fields });

  it('leaves out one tied to somebody without its type, and says which rule keeps it', () => {
    const left = new RowsLeftToThePlatform();

    expect(leaveOutUntypedRelation(RELATION, record({ RelationId: 'c1' }), left)).toBe(true);
    expect(saidOf(left)[0]).toContain('with rules that keep EmailMessageRelation.RelationType');
  });

  it('leaves the others alone', () => {
    const left = new RowsLeftToThePlatform();
    const typed = record({ RelationId: 'c1', RelationType: 'ToAddress' });

    expect(leaveOutUntypedRelation(RELATION, typed, left)).toBe(false);
    expect(leaveOutUntypedRelation(RELATION, record({ RelationId: '' }), left)).toBe(false);
    expect(leaveOutUntypedRelation('TaskRelation', record({ RelationId: 'c1' }), left)).toBe(false);
    expect(left.counts()).toEqual([]);
  });
});

describe('relationsWithoutAddress', () => {
  it('counts those that name somebody and give no address, emptied or left out', () => {
    const records = [
      { RelationId: 'Contact-000001', RelationAddress: 'kim@example.com' },
      { RelationId: 'Contact-000001', RelationAddress: '' },
      { RelationId: 'Contact-000002' },
      { RelationId: null },
    ].map((fields, i) => ({ referenceId: `r${i}`, fields }));

    expect(relationsWithoutAddress([{ objectApiName: RELATION, records }])).toBe(2);
    expect(relationsWithoutAddress([{ objectApiName: 'TaskRelation', records }])).toBe(0);
  });
});

describe('tiesToSend', () => {
  const rows = [
    { referenceId: 'r1', fields: { RelationId: 'Contact-000001' } },
    { referenceId: 'r2', fields: { RelationId: 'Contact-000002' } },
  ];
  const inTarget = new Map([['Contact-000001', '003000000000001AAA']]);

  it('sends the relations whose contact is in the target, and leaves the others', () => {
    const left = new RowsLeftToThePlatform();

    expect(tiesToSend(RELATION, rows, inTarget, left)).toEqual([rows[0]]);
    expect(saidOf(left)).toEqual([
      expect.stringContaining('1 email relation tied to nobody: no match was found in the target'),
    ]);
  });

  it('leaves those of an address their email goes in without, once its task is written', () => {
    const left = new RowsLeftToThePlatform();
    const of = (n: number, RelationType: string) => ({
      referenceId: `r${n}`,
      fields: { RelationId: 'Contact-000001', EmailMessageId: `e${n}`, RelationType },
    });
    const relations = [of(1, 'CcAddress'), of(2, 'CcAddress')];
    const waiting = [{ referenceId: 'e1', fields: { ToAddress: 'kim@example.com' } }];

    expect(tiesToSend(RELATION, relations, inTarget, left, waiting)).toEqual([relations[1]]);
    expect(saidOf(left)).toEqual([expect.stringContaining('1 email relation not written')]);
  });

  it('sends every row of another object', () => {
    const left = new RowsLeftToThePlatform();

    expect(tiesToSend('TaskRelation', rows, new Map(), left)).toEqual(rows);
    expect(left.counts()).toEqual([]);
  });
});

describe('takeAsSettled', () => {
  const rowsOf = (...addresses: string[]) =>
    addresses.map((RelationAddress, i) => ({
      referenceId: `r${i + 1}`,
      fields: { RelationId: 'Contact-000001', RelationAddress } as Record<string, unknown>,
    }));

  it('gives each relation the address it was settled with, and takes out those the target could not take', () => {
    const left = new RowsLeftToThePlatform();
    const rows = rowsOf('a@example.com', 'b@example.com.invalid', 'c@example.com', 'd@example.com');

    takeAsSettled(
      RELATION,
      rows,
      [
        { RelationAddress: 'a@example.com' },
        { RelationAddress: 'b@example.com.test' },
        { RelationAddress: 'c@example.com' },
        { RelationAddress: 'd@example.com' },
      ],
      new Map([[2, emailRelationUntied('address')]]),
      left,
    );

    expect(rows).toEqual([
      {
        referenceId: 'r1',
        fields: { RelationId: 'Contact-000001', RelationAddress: 'a@example.com' },
      },
      {
        referenceId: 'r2',
        fields: { RelationId: 'Contact-000001', RelationAddress: 'b@example.com.test' },
      },
      {
        referenceId: 'r4',
        fields: { RelationId: 'Contact-000001', RelationAddress: 'd@example.com' },
      },
    ]);
    expect(left.has('r3')).toBe(true);
    expect(saidOf(left)).toEqual([
      expect.stringContaining('email in the target does not hold its address'),
    ]);
  });

  it('leaves the rows of another object as they are', () => {
    const rows = rowsOf('a@example.com');
    takeAsSettled('TaskRelation', rows, [{}], new Map(), new RowsLeftToThePlatform());
    expect(rows).toEqual(rowsOf('a@example.com'));
  });
});
