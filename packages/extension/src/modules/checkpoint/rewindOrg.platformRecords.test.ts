import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { contactRolesOfSoql } from '../../core/common/platformRecords.js';
import {
  CHILDREN,
  COLLEAGUE,
  FIELDS,
  PERSON_FLAG,
  PICKED,
  SINCE,
  STAMP_FIELDS,
  T0,
  account,
  baseRecords,
  clock,
  contact,
  id,
  journalKinds,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  writable,
  RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What the platform writes itself with a record a rewind makes again, as the
 * org answered it live elsewhere: the direct relation of a contact, refused a
 * second time and never deleted on its own; the contact role of an
 * opportunity made with its contact; the contact of a person account.
 */

const RELATION = 'AccountContactRelation';
const ROLE = 'OpportunityContactRole';
const relation = (n: number): string => id('07k', n);
const role = (n: number): string => id('00K', n);
const kase = (n: number): string => id('500', n);
const lookup = (name: string, to: string, extra: Record<string, unknown> = {}) =>
  writable(name, 'reference', { referenceTo: [to], ...extra });

type Row = Record<string, unknown>;
type Answers = Array<{ id?: string; success: boolean }>;

/** The accept boxes of a rewind that makes records again, and of one whose deletes Undo cannot take back. */
const RECREATE = { request: { acceptRecreate: true } };
const RECREATE_NO_UNDO = { request: { acceptRecreate: true, acceptNoUndo: true } };

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

/** Delete a record as a colleague, then empty it from the recycle bin. */
function goneForGood(t: Taken, objectApiName: string, recordId: string): void {
  t.org.trash(objectApiName, recordId, COLLEAGUE);
  t.org.purge(recordId);
}

describe('a contact made again in an org with Contacts to Multiple Accounts', () => {
  /** Writes a contact's direct relation with it, refuses a second one, and deletes none on its own. */
  class RelationsOrg extends RewindTestOrg {
    private platform = 0;

    constructor() {
      super({
        fields: {
          ...FIELDS,
          [RELATION]: [
            ...STAMP_FIELDS,
            lookup('AccountId', 'Account', { updateable: false }),
            lookup('ContactId', 'Contact', { updateable: false }),
            writable('Roles'),
          ],
        },
        children: {
          ...CHILDREN,
          Account: [
            ...(CHILDREN.Account ?? []),
            { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
          ],
          Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
        },
      });
      this.comesBackOnlyWithParent.add(RELATION);
      this.refuseCreate = (objectApiName, record) =>
        objectApiName === RELATION &&
        this.all(RELATION).some(
          (held) => held.AccountId === record.AccountId && held.ContactId === record.ContactId,
        )
          ? {
              statusCode: 'DUPLICATE_VALUE',
              message: 'the contact already has a relationship with this account',
            }
          : undefined;
    }

    override async create(objectApiName: string, records: Row[]): Promise<unknown> {
      const answers = (await super.create(objectApiName, records)) as Answers;
      if (objectApiName !== 'Contact') return answers;
      answers.forEach((answer, at) => {
        if (answer.id === undefined || typeof records[at].AccountId !== 'string') return;
        const made = `07kP${String(++this.platform).padStart(11, '0')}AAA`;
        this.add(RELATION, {
          Id: made,
          AccountId: records[at].AccountId,
          ContactId: answer.id,
          IsDirect: true,
          CreatedById: MEMORY_ORG_USER,
          LastModifiedById: MEMORY_ORG_USER,
        });
        this.refuse.set(made, 'a direct relationship cannot be deleted');
      });
      return answers;
    }
  }

  const withRelations = (org: RewindTestOrg): void => {
    org.add('Account', { Id: account(1), Name: 'Account one' });
    for (const n of [1, 2]) {
      org.add('Contact', { Id: contact(n), LastName: `Person ${n}`, AccountId: account(1) });
      org.add(RELATION, {
        Id: relation(n),
        AccountId: account(1),
        ContactId: contact(n),
        IsDirect: true,
        Roles: 'Decision Maker',
      });
    }
  };

  const remade = async (): Promise<{ t: Taken; rewindId: string; status: string }> => {
    const t = await taken(withRelations, new RelationsOrg(), ['Account', 'Contact', RELATION]);
    clock.now = SINCE;
    goneForGood(t, 'Contact', contact(1));
    const diff = await previewed(t);
    const { rewindId, status } = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));
    return { t, rewindId, status };
  };

  it('takes the relation the platform wrote with the contact for the checkpoint’s, with its values, and comes back clean', async () => {
    const { t, status } = await remade();

    expect(status).toBe('success');
    const made = t.org.all('Contact').find((row) => row.LastName === 'Person 1');
    expect(t.org.all(RELATION).filter((row) => row.ContactId === made?.Id)).toEqual([
      expect.objectContaining({ AccountId: account(1), Roles: 'Decision Maker' }),
    ]);
    // The relation is never inserted beside the platform's.
    expect(t.org.creates.map((call) => call.objectApiName)).toEqual(['Contact']);

    clock.now += 60_000;
    const again = await previewed(t);
    const second = resultOf(await rewound(t, again.previewId, RECREATE_NO_UNDO));
    expect(second.status).toBe('success');
    expect(second.recreated ?? []).toEqual([]);
  });

  it('leaves the relation as someone changes it once the contact is made, and says so', async () => {
    const t = await taken(withRelations, new RelationsOrg(), ['Account', 'Contact', RELATION]);
    clock.now = SINCE;
    goneForGood(t, 'Contact', contact(1));
    const diff = await previewed(t);
    // Theirs between the rewind's read of the relation and its update.
    const update = t.org.update.bind(t.org);
    t.org.update = async (objectApiName, records, condition) => {
      if (objectApiName === RELATION && t.org.updates.length === 0) {
        clock.now += 1_000;
        t.org.edit(RELATION, String(records[0].Id), { Roles: 'Theirs' }, COLLEAGUE);
      }
      return update(objectApiName, records, condition);
    };

    const result = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));

    const made = t.org.all('Contact').find((row) => row.LastName === 'Person 1');
    expect(t.org.all(RELATION).find((row) => row.ContactId === made?.Id)?.Roles).toBe('Theirs');
    expect(result.recreated).toContainEqual(
      expect.objectContaining({
        objectApiName: RELATION,
        reasons: [expect.stringMatching(/^Written by the platform with the record it hangs from/)],
      }),
    );
  });

  it('is undone with the relation, which goes to the bin with its contact and is never sent alone', async () => {
    const { t, rewindId } = await remade();
    t.org.deletes.length = 0;

    const undo = await undone(t, rewindId);

    expect(undo.status).toBe('success');
    expect(t.org.deletes.map((call) => call.objectApiName)).not.toContain(RELATION);
    expect(t.org.all(RELATION).map((row) => row.Id)).toEqual([relation(2)]);
    expect(t.org.all('Contact').map((row) => row.Id)).toEqual([contact(2)]);
  });

  describe('of which the org refuses a value', () => {
    /** The words of a rewind for a relation left without `field`. */
    const refusedOn = (field: string, value: string): string =>
      `AccountContactRelation.${field}: the checkpoint's value is no longer taken ` +
      `(INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: ${value}) — left as it is`;

    /** Contacts `gone` made again, the org refusing of their relations the values `refuses` names. */
    const rewoundWithout = async (gone: readonly number[], refuses: Record<string, string>) => {
      const org = new RelationsOrg();
      org.changeSchema(RELATION, [
        ...STAMP_FIELDS,
        lookup('AccountId', 'Account', { updateable: false }),
        lookup('ContactId', 'Contact', { updateable: false }),
        writable('Roles'),
        writable('Level__c'),
      ]);
      const t = await taken(
        (held) => {
          withRelations(held);
          held.edit(RELATION, relation(1), { Level__c: 'High' });
          held.edit(RELATION, relation(2), { Roles: 'Evaluator', Level__c: 'Low' });
        },
        org,
        ['Account', 'Contact', RELATION],
      );
      clock.now = SINCE;
      for (const n of gone) goneForGood(t, 'Contact', contact(n));
      const update = t.org.update.bind(t.org);
      vi.spyOn(t.org, 'update').mockImplementation(async (objectApiName, records) => {
        const answers: unknown[] = [];
        for (const record of records) {
          const field = Object.keys(refuses).find((name) => record[name] === refuses[name]);
          if (objectApiName === RELATION && field !== undefined) {
            const refused = {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              message: `bad value for restricted picklist field: ${refuses[field]}`,
              fields: [field],
            };
            answers.push({ id: record.Id, success: false, errors: [refused] });
          } else answers.push(...((await update(objectApiName, [record])) as unknown[]));
        }
        return answers;
      });
      const diff = await previewed(t);
      const result = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));
      const relationOf = (n: number) => {
        const made = t.org.all('Contact').find((row) => row.LastName === `Person ${n}`);
        return t.org.all(RELATION).find((row) => row.ContactId === made?.Id);
      };
      return { result, relationOf };
    };

    it('gives the relation the others of the checkpoint’s, and names the field refused, not as set again by the org’s automation', async () => {
      const { result, relationOf } = await rewoundWithout([1], { Roles: 'Decision Maker' });

      const given = relationOf(1);
      expect(given).toMatchObject({ Level__c: 'High' });
      expect(given?.Roles).toBeUndefined();
      expect(result.status).toBe('partial');
      expect(result.residual).toEqual([
        {
          objectApiName: RELATION,
          reason: 'refused',
          count: 1,
          ids: [given?.Id],
          message: refusedOn('Roles', 'Decision Maker'),
        },
      ]);
    });

    it('names of each relation the field it was refused, where they were refused different ones', async () => {
      const { result, relationOf } = await rewoundWithout([1, 2], {
        Roles: 'Decision Maker',
        Level__c: 'Low',
      });

      const [one, two] = [relationOf(1), relationOf(2)];
      expect(one).toMatchObject({ Level__c: 'High' });
      expect(two).toMatchObject({ Roles: 'Evaluator' });
      const left = { objectApiName: RELATION, reason: 'refused', count: 1 };
      expect(result.residual).toHaveLength(2);
      expect(result.residual).toEqual(
        expect.arrayContaining([
          { ...left, ids: [one?.Id], message: refusedOn('Roles', 'Decision Maker') },
          { ...left, ids: [two?.Id], message: refusedOn('Level__c', 'Low') },
        ]),
      );
    });
  });

  it('makes a relation with another account again in place of the one someone made since', async () => {
    const t = await taken(
      (held) => {
        withRelations(held);
        held.add('Account', { Id: account(2), Name: 'Account two' });
        held.add(RELATION, {
          Id: relation(5),
          AccountId: account(2),
          ContactId: contact(2),
          IsDirect: false,
          Roles: 'Influencer',
        });
      },
      new RelationsOrg(),
      ['Account', 'Contact', RELATION],
    );
    clock.now = SINCE;
    goneForGood(t, RELATION, relation(5));
    t.org.add(RELATION, {
      Id: relation(6),
      AccountId: account(2),
      ContactId: contact(2),
      IsDirect: false,
      Roles: 'Evaluator',
      CreatedById: COLLEAGUE,
      LastModifiedById: COLLEAGUE,
    });
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));

    expect(result).toMatchObject({ status: 'success', residual: [] });
    expect(
      t.org
        .all(RELATION)
        .filter((row) => row.AccountId === account(2))
        .map((row) => row.Roles),
    ).toEqual(['Influencer']);
  });

  it('inserts the relation when the org would not say which it wrote, and says why', async () => {
    const t = await taken(withRelations, new RelationsOrg(), ['Account', 'Contact', RELATION]);
    clock.now = SINCE;
    goneForGood(t, 'Contact', contact(1));
    const diff = await previewed(t);
    const query = t.org.query.bind(t.org);
    vi.spyOn(t.org, 'query').mockImplementation(async (soql, options) => {
      if (/ WHERE IsDirect = true AND ContactId IN /.test(soql)) throw new Error('No such column');
      return query(soql, options);
    });

    const result = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));

    expect(result.status).not.toBe('success');
    const relations = result.recreated?.find((object) => object.objectApiName === RELATION);
    expect(relations?.reasons.join(' ')).toContain('No such column');
    expect(t.org.creates.map((call) => call.objectApiName)).toContain(RELATION);
  });
});

