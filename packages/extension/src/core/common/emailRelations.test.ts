import { describe, expect, it, vi } from 'vitest';

import {
  EMAIL_RELATION_UNTIED,
  emailRelationReads,
  emailRelationUntied,
  readsOfRelations,
  refusedForWantOfAnAddress,
  hasTheListOf,
  listsItsAddress,
  listsOnly,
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
    const held = [
      byAddress('ToAddress', 'Kim@example.com.test'),
      byAddress('CcAddress', 'kim@example.com.test'),
      byAddress('CcAddress', 'kim@example.com.invalid'),
      byAddress('BccAddress', 'kim@example.com.test'),
    ];
    const query = vi.fn<SoqlQuery>(async (soql) =>
      soql.includes('FROM EmailMessage ')
        ? [{ Id: EMAIL, BccAddress: 'kim@example.com.test' }]
        : held,
    );

    const { untied } = await settleEmailRelations(query, [other, exact, reachable]);

    expect(other['RelationAddress']).toBe('Kim@example.com.test');
    expect(exact['RelationAddress']).toBe('kim@example.com.invalid');
    // An address somebody holds is no form of one that reaches nobody.
    expect([...untied]).toEqual([[2, emailRelationUntied('address')]]);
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

  describe('of an address the email holds no relation of', () => {
    const LEE = '003000000000002AAA';
    const NOT_HELD = emailRelationUntied('address');
    const elsewhere = (over: Record<string, unknown> = {}) =>
      relation({ RelationAddress: 'elsewhere@example.com', ...over });

    /** A target whose email holds one relation, by address alone, and lists `lists`. */
    const holding = (lists: Record<string, unknown> = { ToAddress: 'kim@example.com' }) =>
      vi.fn<SoqlQuery>(async (soql) =>
        soql.includes('FROM EmailMessageRelation')
          ? [{ ...relation({ RelationId: null }), Id: '0CZ1' }]
          : [{ Id: EMAIL, ...lists }],
      );

    it('sends none, as the target would refuse it and every other of its call, and says why', async () => {
      const query = holding();
      const rows = [
        elsewhere(),
        relation({ RelationType: 'CcAddress' }),
        relation({ RelationId: LEE, RelationAddress: 'lee@example.com' }),
        relation(),
      ];

      const { held, untied } = await settleEmailRelations(query, rows);

      expect([...untied]).toEqual([
        [0, NOT_HELD],
        [1, NOT_HELD],
        [2, NOT_HELD],
      ]);
      expect(held.size).toBe(0);
      // Whether whom it names has an email address of its own changes nothing: it is not asked.
      expect(query.mock.calls.slice(1).map(([soql]) => soql)).toEqual([
        `SELECT Id, ToAddress, CcAddress FROM EmailMessage WHERE Id IN ('${EMAIL}')`,
      ]);
    });

    it('sends a second record of an address with it, whatever its case, and asks nothing more for it', async () => {
      const query = holding();
      const rows = [
        relation(),
        relation({ RelationId: LEE, RelationAddress: 'KIM@example.com' }),
        relation({ RelationId: '003000000000003AAA' }),
      ];

      expect((await settleEmailRelations(query, rows)).untied.size).toBe(0);
      expect(rows.map((row) => row['RelationAddress'])).toEqual([
        'kim@example.com',
        'KIM@example.com',
        'kim@example.com',
      ]);
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('sends the one of an address its email ties to another record already, with it', async () => {
      const query = vi.fn<SoqlQuery>(async () => [{ ...relation(), Id: '0CZ1' }]);
      const lee = relation({ RelationId: LEE });

      expect(await settleEmailRelations(query, [relation(), lee])).toEqual({
        held: new Map([[0, '0CZ1']]),
        untied: new Map(),
      });
      expect(lee['RelationAddress']).toBe('kim@example.com');
    });

    it('sends the one of an address its email lists all the same, the relation of it deleted since', async () => {
      const query = holding({
        ToAddress: 'kim@example.com; Lee <Lee@example.com>',
        CcAddress: 'max@example.com.test',
      });
      const lee = relation({ RelationId: LEE, RelationAddress: 'lee@example.com' });
      const max = relation({
        RelationType: 'CcAddress',
        RelationAddress: 'max@example.com.invalid',
      });

      expect((await settleEmailRelations(query, [lee, max])).untied.size).toBe(0);
      expect(lee['RelationAddress']).toBe('lee@example.com');
      expect(max['RelationAddress']).toBe('max@example.com.test');
    });

    describe('and whose own list the target does not let be read', () => {
      /** {@link holding}, the user of the run not being shown some of the lists. */
      const hiding = (hidden: readonly string[], lists?: Record<string, unknown>) => {
        const query = holding(lists);
        return vi.fn<SoqlQuery>(async (soql) => {
          const list = soql.includes('FROM EmailMessage ') && hidden.find((l) => soql.includes(l));
          if (list) throw new Error(`No such column '${list}' on entity 'EmailMessage'`);
          return query(soql);
        });
      };
      const listsAsked = (query: ReturnType<typeof hiding>) =>
        query.mock.calls.flatMap(
          ([soql]) => /^SELECT Id, (.+) FROM EmailMessage /.exec(soql)?.[1] ?? [],
        );

      it('goes as read, for the target to answer', async () => {
        const query = hiding(['ToAddress']);
        const row = elsewhere();

        expect((await settleEmailRelations(query, [row])).untied.size).toBe(0);
        expect(row).toEqual(elsewhere());
        expect(listsAsked(query)).toEqual(['ToAddress']);
      });

      it('is told from those of a list that is read, which is asked for alone', async () => {
        const query = hiding(['BccAddress'], { ToAddress: 'lee@example.com' });
        const lee = relation({ RelationId: LEE, RelationAddress: 'lee@example.com' });
        const blind = elsewhere({ RelationType: 'BccAddress' });

        const { untied } = await settleEmailRelations(query, [lee, elsewhere(), blind]);

        expect([...untied]).toEqual([[1, NOT_HELD]]);
        expect(listsAsked(query)).toEqual(['ToAddress, BccAddress', 'ToAddress', 'BccAddress']);
      });

      it('costs one more request a list, however many emails are asked about', async () => {
        const query = hiding(['CcAddress']);
        const rows = Array.from({ length: 402 }, (_, i) =>
          elsewhere({
            EmailMessageId: `02s${String(Math.floor(i / 2)).padStart(12, '0')}`,
            RelationType: i % 2 === 0 ? 'ToAddress' : 'CcAddress',
          }),
        );

        await settleEmailRelations(query, rows);

        expect(listsAsked(query)).toEqual([
          'ToAddress, CcAddress',
          'ToAddress',
          'CcAddress',
          'ToAddress',
        ]);
      });

      it('is one whose email the target does not answer for, too', async () => {
        const query = vi.fn<SoqlQuery>(async () => []);

        expect((await settleEmailRelations(query, [elsewhere()])).untied.size).toBe(0);
      });
    });

    it('asks nothing more of an email whose relations tell of every address', async () => {
      const query = holding();
      await settleEmailRelations(query, [relation()]);
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('sends none by address alone either, but one its email lists, for the target to answer', async () => {
      const alone = (RelationAddress: string) => relation({ RelationId: null, RelationAddress });
      const query = holding({ ToAddress: 'kim@example.com; lee@example.com' });
      const rows = [alone('kim@example.com'), alone('lee@example.com'), alone('max@example.com')];

      const { held, untied } = await settleEmailRelations(query, rows);

      expect([...held]).toEqual([[0, '0CZ1']]);
      expect([...untied]).toEqual([[2, NOT_HELD]]);
    });

    it('sends as read the one of no address of the email’s own, or of no email', async () => {
      const query = holding();
      const other = elsewhere({ RelationType: 'OtherAddress' });
      const adrift = elsewhere({ EmailMessageId: undefined });

      expect((await settleEmailRelations(query, [other, adrift])).untied.size).toBe(0);
      expect(other['RelationAddress']).toBe('elsewhere@example.com');
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('says nothing of it in a simulation, whose emails the target does not hold yet', async () => {
      const query = holding();

      expect((await settleEmailRelations(query, [elsewhere()], true)).untied.size).toBe(0);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  describe('of a relation that gives no address, its field out of the run', () => {
    const LEE = '003000000000002AAA';
    const LEAD = '00Q000000000001AAA';
    const without = (over: Record<string, unknown> = {}) =>
      relation({ RelationAddress: undefined, ...over });

    /** A target whose email lists `ToAddress`, and holds a relation of each; `people` are the `Email` of its records. */
    const holding = (ToAddress: readonly string[], people: Record<string, string | null>) =>
      vi.fn<SoqlQuery>(async (soql) => {
        if (soql.includes('FROM EmailMessageRelation')) {
          return ToAddress.map((address, at) => ({
            ...relation({ RelationId: null, RelationAddress: address }),
            Id: `0CZ${at}`,
          }));
        }
        if (soql.includes('FROM EmailMessage ')) return [{ Id: EMAIL, ToAddress: null }];
        return Object.entries(people).flatMap(([Id, Email]) =>
          soql.includes(`'${Id}'`) ? [{ Id, Email }] : [],
        );
      });

    it('takes that of whom it names, as the email holds it, and asks for each object once', async () => {
      const query = holding(['Kim@example.com', 'lee@example.com.test'], {
        [CONTACT]: 'kim@example.com',
        [LEE]: 'kim@example.com',
        [LEAD]: 'lee@example.com.invalid',
      });
      const rows = [without(), without({ RelationId: LEE }), without({ RelationId: LEAD })];

      expect(await settleEmailRelations(query, rows)).toEqual({
        held: new Map(),
        untied: new Map(),
      });
      expect(rows.map((row) => row['RelationAddress'])).toEqual([
        'Kim@example.com',
        'Kim@example.com',
        'lee@example.com.test',
      ]);
      expect(query.mock.calls.slice(1).map(([soql]) => soql)).toEqual([
        `SELECT Id, Email FROM Contact WHERE Id IN ('${CONTACT}', '${LEE}')`,
        `SELECT Id, Email FROM Lead WHERE Id IN ('${LEAD}')`,
      ]);
    });

    it('is not sent where the email does not hold it, nor where whom it names has none', async () => {
      const query = holding(['kim@example.com'], { [CONTACT]: 'moved@example.com', [LEE]: null });

      const { untied } = await settleEmailRelations(query, [
        without(),
        without({ RelationId: LEE }),
      ]);

      expect([...untied].sort(([a], [b]) => a - b)).toEqual([
        [0, emailRelationUntied('address')],
        [1, emailRelationUntied('address')],
      ]);
    });

    it.each([
      ['does not answer for whom it names', async () => []],
      [
        'does not let their address be read',
        async () => Promise.reject(new Error("No such column 'Email' on entity 'Contact'")),
      ],
    ])('goes as read where the target %s, for it to answer', async (_, people) => {
      const query = holding(['kim@example.com'], {});
      const row = without();

      const { untied } = await settleEmailRelations(
        (soql) => (soql.includes('FROM Contact') ? people() : query(soql)),
        [row],
      );

      expect(untied.size).toBe(0);
      expect(row).toEqual(without());
    });

    it('asks nobody’s address of one the target ties already, nor in a simulation', async () => {
      const tiedAlready = vi.fn<SoqlQuery>(async () => [{ ...relation(), Id: '0CZ1' }]);
      const query = holding([], {});

      const { held } = await settleEmailRelations(tiedAlready, [without()]);
      const { untied } = await settleEmailRelations(query, [without()], true);

      expect(held).toEqual(new Map([[0, '0CZ1']]));
      expect(untied.size).toBe(0);
      expect(tiedAlready).toHaveBeenCalledTimes(1);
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

describe('hasTheListOf', () => {
  it('is whether an email goes in with the list its relation is of, whatever is not known of either', () => {
    const email = { ToAddress: 'kim@example.com', CcAddress: null, HtmlBody: 'Hi' };
    const has = (RelationType: string | undefined, of: object | undefined = email) =>
      hasTheListOf({ RelationType }, of as Record<string, unknown> | undefined);

    expect([has('ToAddress'), has('CcAddress'), has('BccAddress')]).toEqual([true, false, false]);
    expect(hasTheListOf({ RelationType: 'CcAddress' }, undefined)).toBe(true);
    expect([has('OtherAddress'), has(undefined)]).toEqual([true, true]);
    expect(listsOnly(email)).toEqual({ ToAddress: 'kim@example.com', CcAddress: null });
  });
});

describe('listsItsAddress', () => {
  it('is whether the list of its kind holds the address, whatever its case or the name before it', () => {
    const email = { ToAddress: 'Kim <Kim@example.com>; lee@example.com', CcAddress: null };

    expect(listsItsAddress(relation(), email)).toBe(true);
    expect(listsItsAddress(relation({ RelationAddress: 'im@example.com' }), email)).toBe(false);
    expect(listsItsAddress(relation({ RelationType: 'CcAddress' }), email)).toBe(false);
    expect(listsItsAddress(relation({ RelationType: 'OtherAddress' }), email)).toBe(false);
    expect(listsItsAddress(relation(), undefined)).toBe(false);
  });
});

describe('refusedForWantOfAnAddress', () => {
  const refusal =
    'INVALID_EMAIL_ADDRESS: Lee does not have an accessible email address. [ToAddress]';
  const isOne = (error: string): boolean =>
    refusedForWantOfAnAddress('EmailMessageRelation', [error]);

  it.each([
    refusal,
    'INVALID_EMAIL_ADDRESS: Adresse absente',
    'INVALID_OPERATION: operation is not allowed',
    'INVALID_OPERATION:operation is not allowed:--',
    'INSUFFICIENT_ACCESS_OR_READONLY: Can only be updated in the draft state [ToAddress]',
    'INSUFFICIENT_ACCESS_OR_READONLY:Can only be updated in the draft state:CcAddress --',
    'INSUFFICIENT_ACCESS_OR_READONLY: Can only be updated in the draft state',
    'INSUFFICIENT_ACCESS_OR_READONLY: Modifiable seulement en brouillon [BccAddress]',
  ])('is a relation of an email refused so: %s', (error) => {
    expect(isOne(error)).toBe(true);
    // A contact refused so holds the address refused itself.
    expect(refusedForWantOfAnAddress('Contact', [error])).toBe(false);
  });

  it.each([
    // What it answers of a record the user may not write.
    'INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id [EmailMessageId]',
    'INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id [RelationAddress]',
    'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id [RelationId]',
  ])('is none refused for anything else: %s', (error) => {
    expect(isOne(error)).toBe(false);
  });

  it('is none the target took', () => {
    expect(refusedForWantOfAnAddress('EmailMessageRelation', [])).toBe(false);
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
    expect([0, 200, 201].map((relations) => settlingReads(relations))).toEqual([0, 2, 4]);
    expect([0, 200, 201].map((relations) => emailRelationReads(relations))).toEqual([0, 5, 8]);
    // Whom those without an address name, by the three objects they can be of.
    expect(settlingReads(201, 201)).toBe(4 + 4);
  });

  it('are, of relations in hand, those of whom they name beside the records the run copies', () => {
    const relations = Array.from({ length: 201 }, (_, i) => ({
      EmailMessageId: '02s000000000001AAA',
      RelationId: `003${String(i).padStart(12, '0')}AAA`,
      RelationAddress: 'kim@example.com',
    }));
    const contacts = new Set(relations.map((row) => row.RelationId));

    expect(readsOfRelations([], contacts)).toBe(0);
    // Of the one email: the relations it holds, then the addresses it lists.
    expect(readsOfRelations(relations, contacts)).toBe(1 + 1);
    expect(readsOfRelations(relations, new Set())).toBe(1 + 1 + 2);
    expect(readsOfRelations([{ ...relations[0], RelationId: null }], new Set())).toBe(1);
    // Without their address, that of whom each names is asked for, copied or not.
    const without = relations.map((row) => ({ ...row, RelationAddress: undefined }));
    expect(readsOfRelations(without, contacts)).toBe(1 + 1 + 2);
    expect(readsOfRelations(without, new Set())).toBe(1 + 1 + 2 + 2);
  });
});
