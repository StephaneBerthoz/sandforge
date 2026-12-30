/** What becomes of a lookup at a record a copy has no counterpart of in the target. */
import { runNoteWords } from '@sandforge/shared';
import { describe, it, expect, vi } from 'vitest';
import {
  CloneParents,
  objectsNamingOthers,
  type CloneParentsAsked,
  type ParentDescribe,
} from './cloneParents.js';

const ACCOUNT = '001Fk00000AcMeAIAV';
const OTHER = '001Fk00000OtHrAIAV';
const CONTACT = '003Fk00000DoEjOIAV';
const TASK = '00TFk00000CaLlAIAV';
const EMAIL = '02sFk00000MaIlAIAV';
const PRODUCT = 'a0XFk00000PrOdAIAV';
const CASE = '500Fk00000CaSeAIAV';

const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  name,
  type: 'reference',
  referenceTo,
  nillable,
});

/** A lookup at two custom objects among others, whose ids only the source can tell apart. */
const ABOUT = lookup('About__c', ['Account', 'Site__c', 'Tour__c']);

const DESCRIBES: Record<string, ParentDescribe> = {
  Account: {
    fields: [lookup('ParentId', ['Account'])],
    childRelationships: [
      { childSObject: 'Visit__c', field: 'Site__c', cascadeDelete: true },
      { childSObject: 'Visit__c', field: 'Payer__c', cascadeDelete: false },
    ],
  },
  Contact: { fields: [lookup('AccountId', ['Account']), lookup('OwnerId', ['Group', 'User'])] },
  Visit__c: { fields: [lookup('Site__c', ['Account']), lookup('Payer__c', ['Account'])] },
  EmailMessage: {
    fields: [
      lookup('ActivityId', ['Task']),
      lookup('ParentId', ['Case']),
      lookup('RelatedToId', ['Account', 'Site__c', 'Visit__c']),
    ],
  },
  Task: {
    fields: [lookup('WhatId', ['Account', 'Case']), lookup('WhoId', ['Contact', 'Lead'])],
    childRelationships: [
      { childSObject: 'EmailMessage', field: 'ActivityId', cascadeDelete: true },
    ],
  },
};

/** A copy of the objects described, of which the target took `written`, and holds `held` besides. */
function copy(options: {
  written?: string[];
  held?: string[];
  asked?: Partial<CloneParentsAsked>;
}) {
  const { written = [], held = [] } = options;
  const query = vi.fn(async (soql: string) =>
    held.filter((id) => soql.includes(id)).map((Id) => ({ Id })),
  );
  const describeTarget = vi.fn(async (name: string) => DESCRIBES[name] ?? { fields: [] });
  const sourceObjects = vi.fn(async () => [
    { name: 'Account', keyPrefix: '001' },
    { name: 'Contact', keyPrefix: '003' },
    { name: 'Case', keyPrefix: '500' },
  ]);
  const parents = new CloneParents({
    describes: new Map(Object.entries(DESCRIBES)),
    writtenAs: (id) => (written.includes(id) ? `${id.slice(0, 12)}TGT` : undefined),
    holds: new Map(),
    query,
    describeTarget,
    sourceObjects,
    ...options.asked,
  });
  /** Settle one row, sent as read. */
  const settle = async (objectApiName: string, row: Record<string, unknown>, linked?: true) => {
    const sent = { ...row };
    delete sent['Id'];
    const held = await parents.settle({
      objectApiName,
      read: [row],
      rows: [sent],
      ...(linked ? { linked } : {}),
    });
    if (held.size === 0) parents.wrote(objectApiName, String(row['Id']));
    return { sent, held: held.get(String(row['Id'])), said: parents.saidOf(objectApiName) };
  };
  return { parents, settle, query, describeTarget, sourceObjects };
}