/** Writes a primary role of the contact an opportunity is made with, as it is made. */
class RolesOrg extends RewindTestOrg {
  private platform = 0;

  constructor() {
    super({
      fields: {
        ...FIELDS,
        Opportunity: [
          ...(FIELDS.Opportunity ?? []),
          lookup('ContactId', 'Contact', { updateable: false }),
        ],
        [ROLE]: [
          ...STAMP_FIELDS,
          lookup('OpportunityId', 'Opportunity', { updateable: false }),
          lookup('ContactId', 'Contact'),
          writable('Role'),
          writable('IsPrimary', 'boolean'),
        ],
      },
      children: {
        ...CHILDREN,
        Opportunity: [
          ...(CHILDREN.Opportunity ?? []),
          { childSObject: ROLE, field: 'OpportunityId', cascadeDelete: true },
        ],
      },
    });
    this.comesBackOnlyWithParent.add(ROLE);
  }

  override async create(objectApiName: string, records: Row[]): Promise<unknown> {
    const answers = (await super.create(objectApiName, records)) as Answers;
    if (objectApiName !== 'Opportunity') return answers;
    answers.forEach((answer, at) => {
      if (answer.id === undefined || typeof records[at].ContactId !== 'string') return;
      this.add(ROLE, {
        Id: `00KP${String(++this.platform).padStart(11, '0')}AAA`,
        OpportunityId: answer.id,
        ContactId: records[at].ContactId,
        Role: null,
        IsPrimary: true,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });
    });
    return answers;
  }

