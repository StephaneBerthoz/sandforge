import { runNoteWords } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import { ContactsLeftOut } from './contactsLeftOut.js';
import { parentsForNobody, type RowsOfARun } from './parentsForNobody.js';
import { RecordsNotWritten } from './recordsNotWritten.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const DEAL = id('006', 1);
const OTHER_DEAL = id('006', 2);
const PARTNER = id('003', 1);

const lookup = (name: string, target: string, required = true): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [target],
  nillable: !required,
});
const FIELDS: Record<string, FieldInfo[]> = {
  Opportunity: [lookup('AccountId', 'Account', false)],
  Contact: [lookup('AccountId', 'Account', false), lookup('Firm__c', 'Firm__c')],
  Firm__c: [],
  OpportunityContactRole: [lookup('OpportunityId', 'Opportunity'), lookup('ContactId', 'Contact')],
  Case: [lookup('ContactId', 'Contact', false)],
};
const role = (n: number, deal: string, contact = PARTNER) => ({
  Id: id('00K', n),
  OpportunityId: deal,
  ContactId: contact,
});

/** A run whose contact and its firm were read by id for the roles of `rows`. */
function run(
  rows: Record<string, Record<string, unknown>[]>,
  {
    inTarget = [],
    failed = [],
    ...over
  }: Partial<RowsOfARun> & {
    inTarget?: string[];
    failed?: string[];
  } = {},
) {
  const all: Record<string, Record<string, unknown>[]> = {
    Contact: [{ Id: PARTNER, Firm__c: id('a0F', 1) }],
    Firm__c: [{ Id: id('a0F', 1) }],
    ...rows,
  };
  const notWritten = new RecordsNotWritten(false);
  const state: RowsOfARun = {
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    readsEverythingFirst: true,
    preread: new Map(
      Object.entries(all).map(([name, records]) => [
        name,
        { fieldInfos: FIELDS[name] ?? [], records },
      ]),
    ),
    askedForRowsThatNeedThem: new Map([
      ['Contact', new Set([PARTNER])],
      ['Firm__c', new Set([id('a0F', 1)])],
    ]),
    failedObjects: new Set(failed),
    failedInPart: new Set<string>(),
    notWritten,
    remapper: { get: (sourceId: string) => (inTarget.includes(sourceId) ? 'T' : undefined) },
    privateContacts: { leftOut: new ContactsLeftOut(), leaveOut: vi.fn() },
    config: { upsertMode: 'off' as const, fieldExclusions: {}, fieldMappings: {} },
    ...over,
  };
  const orgs = {
    describeFields: vi.fn(async (_org: string, name: string) => FIELDS[name] ?? []),
    queryRecords: vi.fn(async () => []),
  };
  const alone = async (objectApiName: string) => [
    ...(await parentsForNobody(state, orgs, objectApiName, all[objectApiName] ?? [])).keys(),
  ];
  return { state, notWritten, orgs, all, alone };
}