describe('CloneParents', () => {
  it('holds back a record the target deletes with its parent, and empties a plain lookup', async () => {
    const { parents, settle, query } = copy({});
    parents.read('Account', [{ Id: ACCOUNT }]);

    const under = await settle('Visit__c', { Id: 'v1', Site__c: ACCOUNT, Payer__c: null });
    expect(under.held).toEqual({
      message:
        'PARENT_REFUSED: the Account record its Site__c names was refused in this run, and ' +
        'written without it this record would stand without its Account. [Site__c]',
      parent: { field: 'Site__c', objectApiName: 'Account', sourceId: ACCOUNT, why: 'refused' },
    });

    const beside = await settle('Visit__c', { Id: 'v2', Payer__c: ACCOUNT });
    expect(beside.held).toBeUndefined();
    expect(beside.sent).toEqual({});
    expect(beside.said).toEqual({
      lookupsLeftEmpty: [{ field: 'Payer__c', records: 1, why: 'notWritten' }],
    });
    // A record of the copy is never asked of the target, which may hold its id.
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves alone a lookup at a record written, and one the copy already gave the target its own id for', async () => {
    const { parents, settle, query } = copy({ written: [ACCOUNT] });
    parents.read('Account', [{ Id: ACCOUNT }]);
    const mapped = { AccountId: '001TargetAccount01' };
    const held = await parents.settle({
      objectApiName: 'Contact',
      read: [{ Id: 'c1', AccountId: ACCOUNT }],
      rows: [mapped],
    });
    expect(held.size).toBe(0);
    expect(mapped).toEqual({ AccountId: '001TargetAccount01' });
    // Nor an owner, which the platform fills.
    const owned = await settle('Contact', { Id: 'c2', OwnerId: '005Fk00000UsErAIAV' });
    expect(owned.sent).toEqual({ OwnerId: '005Fk00000UsErAIAV' });
    expect(query).not.toHaveBeenCalled();
  });

  it('says a record left to the platform, or waiting for its turn, as that and not as refused', async () => {
    const { parents, settle } = copy({});
    parents.read('Account', [{ Id: ACCOUNT }, { Id: OTHER }]);
    parents.notSent([{ Id: ACCOUNT }], 'leftToThePlatform');
    parents.notSent([{ Id: OTHER }], 'waiting');
    const left = await settle('Contact', { Id: 'c1', AccountId: ACCOUNT });
    expect(left.held).toMatchObject({
      message: expect.stringMatching(/^PARENT_NOT_WRITTEN: .*the platform writes it itself/),
      parent: { why: 'leftToThePlatform' },
    });
    const waiting = await settle('Contact', { Id: 'c2', AccountId: OTHER });
    expect(waiting.held?.parent?.why).toBe('waiting');
  });

  it('gives each reason in words the panel knows, for a lookup left empty at the record held back', async () => {
    const { parents, settle } = copy({});
    parents.read('Account', [{ Id: ACCOUNT }, { Id: OTHER }]);
    parents.notSent([{ Id: ACCOUNT }], 'leftToThePlatform');
    parents.notSent([{ Id: OTHER }], 'waiting');
    const { parents: blind, settle: settleBlind } = copy({});
    blind.couldNotRead('Account');
    const { settle: settleAlone } = copy({});
    const held = [
      await settle('Contact', { Id: 'c1', AccountId: ACCOUNT }),
      await settle('Contact', { Id: 'c2', AccountId: OTHER }),
      await settleBlind('Contact', { Id: 'c3', AccountId: ACCOUNT }),
      await settleAlone('Contact', { Id: 'c4', AccountId: ACCOUNT }),
    ].map(({ held: row }) => row?.message ?? '');

    // As the second pass says it, after the record it is the reason of.
    const said = held.map((why) => runNoteWords(`Contact ${CONTACT}: ${why}`));
    const named = { parent: 'Account', field: 'AccountId' };
    const because = (key: string, params: object): object[] => [
      { key: 'runNotes.parent.notWritten', params: { ...named, why: [{ key, params }] } },
      { key: 'runNotes.parent.without', params: { ...named, why: [{ key, params }] } },
    ];
    expect(said.map((line) => line?.words)).toEqual([
      because('runNotes.parent.leftToThePlatform', {}),
      because('runNotes.parent.waiting', {}),
      because('runNotes.parent.unread', { object: 'Account' }),
      [
        { key: 'runNotes.parent.outsideTheCopy', params: named },
        { key: 'runNotes.parent.without', params: named },
      ],
    ]);
    expect(said[3]?.before).toBe(`Contact ${CONTACT}: PARENT_OUTSIDE_RUN: `);
  });

  it('sends an activity that still names what it is about, or whom, and holds back one that names neither', async () => {
    const { parents, settle } = copy({ written: [CONTACT] });
    parents.read('Account', [{ Id: ACCOUNT }]);
    parents.read('Contact', [{ Id: CONTACT }]);
    const task = { WhatId: ACCOUNT, WhoId: CONTACT };
    const tied = await settle('Task', { Id: 't1', ...task });
    expect(tied.held).toBeUndefined();
    expect(tied.sent).toEqual({ WhoId: CONTACT });
    const adrift = await settle('Task', { Id: 't2', WhatId: ACCOUNT, WhoId: null });
    expect(adrift.held?.parent).toMatchObject({ field: 'WhatId', sourceId: ACCOUNT });
  });

  it('writes the email of a task refused without it, which the platform gives a task of its own', async () => {
    const { parents, settle } = copy({});
    parents.read('Task', [{ Id: TASK }]);
    const email = await settle('EmailMessage', { Id: EMAIL, ActivityId: TASK });
    expect(email.held).toBeUndefined();
    expect(email.sent).toEqual({});
  });

  it('gives a record the target holds the lookups it can, and holds none back', async () => {
    const { parents, settle } = copy({});
    parents.read('Account', [{ Id: ACCOUNT }]);
    const role = await settle('Contact', { Id: 'c1', AccountId: ACCOUNT }, true);
    expect(role.held).toBeUndefined();
    expect(role.sent).toEqual({});
  });

  it('asks the target once for a record outside the copy, and once which records it deletes with one it lacks', async () => {
    const { settle, query, describeTarget } = copy({
      asked: { describes: new Map([['Visit__c', DESCRIBES['Visit__c']]]) },
    });
    for (const id of ['v1', 'v2']) {
      const { held } = await settle('Visit__c', { Id: id, Site__c: ACCOUNT });
      expect(held?.parent).toMatchObject({ why: 'outside', objectApiName: 'Account' });
    }
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(`SELECT Id FROM Account WHERE Id IN ('${ACCOUNT}')`);
    expect(describeTarget).toHaveBeenCalledTimes(1);
  });

  it('writes a lookup empty when the target will not say what it deletes with the record', async () => {
    const { settle } = copy({
      asked: {
        describes: new Map([['Visit__c', DESCRIBES['Visit__c']]]),
        describeTarget: async () => {
          throw new Error('NOT_FOUND');
        },
      },
    });
    const { held, sent, said } = await settle('Visit__c', { Id: 'v1', Site__c: ACCOUNT });
    expect(held).toBeUndefined();
    expect(sent).toEqual({});
    expect(said.lookupsLeftEmpty).toEqual([{ field: 'Site__c', records: 1, why: 'notInTarget' }]);
  });

  it('sends as read what it cannot ask about: an object refused, an id of none the lookup may name', async () => {
    const { settle, query } = copy({});
    query.mockRejectedValue(new Error('INVALID_TYPE'));
    const refused = await settle('Contact', { Id: 'c1', AccountId: ACCOUNT });
    expect(refused.sent).toEqual({ AccountId: ACCOUNT });
    // Taken by the target, it names a record it holds: said.
    expect(refused.said).toEqual({ lookupsUnderSameId: [{ field: 'AccountId', records: 1 }] });
    await settle('Contact', { Id: 'c2', AccountId: OTHER });
    expect(query).toHaveBeenCalledTimes(1);

    const unlisted = await settle('Task', { Id: 't1', WhatId: PRODUCT });
    expect(unlisted.sent).toEqual({ WhatId: PRODUCT });
  });

  it('writes an email without what the target would not say it holds: taken, nobody could delete it', async () => {
    const sentAsRead = {
      describes: new Map([['EmailMessage', DESCRIBES['EmailMessage']]]),
      sourceObjects: async () => Promise.reject(new Error('no')),
    };
    const { settle, query } = copy({ asked: sentAsRead });
    query.mockRejectedValue(new Error('QUERY_TIMEOUT'));

    // The case is one the target checks: it goes as read, for it to answer.
    const email = { ActivityId: TASK, ParentId: CASE, RelatedToId: PRODUCT };
    const { sent, held, said } = await settle('EmailMessage', { Id: EMAIL, ...email });
    expect(held).toBeUndefined();
    expect(sent).toEqual({ ParentId: CASE });
    expect(said).toEqual({
      lookupsLeftEmpty: [
        { field: 'RelatedToId', records: 1, why: 'notInTarget' },
        { field: 'ActivityId', records: 1, why: 'notInTarget' },
      ],
      lookupsUnderSameId: [{ field: 'ParentId', records: 1 }],
    });
  });

  it('keeps on an email the task the target says it holds', async () => {
    const { settle } = copy({
      held: [TASK],
      asked: { describes: new Map([['EmailMessage', DESCRIBES['EmailMessage']]]) },
    });
    const { sent } = await settle('EmailMessage', { Id: EMAIL, ActivityId: TASK });
    expect(sent).toEqual({ ActivityId: TASK });
  });

  it('knows a standard object by the id alone, and asks the source once of the others', async () => {
    const { settle, query, sourceObjects } = copy({
      asked: { describes: new Map([['Visit__c', { fields: [ABOUT] }]]) },
    });
    await settle('Visit__c', { Id: 'v1', About__c: ACCOUNT });
    expect(query).toHaveBeenCalledWith(`SELECT Id FROM Account WHERE Id IN ('${ACCOUNT}')`);
    expect(sourceObjects).not.toHaveBeenCalled();

    // Of an object the source does not name either, it goes as it was read.
    for (const id of ['v2', 'v3']) {
      const { sent } = await settle('Visit__c', { Id: id, About__c: PRODUCT });
      expect(sent).toEqual({ About__c: PRODUCT });
    }
    expect(sourceObjects).toHaveBeenCalledTimes(1);
  });
});

describe('objectsNamingOthers', () => {
  it('names the objects with a lookup outside the copy, users, queues and record types aside', () => {
    const described = (...fields: ReturnType<typeof lookup>[]) => ({ fields });
    const describes = new Map([
      ['Account', described(lookup('ParentId', ['Account']), lookup('OwnerId', ['User']))],
      ['Contact', described(lookup('AccountId', ['Account']))],
      ['Case', described(lookup('RecordTypeId', ['RecordType']), lookup('Asset__c', ['Asset']))],
    ]);
    expect(objectsNamingOthers(['Account', 'Contact', 'Case'], describes)).toEqual(['Case']);
    expect(objectsNamingOthers(['Contact'], describes)).toEqual(['Contact']);
  });
});