  /** The read of the roles names who made the opportunity of each, which this org's rows do not nest. */
  override async query(soql: string, options?: { scanAll?: boolean }) {
    const asked = contactRolesOfSoql(soql);
    if (!asked) return super.query(soql, options);
    const made = new Map(this.all('Opportunity').map((row) => [row.Id, row]));
    const records = this.all(ROLE)
      .filter((row) => asked.opportunities.includes(String(row.OpportunityId)))
      .map((row) => ({ ...row, Opportunity: made.get(String(row.OpportunityId)) }));
    return { totalSize: records.length, done: true, records };
  }
}

const withRoles = (org: RewindTestOrg): void => {
  baseRecords(org);
  org.add('Opportunity', {
    Id: opportunity(2),
    Name: 'With roles',
    AccountId: account(1),
    ContactId: contact(3),
  });
  org.add(ROLE, {
    Id: role(1),
    OpportunityId: opportunity(2),
    ContactId: contact(3),
    Role: 'Decision Maker',
    IsPrimary: true,
  });
  org.add(ROLE, {
    Id: role(2),
    OpportunityId: opportunity(2),
    ContactId: contact(1),
    Role: 'Influencer',
    IsPrimary: false,
  });
};

describe('an opportunity made again with its contact', () => {
  it('holds each contact’s role once, the platform’s given what the checkpoint holds of it', async () => {
    const t = await taken(withRoles, new RolesOrg(), [...PICKED, ROLE]);
    clock.now = SINCE;
    goneForGood(t, 'Opportunity', opportunity(2));

    const diff = await previewed(t);
    // With no deletion Undo could not take back accepted: none is needed.
    const result = resultOf(await rewound(t, diff.previewId, RECREATE));

    expect(result.status).toBe('success');
    expect(
      t.org
        .all(ROLE)
        .map((row) => [row.ContactId, row.Role, row.IsPrimary])
        .sort(),
    ).toEqual([
      [contact(1), 'Influencer', false],
      [contact(3), 'Decision Maker', true],
    ]);
    const roles = result.recreated?.find((object) => object.objectApiName === ROLE);
    expect(roles).toMatchObject({ planned: 2, created: 2, refused: 0 });

    const undo = await undone(t, result.rewindId);
    expect(undo.status).toBe('success');
    expect(t.org.all(ROLE)).toEqual([]);
  });
});

