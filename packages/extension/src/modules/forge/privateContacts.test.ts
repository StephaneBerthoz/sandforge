import { describe, it, expect } from 'vitest';
import { forgeGapId } from '@sandforge/shared';
import {
  OF_A_PRIVATE_CONTACT,
  PRIVATE_CONTACT_REASON,
  PRIVATE_CONTACT_UNWRITTEN_REASON,
  PrivateContacts,
  everyRecordHeldBack,
  heldByTheirWhy,
} from './privateContacts.js';
import { IdRemapper } from './IdRemapper.js';
import { SimulationGaps } from './stages/SimulationGaps.js';

const ACCOUNT_IN = '001000000000001AAA';
const ACCOUNT_OUT = '001000000000002AAA';
const NEAR = '003000000000001AAA';
const FAR = '003000000000002AAA';
const ALONE = '003000000000003AAA';

/** The contacts of a node as the write sends them: each source row, and its payload. */
function contacts(...rows: Array<{ id: string; account?: string; sent?: string }>) {
  return {
    cleaned: rows.map(({ id, account }) => ({
      source: { Id: id, ...(account !== undefined ? { AccountId: account } : {}) },
    })),
    payloads: rows.map(({ sent }) => (sent !== undefined ? { AccountId: sent } : {})),
  };
}

/** A remapper of a run that created the contacts and accounts named. */
function written(created: Record<string, string>, linked: Record<string, string> = {}) {
  const remapper = new IdRemapper();
  for (const [source, target] of Object.entries(created)) remapper.add(source, target);
  for (const [source, target] of Object.entries(linked)) remapper.addExisting(source, target);
  return remapper;
}