describe('the parents read by id for rows of which none goes in', () => {
  it('are none while a row that needs each may go: asked nothing of the target', async () => {
    const { alone, orgs } = run({
      Opportunity: [{ Id: DEAL }],
      OpportunityContactRole: [role(1, DEAL)],
    });
    expect(await alone('Contact')).toEqual([]);
    expect(await alone('Firm__c')).toEqual([]);
    expect(orgs.describeFields).not.toHaveBeenCalled();
    expect(orgs.queryRecords).not.toHaveBeenCalled();
  });

  it('are those of a row whose other parent was refused, and what they need in turn', async () => {
    const { state, notWritten, alone, orgs, all } = run({
      Opportunity: [{ Id: DEAL }, { Id: OTHER_DEAL }],
      OpportunityContactRole: [role(1, DEAL)],
    });
    notWritten.noteOne(DEAL, 'REQUIRED_FIELD_MISSING');

    expect(await alone('Firm__c')).toEqual([0]);
    const held = await parentsForNobody(state, orgs, 'Contact', all.Contact);
    expect([...held.values()]).toEqual([
      {
        field: 'OpportunityContactRole',
        parentObject: 'Contact',
        reason:
          'read for the OpportunityContactRole records that cannot be written without it, and ' +
          'none of them goes in: it would stand in the target for nothing. Their own lines say why.',
        forNobody: true,
      },
    ]);
    // The page of the results says it in its own language.
    const said = [...held.values()].map(({ reason }) => runNoteWords(`Not written: ${reason}`));
    expect(said.map((line) => line?.words)).toEqual([
      [{ key: 'runNotes.forge.forNobodyOf', params: { apiNames: 'OpportunityContactRole' } }],
    ]);
  });

  it('are those of an object that failed whole, refused, or read before its rows were held back', async () => {
    const { alone } = run(
      { Opportunity: [{ Id: DEAL }], OpportunityContactRole: [role(1, DEAL)] },
      { failed: ['Opportunity'] },
    );
    expect(await alone('Contact')).toEqual([0]);
    // The role left the run as an exclusion held it back: nothing names the contact.
    const { state, orgs, all, alone: named } = run({});
    expect(await named('Contact')).toEqual([0]);
    const [{ reason }] = (await parentsForNobody(state, orgs, 'Contact', all.Contact)).values();
    expect(runNoteWords(`Not written: ${reason}`)?.words).toEqual([
      { key: 'runNotes.forge.forNobody', params: {} },
    ]);
  });

  it('leave out one that a row in the target, or another that goes, names', async () => {
    const lost = { failed: ['Opportunity'] };
    const roles = { Opportunity: [{ Id: DEAL }], OpportunityContactRole: [role(1, DEAL)] };
    expect(
      await run({ ...roles, Case: [{ Id: id('500', 1), ContactId: PARTNER }] }, lost).alone(
        'Contact',
      ),
    ).toEqual([]);
    expect(await run(roles, { ...lost, inTarget: [id('00K', 1)] }).alone('Contact')).toEqual([]);
    // One of its two deals alone is refused.
    const two = run({
      Opportunity: [{ Id: DEAL }, { Id: OTHER_DEAL }],
      OpportunityContactRole: [role(1, DEAL), role(2, OTHER_DEAL)],
    });
    two.notWritten.noteOne(DEAL);
    expect(await two.alone('Contact')).toEqual([]);
  });

  it('are not told of a row an upsert may find in the target, nor of a run that writes as it reads', async () => {
    const roles = { Opportunity: [{ Id: DEAL }], OpportunityContactRole: [role(1, DEAL)] };
    const upserts = run(roles, {
      config: { upsertMode: 'auto', fieldExclusions: {}, fieldMappings: {} },
    });
    upserts.notWritten.noteOne(DEAL);
    const key = { ...lookup('Key__c', 'Opportunity', false), isReference: false, externalId: true };
    FIELDS.OpportunityContactRole.push(key);
    try {
      expect(await upserts.alone('Contact')).toEqual([]);
    } finally {
      FIELDS.OpportunityContactRole.pop();
    }

    const streamed = run(roles, { failed: ['Opportunity'], readsEverythingFirst: false });
    expect(await streamed.alone('Contact')).toEqual([]);
  });

  it('stay out for what they need once they are held back', async () => {
    const { state, notWritten, alone, orgs, all } = run(
      { Opportunity: [{ Id: DEAL }], OpportunityContactRole: [role(1, DEAL)] },
      { failed: ['Opportunity'] },
    );
    const held = await parentsForNobody(state, orgs, 'Contact', all.Contact);
    notWritten.explain(all.Contact, held);

    // Named among those held back for nobody, and blamed for no row.
    expect(notWritten.has('Contact', PARTNER)).toBe(false);
    expect(await alone('Firm__c')).toEqual([0]);
  });
});