describe('a rewind stopped once its opportunity was made again, then taken up', () => {
  /** The rewind stopped as its first insert, the opportunity's, answered, once it was accepted to make it again. */
  const stoppedOnce = async (): Promise<Taken> => {
    const t = await taken(withRoles, new RolesOrg(), [...PICKED, ROLE]);
    clock.now = SINCE;
    goneForGood(t, 'Opportunity', opportunity(2));
    const diff = await previewed(t);
    const controller = new AbortController();
    const create = t.org.create.bind(t.org);
    const stopping = vi.spyOn(t.org, 'create').mockImplementation(async (...asked) => {
      const answers = await create(...asked);
      controller.abort();
      return answers;
    });
    const stopped = resultOf(
      await rewound(t, diff.previewId, { ...RECREATE, deps: { signal: controller.signal } }),
    );
    expect(stopped.status).toBe('cancelled');
    stopping.mockRestore();
    expect(t.org.creates.map(({ objectApiName }) => objectApiName)).toEqual(['Opportunity']);
    clock.now += 60_000;
    return t;
  };

  it('asks again neither what was accepted as it began nor the deletion of the role the platform wrote with the opportunity', async () => {
    const t = await stoppedOnce();

    const result = resultOf(await rewound(t, (await previewed(t)).previewId));

    expect(result.status).toBe('success');
    expect(
      t.org
        .all(ROLE)
        .map((row) => [row.ContactId, row.Role, row.IsPrimary])
        .sort(),
    ).toEqual([
      [contact(1), 'Influencer', false],
      [contact(3), 'Decision Maker', true],
    ]);
  });

  it('asks before it deletes a role someone gave that opportunity since, which Undo couldn’t bring back', async () => {
    const t = await stoppedOnce();
    const made = t.org.all('Opportunity').find((row) => row.Name === 'With roles');
    t.org.add(ROLE, {
      Id: role(9),
      OpportunityId: made?.Id,
      ContactId: contact(2),
      Role: 'Evaluator',
      IsPrimary: false,
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
    });

    const outcome = await rewound(t, (await previewed(t)).previewId);

    expect(outcome.rewound ? undefined : outcome.refusal.code).toBe('NO_UNDO');
    expect(t.org.all(ROLE).map((row) => row.Id)).toContain(role(9));
  });

  it('asks before it makes again a record purged since, which nobody accepted a new Id for', async () => {
    const t = await stoppedOnce();
    goneForGood(t, 'Opportunity', opportunity(1));

    const outcome = await rewound(t, (await previewed(t)).previewId);

    expect(outcome.rewound ? undefined : outcome.refusal.code).toBe('RECREATE');
  });

  it('asks again once it went through: what was accepted was for that rewind alone', async () => {
    const t = await stoppedOnce();
    resultOf(await rewound(t, (await previewed(t)).previewId));
    clock.now += 60_000;
    goneForGood(
      t,
      'Opportunity',
      String(t.org.all('Opportunity').find((row) => row.Name === 'With roles')?.Id),
    );

    const outcome = await rewound(t, (await previewed(t)).previewId);

    expect(outcome.rewound ? undefined : outcome.refusal.code).toBe('RECREATE');
  });
});

