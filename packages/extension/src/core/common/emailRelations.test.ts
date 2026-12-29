import { describe, expect, it, vi } from 'vitest';

import {
  EMAIL_RELATION_UNTIED,
  emailRelationReads,
  emailRelationUntied,
  readsOfRelations,
  refusedForWantOfAnAddress,
  settleEmailRelations,
  settlingReads,
  untiedRelations,
} from './emailRelations.js';
import type { SoqlQuery } from './platformRecords.js';

const EMAIL = '02s000000000001AAA';
const CONTACT = '003000000000001AAA';

/** A relation of the email, as a run is about to send it. */
const relation = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  EmailMessageId: EMAIL,
  RelationId: CONTACT,
  RelationType: 'ToAddress',
  RelationAddress: 'kim@example.com',
  ...over,
});

/** A target whose relations are `rows`. */
const target = (...rows: Record<string, unknown>[]) => vi.fn<SoqlQuery>(async () => rows);

describe('settleEmailRelations', () => {
  it('keeps the address the email holds a relation of, which the platform ties', async () => {
    const row = relation({ RelationAddress: ' Kim@Example.com ' });
    const query = target({
      Id: '0CZ1',
      EmailMessageId: EMAIL,
      RelationId: null,
      RelationType: 'ToAddress',
      RelationAddress: 'kim@example.com',
    });

    expect(await settleEmailRelations(query, [row])).toEqual({
      held: new Map(),
      untied: new Map(),
    });
    expect(row).toEqual(relation({ RelationAddress: ' Kim@Example.com ' }));
  });

  it('takes out an address the email holds no relation of, or holds as another kind', async () => {
    const other = relation({ RelationAddress: 'lee@example.com' });
    const cc = relation({ RelationType: 'CcAddress' });
    const query = target({
      Id: '0CZ1',
      EmailMessageId: EMAIL,
      RelationId: '',
      RelationType: 'ToAddress',
      RelationAddress: 'kim@example.com',
    });

    await settleEmailRelations(query, [other, cc]);

    expect(other).toEqual({
      EmailMessageId: EMAIL,
      RelationId: CONTACT,
      RelationType: 'ToAddress',
    });
    expect(cc).not.toHaveProperty('RelationAddress');
  });

  it('gives a relation the form its address went in under, the target having refused the first for the email', async () => {
    const byAddress = (type: string, address: string) => ({
      Id: `0CZ${type}`,
      EmailMessageId: EMAIL,
      RelationId: null,
      RelationType: type,
      RelationAddress: address,
    });
    const other = relation({ RelationAddress: 'kim@example.com.invalid' });
    const exact = relation({
      RelationType: 'CcAddress',
      RelationAddress: 'kim@example.com.invalid',
    });
    const reachable = relation({ RelationType: 'BccAddress', RelationAddress: 'kim@example.com' });
    const query = target(
      byAddress('ToAddress', 'Kim@example.com.test'),
      byAddress('CcAddress', 'kim@example.com.test'),
      byAddress('CcAddress', 'kim@example.com.invalid'),
      byAddress('BccAddress', 'kim@example.com.test'),
    );

    await settleEmailRelations(query, [other, exact, reachable]);

    expect(other['RelationAddress']).toBe('Kim@example.com.test');
    expect(exact['RelationAddress']).toBe('kim@example.com.invalid');
    // An address somebody holds is no form of one that reaches nobody.
    expect(reachable).not.toHaveProperty('RelationAddress');
  });

  it('finds the relation the target ties to the same record, by either length of its id', async () => {
    const query = target({
      Id: '0CZ1',
      EmailMessageId: EMAIL,
      RelationId: CONTACT.slice(0, 15),
      RelationType: 'ToAddress',
      RelationAddress: 'kim@example.com',
    });

    const { held } = await settleEmailRelations(query, [
      relation({ RelationId: '003000000000002AAA' }),
      relation(),
      relation({ RelationType: 'CcAddress' }),
    ]);

    expect(held).toEqual(new Map([[1, '0CZ1']]));
  });

  it('asks about 200 emails at a time, once each, and about none when no row names one', async () => {
    const query = target();
    const rows = Array.from({ length: 402 }, (_, i) =>
      relation({ EmailMessageId: `02s${String(i % 201).padStart(12, '0')}` }),
    );
    const askedOfEmails = () =>
      query.mock.calls.filter(([soql]) => soql.includes('FROM EmailMessageRelation')).length;

    await settleEmailRelations(query, rows);
    expect(askedOfEmails()).toBe(2);

    query.mockClear();
    await settleEmailRelations(query, [relation({ EmailMessageId: undefined })]);
    expect(askedOfEmails()).toBe(0);
  });

  describe('of a relation the email holds no address for', () => {
    const LEE = '003000000000002AAA';
    const AGENT = '005000000000001AAA';
    const elsewhere = (RelationId: string) =>
      relation({ RelationId, RelationAddress: 'elsewhere@example.com' });

    /** A target that holds these addresses, by the record, and one relation of the email. */
    const holding = (emails: Readonly<Record<string, string | null>>) =>
      vi.fn<SoqlQuery>(async (soql) =>
        soql.includes('FROM EmailMessageRelation')
          ? [{ ...relation({ RelationId: null }), Id: '0CZ1' }]
          : Object.entries(emails).flatMap(([Id, Email]) =>
              soql.includes(Id) ? [{ Id, Email }] : [],
            ),
      );

    it('leaves to the platform the one whose record has none in the target either', async () => {
      const query = holding({ [CONTACT]: null, [LEE]: 'lee@example.com', [AGENT]: ' ' });
      const rows = [
        elsewhere(CONTACT),
        elsewhere(LEE),
        elsewhere(AGENT),
        relation({ RelationId: '003000000000003AAA' }),
      ];

      const { held, untied } = await settleEmailRelations(query, rows);

      const why = emailRelationUntied('address');
      expect([...untied]).toEqual([
        [0, why],
        [2, why],
      ]);
      expect(held.size).toBe(0);
      expect(rows[1]).not.toHaveProperty('RelationAddress');
      // The one the email holds the address of asks nothing of its record.
      expect(query.mock.calls.slice(1).map(([soql]) => soql)).toEqual([
        `SELECT Id, Email FROM Contact WHERE Id IN ('${CONTACT}', '${LEE}')`,
        `SELECT Id, Email FROM User WHERE Id IN ('${AGENT}')`,
      ]);
    });

    it('sends the one whose record is not found, or not read, for the target to answer', async () => {
      const unread = vi.fn<SoqlQuery>(async (soql) => {
        if (soql.includes('FROM Contact')) throw new Error('INSUFFICIENT_ACCESS');
        return [];
      });

      expect((await settleEmailRelations(holding({}), [elsewhere(LEE)])).untied.size).toBe(0);
      expect((await settleEmailRelations(unread, [elsewhere(LEE)])).untied.size).toBe(0);
      expect(unread).toHaveBeenCalledTimes(2);
    });

    it('gives an address the email holds once to one relation, the next going by its record', async () => {
      const query = holding({ [LEE]: 'lee@example.com' });
      const rows = [relation(), relation({ RelationId: LEE })];

      expect((await settleEmailRelations(query, rows)).untied.size).toBe(0);
      expect(rows.map((row) => row['RelationAddress'])).toEqual(['kim@example.com', undefined]);
    });

    it('says nothing of it in a simulation, whose emails the target does not hold yet', async () => {
      const query = holding({ [CONTACT]: null });

      expect((await settleEmailRelations(query, [elsewhere(CONTACT)], true)).untied.size).toBe(0);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  it('takes the relation the email holds of an address for one by that address alone, once a record had its own', async () => {
    const query = target(
      { ...relation({ RelationId: null }), Id: '0CZ1' },
      { ...relation({ RelationId: null, RelationAddress: 'lee@example.com' }), Id: '0CZ2' },
    );
    const alone = (RelationAddress: string) => relation({ RelationId: null, RelationAddress });
    const rows = [alone('lee@example.com'), alone('kim@example.com'), relation()];

    const { held, untied } = await settleEmailRelations(query, rows);

    expect([...held]).toEqual([[0, '0CZ2']]);
    expect(untied.size).toBe(0);
    expect(rows[1]['RelationAddress']).toBe('kim@example.com');
    expect(rows[2]['RelationAddress']).toBe('kim@example.com');
  });
});

describe('refusedForWantOfAnAddress', () => {
  const refusal =
    'INVALID_EMAIL_ADDRESS: Lee does not have an accessible email address. [ToAddress]';

  it('is a relation of an email refused with that code, whatever its words', () => {
    expect(refusedForWantOfAnAddress('EmailMessageRelation', [refusal])).toBe(true);
    expect(
      refusedForWantOfAnAddress('EmailMessageRelation', ['INVALID_EMAIL_ADDRESS: Adresse absente']),
    ).toBe(true);
    expect(refusedForWantOfAnAddress('EmailMessageRelation', ['INVALID_OPERATION: no'])).toBe(
      false,
    );
    expect(refusedForWantOfAnAddress('EmailMessageRelation', [])).toBe(false);
    // A contact refused so holds the address refused itself.
    expect(refusedForWantOfAnAddress('Contact', [refusal])).toBe(false);
  });
});

describe('untiedRelations', () => {
  const SOURCE = '003SRC000000001AAA';
  const USER = '005SRC000000001AAA';

  it('leaves alone a relation that names the copy of its contact, and asks nothing', async () => {
    const query = target();
    const sent = relation();

    expect(await untiedRelations([{ sent, read: SOURCE }], query)).toEqual(new Map());
    expect(sent).toEqual(relation());
    expect(query).not.toHaveBeenCalled();
  });

  it('ties a relation with no copy to the record the target holds under the same id', async () => {
    const query = vi.fn<SoqlQuery>(async (soql) =>
      soql.includes('FROM User') ? [{ Id: USER }] : [],
    );
    const cleared = relation({ RelationId: null });
    const asRead = relation({ RelationId: SOURCE });
    const agent = relation({ RelationId: undefined });

    const untied = await untiedRelations(
      [
        { sent: cleared, read: SOURCE },
        { sent: asRead, read: SOURCE },
        { sent: agent, read: USER },
      ],
      query,
    );

    expect([...untied]).toEqual([
      [0, EMAIL_RELATION_UNTIED],
      [1, EMAIL_RELATION_UNTIED],
    ]);
    expect(agent['RelationId']).toBe(USER);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id FROM Contact WHERE Id IN ('${SOURCE}')`,
      `SELECT Id FROM User WHERE Id IN ('${USER}')`,
    ]);
  });

  it('sends as read an id the target could not be asked about, for the target to answer', async () => {
    const query = vi.fn<SoqlQuery>(async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    });
    const sent = relation({ RelationId: null });

    expect(await untiedRelations([{ sent, read: SOURCE }], query)).toEqual(new Map());
    expect(sent['RelationId']).toBe(SOURCE);
  });

  it('ties nothing under a name no org gives an id, or when the run does not send whom', async () => {
    const query = target();

    const untied = await untiedRelations(
      [{ sent: relation({ RelationId: '' }), read: 'Contact-000001' }],
      query,
    );
    const notCarried = await untiedRelations([{ sent: relation(), read: SOURCE }], query, false);

    expect(untied.get(0)).toBe(EMAIL_RELATION_UNTIED);
    expect(notCarried.get(0)).toEqual({ rows: EMAIL_RELATION_UNTIED.rows });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('the reads that settle relations', () => {
  it('are none for no relation, and one a statement of 200 past them', () => {
    expect([0, 200, 201].map(settlingReads)).toEqual([0, 4, 6]);
    expect([0, 200, 201].map(emailRelationReads)).toEqual([0, 7, 10]);
  });

  it('are, of relations in hand, those of whom they name beside the records the run copies', () => {
    const relations = Array.from({ length: 201 }, (_, i) => ({
      EmailMessageId: '02s000000000001AAA',
      RelationId: `003${String(i).padStart(12, '0')}AAA`,
    }));
    const contacts = new Set(relations.map((row) => row.RelationId));

    expect(readsOfRelations([], contacts)).toBe(0);
    // Their addresses are asked of the copies too.
    expect(readsOfRelations(relations, contacts)).toBe(1 + 2);
    expect(readsOfRelations(relations, new Set())).toBe(1 + 2 + 2);
    expect(readsOfRelations([{ ...relations[0], RelationId: null }], new Set())).toBe(1);
  });
});
