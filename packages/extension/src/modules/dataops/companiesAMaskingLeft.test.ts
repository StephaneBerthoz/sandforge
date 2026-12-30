import { describe, expect, it, vi } from 'vitest';

import { CompaniesAMaskingLeft } from './companiesAMaskingLeft.js';

type Row = Record<string, unknown>;

const id = (prefix: string, at: number): string => prefix + String(at).padStart(12, '0') + 'AAA';
const QUORVATH = id('001', 1);
const NORTHWIND = id('001', 2);
const CASE = id('500', 1);
const EMAIL = id('02s', 1);

const DESCRIBED: Record<string, unknown> = {
  Case: { fields: [{ name: 'Subject' }, { name: 'AccountId', referenceTo: ['Account'] }] },
  EmailMessage: { fields: [{ name: 'TextBody' }, { name: 'ParentId', referenceTo: ['Case'] }] },
};
const KEPT: Row[] = [
  { Id: QUORVATH, Name: 'Quorvath Reliures SARL' },
  { Id: id('001', 3), Name: 'Jean Roy', LastName: 'Roy' },
];

/** The companies of a masking that kept the accounts of {@link KEPT}. */
async function reading({ everyone = false, room = 100, refuse = false } = {}) {
  const soql: string[] = [];
  const onBound = vi.fn();
  const companies = new CompaniesAMaskingLeft(
    {
      describe: async (name) => DESCRIBED[name],
      rows: async (_name, statement) => {
        soql.push(statement);
        if (refuse) throw Object.assign(new Error('no'), { errorCode: 'INVALID_FIELD' });
        return [{ Id: CASE, AccountId: QUORVATH }];
      },
      hasRoom: () => soql.length < room,
      onBound,
    },
    everyone,
  );
  const held = vi.fn();
  await companies.takeKept(
    async () =>
      (async function* () {
        yield KEPT;
      })(),
    [
      { objectApiName: 'Contact', snapshotId: 's' },
      { objectApiName: 'Account', snapshotId: 's' },
    ],
    held,
  );
  return { companies, soql, onBound, held };
}

describe('the companies the texts a masking redacted name', () => {
  it('are those of the accounts it masked, on the records tied to each, by the name it kept', async () => {
    const { companies, soql, held } = await reading();
    const about = { Id: CASE, AccountId: QUORVATH };
    const before = 'Devis Quorvath Reliures';
    await companies.readFor('Case', DESCRIBED['Case'], [about], undefined);

    expect(companies.lookupsOf(DESCRIBED['Case'])).toEqual(['AccountId']);
    expect(companies.leftIn('Devis Quorvath Reliures', about, before)).toBe(true);
    expect(companies.leftIn('DEVIS QUORVATH RELIURES SARL', about, before)).toBe(true);
    expect(companies.leftIn('Devis Global Tech', about, before)).toBe(false);
    // Typed since, tied to another account, or a person's.
    expect(companies.leftIn('Devis Quorvath Reliures', about, 'Devis')).toBe(false);
    expect(companies.leftIn(before, { Id: CASE, AccountId: NORTHWIND }, before)).toBe(false);
    expect(companies.leftIn('Jean Roy', { AccountId: id('001', 3) }, 'Jean Roy')).toBe(false);
    expect(soql).toEqual([]);
    expect(held.mock.calls).toEqual([
      ['Account', QUORVATH],
      ['Account', id('001', 3)],
    ]);
  });

  it('are found through the record an email is about, and said unread where the org refuses it', async () => {
    const email = { Id: EMAIL, ParentId: CASE };
    const { companies, soql } = await reading();
    await companies.readFor('EmailMessage', DESCRIBED['EmailMessage'], [email], undefined);

    expect(soql).toEqual([`SELECT Id, AccountId FROM Case WHERE Id IN ('${CASE}')`]);
    expect(companies.leftIn('Quorvath Reliures', email, 'Quorvath Reliures')).toBe(true);
    expect(companies.notRead).toEqual([]);

    const refused = await reading({ refuse: true });
    await refused.companies.readFor('EmailMessage', DESCRIBED['EmailMessage'], [email], undefined);
    expect(refused.companies.notRead).toEqual([
      { objectApiName: 'Case', code: 'INVALID_FIELD', from: ['EmailMessage'] },
    ]);

    const held = await reading({ room: 0 });
    await held.companies.readFor('EmailMessage', DESCRIBED['EmailMessage'], [email], undefined);
    expect(held.onBound).toHaveBeenCalled();
    expect(held.companies.notRead).toEqual([]);
  });

  it('are those it left as they were too, of one that masks the recognized personal fields', async () => {
    const { companies } = await reading({ everyone: true });
    const about = { Id: CASE, AccountId: NORTHWIND };
    const readFor = vi.fn(async () => companies.take([{ Id: NORTHWIND, Name: 'Evergreen Inc' }]));
    await companies.readFor('Case', DESCRIBED['Case'], [about], { readFor });

    expect(readFor).toHaveBeenCalledWith('Case', expect.anything(), [{ AccountId: NORTHWIND }]);
    expect(companies.leftIn('Vu avec Evergreen', about, 'Vu avec Evergreen')).toBe(true);
    // The name made up in its place may begin as it does.
    expect(companies.leftIn('Vu avec Evergreen Co', about, 'Vu avec Evergreen Inc')).toBe(false);
  });

  it('are none of a masking that writes over the name of no account', () => {
    const companies = new CompaniesAMaskingLeft(
      { describe: vi.fn(), rows: vi.fn(), hasRoom: () => true, onBound: vi.fn() },
      false,
    );
    expect(companies.areSought).toBe(false);
    // But for the one the record named itself, in a field it wrote over.
    const title = 'Gérante de Quorvath Reliures';
    expect(companies.leftIn(title, { Id: id('00Q', 1) }, title)).toBe(false);
    expect(companies.leftIn(title, { Id: id('00Q', 1) }, title, ['Quorvath Reliures SARL'])).toBe(
      true,
    );
    expect(companies.lookupsOf(DESCRIBED['Case'])).toEqual([]);
  });
});