describe('a person account made again', () => {
  const PERSON_FIELDS: Record<string, unknown[]> = {
    ...FIELDS,
    Account: [
      ...STAMP_FIELDS,
      writable('Name'),
      writable('FirstName'),
      writable('LastName'),
      PERSON_FLAG,
    ],
    Contact: [...STAMP_FIELDS, writable('LastName'), lookup('AccountId', 'Account'), PERSON_FLAG],
    Case: [
      ...STAMP_FIELDS,
      writable('Subject'),
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
    ],
  };

  /** Makes an account with a last name a person's, its contact written with it. */
  class PersonsOrg extends RewindTestOrg {
    private platform = 0;

    constructor() {
      super({ fields: PERSON_FIELDS });
    }

    override async create(objectApiName: string, records: Row[]): Promise<unknown> {
      const answers = (await super.create(objectApiName, records)) as Answers;
      if (objectApiName !== 'Account') return answers;
      answers.forEach((answer, at) => {
        if (answer.id === undefined || typeof records[at].LastName !== 'string') return;
        const row = this.all('Account').find((held) => held.Id === answer.id);
        if (!row) return;
        const person = `003P${String(++this.platform).padStart(11, '0')}AAA`;
        row.IsPersonAccount = true;
        row.PersonContactId = person;
        row.Name = [row.FirstName, row.LastName].join(' ');
        this.add('Contact', {
          Id: person,
          LastName: row.LastName,
          AccountId: answer.id,
          IsPersonAccount: true,
          CreatedById: MEMORY_ORG_USER,
          LastModifiedById: MEMORY_ORG_USER,
        });
      });
      return answers;
    }
  }

  const withPerson = (org: RewindTestOrg): void => {
    baseRecords(org);
    org.addPersonAccount(
      { Id: account(9), Name: 'Ada Real', FirstName: 'Ada', LastName: 'Real' },
      contact(9),
    );
    org.add('Case', {
      Id: kase(1),
      Subject: 'Help',
      AccountId: account(9),
      ContactId: contact(9),
    });
    org.add('Case', { Id: kase(2), Subject: 'Other', AccountId: account(1) });
  };

  const gone = async (): Promise<Taken> => {
    const t = await taken(withPerson, new PersonsOrg(), ['Account', 'Contact', 'Case']);
    clock.now = SINCE;
    goneForGood(t, 'Case', kase(1));
    clock.now += 5_000;
    goneForGood(t, 'Account', account(9));
    return t;
  };

  it('has the records that named its contact name the one the platform wrote with it', async () => {
    const t = await gone();
    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId, RECREATE_NO_UNDO));

    expect(result.status).toBe('success');
    const person = t.org.all('Account').find((row) => row.IsPersonAccount === true);
    expect(t.org.all('Case').find((row) => row.Subject === 'Help')).toMatchObject({
      AccountId: person?.Id,
      ContactId: person?.PersonContactId,
    });
  });

  it('says so when the org would not name that contact', async () => {
    const t = await gone();
    const diff = await previewed(t);
    const query = t.org.query.bind(t.org);
    vi.spyOn(t.org, 'query').mockImplementation(async (soql, options) => {
      if (soql.startsWith('SELECT Id, PersonContactId ')) throw new Error('No such column');
      return query(soql, options);
    });

    const outcome = await rewound(t, diff.previewId, RECREATE_NO_UNDO);

    expect(resultOf(outcome).status).not.toBe('success');
    expect(outcome.rewound && outcome.notes.join(' ')).toContain(
      'The contacts of the person accounts made again could not be read (No such column)',
    );
  });
});