describe('PrivateContacts', () => {
  it('holds back the relation of a contact the run created without an account it never wrote, and counts a gap', () => {
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note('Contact', cleaned, payloads);
    const gaps = new SimulationGaps();

    const held = kept.held('AccountContactRelation', [{ AccountId: ACCOUNT_IN, ContactId: FAR }], {
      remapper: written({ [FAR]: '003T00000000001AAA' }),
      idsRead: new Set<string>(),
      gaps,
    });

    expect([...held]).toEqual([
      [0, { field: 'ContactId', parentObject: 'Contact', reason: PRIVATE_CONTACT_REASON }],
    ]);
    expect(gaps.list(new Set())).toEqual([
      expect.objectContaining({
        id: forgeGapId('private_contact', 'AccountContactRelation', 'ContactId'),
        kind: 'private_contact',
        severity: 'blocking',
        rows: 1,
        detail: { addToTheClone: 'Account' },
        decisions: ['exclude_object', 'ignore'],
      }),
    ]);
  });

  it('says the account read and not written apart from one outside the clone, which the gap names', () => {
    // The account failed or was held back: adding it to the clone is no way.
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_IN });
    kept.note('Contact', cleaned, payloads);
    const gaps = new SimulationGaps();

    const held = kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      remapper: written({ [FAR]: '003T1' }),
      idsRead: new Set([ACCOUNT_IN]),
      gaps,
    });

    expect(held.get(0)?.reason).toBe(PRIVATE_CONTACT_UNWRITTEN_REASON);
    expect(gaps.list(new Set())[0]).not.toHaveProperty('detail');
    expect(heldByTheirWhy(held.values(), 'want')).toEqual([
      { count: 1, why: OF_A_PRIVATE_CONTACT },
    ]);
  });

  it('holds back nothing of a contact sent with its account, nor of one private in the source', () => {
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts(
      { id: NEAR, account: ACCOUNT_IN, sent: '001T00000000001AAA' },
      { id: ALONE },
    );
    kept.note('Contact', cleaned, payloads);

    const held = kept.held('AccountContactRelation', [{ ContactId: NEAR }, { ContactId: ALONE }], {
      remapper: written({ [NEAR]: '003T1', [ALONE]: '003T2' }),
      idsRead: new Set<string>(),
      gaps: null,
    });

    expect(held.size).toBe(0);
  });

  it('holds back nothing once the run wrote the account the contact went without: the update after it gives it', () => {
    // A run that reads every object first sends the update that fills the
    // contact's account in once the account is written, before the relations.
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note('Contact', cleaned, payloads);

    const held = kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      remapper: written({ [FAR]: '003T1', [ACCOUNT_OUT]: '001T9' }),
      idsRead: new Set<string>(),
      gaps: null,
    });

    expect(held.size).toBe(0);
  });

  it('holds back nothing of a contact the run linked to a record the target held, whose account it did not send', () => {
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note('Contact', cleaned, payloads);

    const held = kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      remapper: written({}, { [FAR]: '003T1' }),
      idsRead: new Set<string>(),
      gaps: null,
    });

    expect(held.size).toBe(0);
  });

  it('forgets a contact a later row sends with its account', () => {
    const kept = new PrivateContacts();
    const first = contacts({ id: FAR, account: ACCOUNT_OUT });
    const again = contacts({ id: FAR, account: ACCOUNT_OUT, sent: '001T9' });
    kept.note('Contact', first.cleaned, first.payloads);
    kept.note('Contact', again.cleaned, again.payloads);

    const held = kept.held('AccountContactRelation', [{ ContactId: FAR }], {
      remapper: written({ [FAR]: '003T1' }),
      idsRead: new Set<string>(),
      gaps: null,
    });

    expect(held.size).toBe(0);
  });

  it('notes only contacts, and holds back only relations', () => {
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    const leads = new PrivateContacts();
    leads.note('Lead', cleaned, payloads);
    const kept = new PrivateContacts();
    kept.note('Contact', cleaned, payloads);
    const run = { remapper: written({ [FAR]: '003T1' }), idsRead: new Set<string>(), gaps: null };

    expect(leads.held('AccountContactRelation', [{ ContactId: FAR }], run).size).toBe(0);
    expect(kept.held('Case', [{ ContactId: FAR }], run).size).toBe(0);
    expect(kept.held('AccountContactRelation', [{ ContactId: FAR }], run).size).toBe(1);
  });

  it('reads a contact by the first 15 characters of its id, as two reads may give it', () => {
    const kept = new PrivateContacts();
    const { cleaned, payloads } = contacts({ id: FAR, account: ACCOUNT_OUT });
    kept.note('Contact', cleaned, payloads);

    const held = kept.held('AccountContactRelation', [{ ContactId: FAR.slice(0, 15) }], {
      remapper: written({ [FAR.slice(0, 15)]: '003T1' }),
      idsRead: new Set<string>(),
      gaps: null,
    });

    expect(held.size).toBe(1);
  });
});

describe('what a line says of the rows held back', () => {
  const parent = { field: 'ParentId', parentObject: 'Account' };
  const relation = { field: 'ContactId', parentObject: 'Contact', reason: PRIVATE_CONTACT_REASON };

  it('counts the relations of contacts sent without their account apart from the rows that want their parent', () => {
    expect(
      heldByTheirWhy([parent, relation, parent], 'held back for want of their parent'),
    ).toEqual([
      { count: 2, why: 'held back for want of their parent' },
      { count: 1, why: OF_A_PRIVATE_CONTACT },
    ]);
    expect(heldByTheirWhy([], 'held back for want of their parent')).toEqual([]);
  });

  it('says why every row was held back, as the line that ends the object says it', () => {
    expect(everyRecordHeldBack([parent])).toBe(
      'every record points at a parent this run did not write.',
    );
    expect(everyRecordHeldBack([relation])).toBe(
      'every record is a relation of a contact the run sends without its account, which the ' +
        'target refuses.',
    );
    expect(everyRecordHeldBack([parent, relation])).toBe(
      'every record points at a parent this run did not write, or is a relation of a contact ' +
        'the run sends without its account, which the target refuses.',
    );
  });
});