describe('the relations of an email made again', () => {
  const TIES = 'EmailMessageRelation';
  const EMAIL = 'EmailMessage';
  const email = id('02s', 1);
  const tie = (n: number): string => id('0Rl', n);

  /** Refuses every relation of a call for one of an address it does not take, as the org does. */
  class EmailOrg extends RewindTestOrg {
    /** The addresses of the emails the user the rewind writes as is not shown. */
    hidden: readonly string[] = [];
    /** An address its email lists, a relation of which it refuses all the same. */
    refusedAddress?: string;
    /** Thrown by the second call that would write, when set. */
    throws?: Error;
    private accepted = 0;

    constructor() {
      super({
        fields: {
          ...FIELDS,
          [EMAIL]: [
            ...STAMP_FIELDS,
            ...['Subject', 'FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'].map((name) =>
              writable(name),
            ),
          ],
          // Never changed once made, it has no date of a last change.
          [TIES]: [
            ...STAMP_FIELDS.filter(({ name }) => !name.startsWith('LastModified')),
            lookup('EmailMessageId', EMAIL, { updateable: false }),
            lookup('RelationId', 'Contact', { updateable: false }),
            writable('RelationType', 'picklist', { updateable: false }),
            writable('RelationAddress', 'string', { updateable: false }),
          ],
        },
        children: {
          ...CHILDREN,
          [EMAIL]: [{ childSObject: TIES, field: 'EmailMessageId', cascadeDelete: true }],
        },
      });
    }

    override async create(objectApiName: string, records: Row[]): Promise<unknown> {
      if (objectApiName !== TIES) return super.create(objectApiName, records);
      const listed = String(this.all(EMAIL)[0]?.ToAddress).split('; ');
      const taken = (address: unknown): boolean =>
        listed.includes(String(address)) && address !== this.refusedAddress;
      if (!records.every((row) => taken(row.RelationAddress))) {
        return records.map(() => ({
          success: false,
          errors: [
            {
              statusCode: 'INVALID_EMAIL_ADDRESS',
              message: 'Person does not have an accessible email address: [ToAddress]',
            },
          ],
        }));
      }
      if (this.throws && this.accepted++ > 0) throw this.throws;
      return super.create(objectApiName, records);
    }

    override async query(soql: string, options?: { scanAll?: boolean }) {
      const list = /^SELECT Id, ((?:\w+Address(?:, )?)+) FROM EmailMessage /.exec(soql)?.[1];
      const hidden = this.hidden.find((field) => list?.split(', ').includes(field));
      if (hidden) throw new Error(`No such column '${hidden}' on entity 'EmailMessage'`);
      return super.query(soql, options);
    }
  }

  const people = [1, 2, 3, 4];

  /** An email tied to four contacts, one an address, and its relations to `gone` deleted since the checkpoint of `objects`. */
  const untied = async (
    gone = people,
    objects = ['Account', 'Contact', EMAIL, TIES],
  ): Promise<{ t: Taken; org: EmailOrg }> => {
    const org = new EmailOrg();
    const t = await taken(
      () => {
        org.add('Account', { Id: account(1), Name: 'Account one' });
        org.add(EMAIL, {
          Id: email,
          Subject: 'Re: broken',
          ToAddress: people.map((n) => `person${n}@example.com`).join('; '),
        });
        for (const n of people) {
          org.add('Contact', {
            Id: contact(n),
            LastName: `Person ${n}`,
            AccountId: account(1),
          });
          org.add(TIES, {
            Id: tie(n),
            EmailMessageId: email,
            RelationId: contact(n),
            RelationType: 'ToAddress',
            RelationAddress: `person${n}@example.com`,
          });
        }
      },
      org,
      objects,
    );
    clock.now = SINCE;
    for (const n of gone) goneForGood(t, TIES, tie(n));
    return { t, org };
  };
  const tiedTo = (t: Taken): unknown[] => t.org.all(TIES).map((row) => row.RelationId);
  const lastRewindOf = async (t: Taken): Promise<string> => {
    const read = await t.store.read(t.checkpoint.checkpointId);
    return String(read?.checkpoint?.lastRewind?.rewindId);
  };

  const relationsOf = async (t: Taken) => {
    const result = resultOf(await rewound(t, (await previewed(t)).previewId, RECREATE));
    return result.recreated?.find((object) => object.objectApiName === TIES);
  };

  it('says of one whose email holds another address now that it cannot be made again, and never to delete that email', async () => {
    const { t, org } = await untied([4], ['Account', 'Contact', TIES]);
    org.edit(EMAIL, email, { ToAddress: 'person1@example.com; moved@example.com' });

    const made = await relationsOf(t);

    expect(made).toMatchObject({ planned: 1, created: 0, refused: 1 });
    expect(made?.reasons).toEqual([
      'The email in the org does not hold the address of this relation, and Salesforce takes no ' +
        'new one on an email already saved: the relation cannot be made again.',
    ]);
  });

  describe('to an address its user is not shown', () => {
    it.each([[['BccAddress']], [['ToAddress']], [['FromAddress', 'ToAddress', 'CcAddress']]])(
      'makes the one deleted since, which the email lists all the same: %s hidden',
      async (hidden) => {
        const { t, org } = await untied([4]);
        org.hidden = hidden;

        expect(await relationsOf(t)).toMatchObject({
          planned: 1,
          created: 1,
          refused: 0,
          reasons: [],
        });
        expect(tiedTo(t)).toEqual(people.map(contact));
      },
    );

    it('says of the one the org refuses what the org says, and makes the others', async () => {
      const { t, org } = await untied();
      org.hidden = ['ToAddress'];
      org.refusedAddress = 'person2@example.com';

      expect(await relationsOf(t)).toMatchObject({
        planned: 4,
        created: 3,
        refused: 1,
        reasons: [expect.stringContaining('INVALID_EMAIL_ADDRESS')],
      });
      expect(tiedTo(t)).toEqual([1, 3, 4].map(contact));
    });
  });

  it('undoes the relations made before a call that never reached the org', async () => {
    const { t, org } = await untied();
    org.refusedAddress = 'person4@example.com';
    org.throws = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    const diff = await previewed(t);

    await expect(rewound(t, diff.previewId, RECREATE)).rejects.toThrow('connect refused');
    expect(tiedTo(t)).toEqual([contact(1), contact(2)]);

    const undo = await undone(t, await lastRewindOf(t));

    expect(undo.status).toBe('success');
    expect(tiedTo(t)).toEqual([]);
  });

  it('still waits for a call whose answer was lost, the relations made before it named', async () => {
    const { t, org } = await untied();
    org.refusedAddress = 'person4@example.com';
    org.throws = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const diff = await previewed(t);

    await expect(rewound(t, diff.previewId, RECREATE)).rejects.toThrow('socket hang up');

    expect(journalKinds(t.folder, await lastRewindOf(t))).toContain('recreated');
    clock.now += 60_000;
    expect(await rewound(t, (await previewed(t)).previewId, RECREATE)).toMatchObject({
      rewound: false,
      refusal: { code: 'RUN_WRITING' },
    });
    expect(tiedTo(t)).toEqual([contact(1), contact(2)]);
  });
});
