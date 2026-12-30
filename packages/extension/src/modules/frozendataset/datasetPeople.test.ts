import { describe, expect, it } from 'vitest';
import { DatasetNames, peopleOfADataset, type PeopleSource } from './datasetPeople.js';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { parsePseudonymRules } from './rulesFile.js';
import type { ExtractedDataset, PeopleOfADataset } from './types.js';

type Row = Record<string, unknown>;

const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const CASE = idOf('500', 1);
const ASTRID = idOf('003', 1);
const ROSE = idOf('003', 2);
const GRACE = idOf('005', 1);

const pseudonymizer = new DeterministicPseudonymizer('people-test-salt');
const REDACTED = { 'Case.Description': { generator: 'redact' } };
const rulesOf = (more: Record<string, unknown> = {}) =>
  parsePseudonymRules({ rulesVersion: '1.0.0', rules: { ...REDACTED, ...more } });

/** A dataset of the rows given, by object. */
function datasetOf(rows: Record<string, Row[]>, people?: PeopleOfADataset): ExtractedDataset {
  return {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [],
    objects: Object.entries(rows).map(([objectApiName, held]) => ({
      objectApiName,
      records: held.map((fields, at) => ({
        referenceId: `${objectApiName}-${at + 1}`,
        sourceId: String(fields.Id),
        fields,
      })),
    })),
    ...(people ? { people } : {}),
  };
}

const aCase = (Description: string, more: Row = {}): Row => ({
  Id: CASE,
  Description,
  ContactId: ASTRID,
  OwnerId: GRACE,
  ...more,
});
const ASTRID_ROW = { Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' };
const LEFT_OUT: PeopleOfADataset = {
  named: [{ objectApiName: 'Contact', rows: [ASTRID_ROW] }],
  notRead: [],
};

/** What the dataset holds of the case's description, and what the control says of it. */
function descriptionOf(extracted: ExtractedDataset, rules = rulesOf()) {
  const frozen = new FrozenDatasetAnonymizer().anonymize({
    extracted,
    rules,
    pseudonymizer,
    datasetVersion: '1.0.0',
  });
  const report = new NonReidentificationControl().run(extracted, frozen, rules, { pseudonymizer });
  const cases = frozen.objects.find(({ objectApiName }) => objectApiName === 'Case');
  return { text: String(cases?.records[0].fields.Description), report, frozen };
}

/** An org of the rows given, and what it was asked. */
function sourceOf(rows: Record<string, Row[]>, refuses: readonly string[] = []) {
  const soqls: string[] = [];
  const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
  const names = [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }];
  const described: Record<string, ReadonlyArray<{ name: string; referenceTo?: string[] }>> = {
    Case: [
      { name: 'Id' },
      { name: 'Description' },
      lookup('ContactId', 'Contact'),
      lookup('OwnerId', 'Group', 'User'),
    ],
    Contact: names,
    User: names,
    Account: [{ name: 'Id' }, { name: 'Description' }],
  };
  const source: PeopleSource = {
    describe: async (name) => described[name] ?? [],
    query: async (soql) => {
      soqls.push(soql);
      const from = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      if (refuses.includes(from)) {
        throw Object.assign(new Error('refused'), { errorCode: 'INSUFFICIENT_ACCESS' });
      }
      const [, name, list] = /(\w+) IN \(([^)]*)\)/.exec(soql) ?? [];
      const [, after = ''] = /Id > '(\w+)'/.exec(soql) ?? [];
      const [, most = Infinity] = /LIMIT (\d+)$/.exec(soql) ?? [];
      return (rows[from] ?? [])
        .filter((row) => list.includes(`'${String(row[name])}'`) && String(row['Id']) > after)
        .slice(0, Number(most));
    },
    stopped: () => false,
  };
  return { source, soqls };
}

describe('peopleOfADataset', () => {
  const CONTACTS = [ASTRID_ROW];
  const USERS = [{ Id: GRACE, FirstName: 'Grace', LastName: 'Okafor' }];

  it('reads the people the records with a redacted text point at, two hundred a request, those it holds aside', async () => {
    const cases = Array.from({ length: 450 }, (_, n) =>
      aCase('a text', { Id: idOf('500', n + 1), ContactId: idOf('003', n + 1) }),
    );
    const contacts = cases.map(({ ContactId }) => ({ ...ASTRID_ROW, Id: ContactId }));
    const { source, soqls } = sourceOf({ Contact: contacts, User: USERS });

    const people = await peopleOfADataset(
      datasetOf({ Case: cases, Contact: contacts.slice(0, 50) }),
      rulesOf(),
      source,
    );

    expect(people.notRead).toEqual([]);
    expect(people.named.map(({ objectApiName, rows }) => [objectApiName, rows.length])).toEqual([
      ['User', 1],
      ['Contact', 200],
      ['Contact', 200],
    ]);
    // The contact roles of 450 cases are asked for too, two hundred a request.
    expect(soqls.map((soql) => /FROM (\w+)/.exec(soql)?.[1])).toEqual([
      ...Array.from({ length: 3 }, () => 'CaseContactRole'),
      'User',
      'Contact',
      'Contact',
    ]);
  });

  it('reads no more people than it keeps the names of, and says so', async () => {
    const account = idOf('001', 1);
    const contacts = Array.from({ length: 2_500 }, (_, n) => ({
      ...ASTRID_ROW,
      Id: idOf('003', n + 1),
      AccountId: account,
    }));
    const { source, soqls } = sourceOf({ Contact: contacts, AccountContactRelation: [] });
    const dataset = datasetOf({ Account: [{ Id: account, Description: 'a text' }] });
    const rules = rulesOf({ 'Account.Description': { generator: 'redact' } });

    const people = await peopleOfADataset(dataset, rules, source, 2_000);

    expect(people.named.map(({ rows }) => rows.length)).toEqual([2_000]);
    // Whom the relations would have named is not known either.
    expect(people.notRead).toEqual([
      { object: 'Contact', past: 2_000 },
      { object: 'AccountContactRelation', past: 2_000 },
    ]);
    expect(soqls.filter((soql) => / FROM Contact /.test(soql))).toHaveLength(1);
    expect((await peopleOfADataset(dataset, rules, source)).notRead).toEqual([]);
  });

  it('asks nothing where no record holds a text the rules redact', async () => {
    const { source, soqls } = sourceOf({ Contact: CONTACTS, User: USERS });
    const kept = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Case.Description': { generator: 'keep', approved: true } },
    });

    expect(await peopleOfADataset(datasetOf({ Case: [aCase('a text')] }), kept, source)).toEqual({
      named: [],
      notRead: [],
    });
    await peopleOfADataset(datasetOf({ Case: [aCase('  ')] }), rulesOf(), source);
    expect(soqls).toEqual([]);
  });

  it('counts those the source does not give, by object, and goes on with the others', async () => {
    const { source } = sourceOf({ User: [] }, ['Contact', 'CaseContactRole']);

    const people = await peopleOfADataset(
      datasetOf({ Case: [aCase('a text')] }),
      rulesOf(),
      source,
    );

    expect(people).toEqual({
      named: [],
      // Whom the roles of the case tie to it, nothing says.
      notRead: [
        { object: 'CaseContactRole' },
        { object: 'Contact', people: 1 },
        { object: 'User', people: 1 },
      ],
    });
  });
});

describe('DatasetNames', () => {
  it('writes for someone the dataset holds the name their own record gets, a cleared one as [REDACTED]', () => {
    const rules = rulesOf({
      'Contact.FirstName': { generator: 'firstName' },
      'Contact.LastName': { generator: 'lastName' },
    });
    const held = datasetOf({
      Case: [aCase('LINDQVIST Astrid called.')],
      Contact: [ASTRID_ROW],
    });

    const { text, report, frozen } = descriptionOf(held, rules);
    const contact = frozen.objects.find(({ objectApiName }) => objectApiName === 'Contact');
    const { FirstName, LastName } = contact?.records[0].fields ?? {};
    expect(text).toContain(String(FirstName));
    expect(text).toContain(String(LastName));
    expect(text).toMatch(/ called\.$/);
    expect(report.passed).toBe(true);

    // With no rule for a contact's names, the dataset holds none.
    expect(descriptionOf(held).text).toMatch(/^\[REDACTED\].* called\.$/);
  });

  it('writes over two words that are a name as often, and leaves them where the sentence says the words', () => {
    const naming = (FirstName: string, LastName: string): PeopleOfADataset => ({
      named: [{ objectApiName: 'Contact', rows: [{ Id: ROSE, FirstName, LastName }] }],
      notRead: [],
    });
    for (const [first, last, text] of [
      ['Sandy', 'Fields', 'Complaint against sandy fields'],
      ['Heather', 'Brooks', 'when heather brooks the manager called, we agreed'],
      ['Rose', 'Waters', 'Attendees: John Smith, waters rose, Paul Roy'],
      ['Rose', 'Waters', '<p>Rose waters, directrice</p>'],
    ]) {
      const said = descriptionOf(datasetOf({ Case: [aCase(text)] }, naming(first, last)));
      expect(said.text, text).not.toMatch(new RegExp(`${first} ${last}|${last} ${first}`, 'i'));
      expect(said.report.passed, text).toBe(true);
    }
    for (const text of ['the waters rose by 3 cm', '<p>the waters rose</p>']) {
      const said = descriptionOf(datasetOf({ Case: [aCase(text)] }, naming('Rose', 'Waters')));
      expect(said.text).toBe(text);
      expect(said.report.passed, text).toBe(true);
    }
  });

  it('makes up a name for someone it does not hold, the same wherever the salt meets it, unless the rules keep theirs', () => {
    const extracted = datasetOf({ Case: [aCase('Parcel of Astrid Lindqvist.')] }, LEFT_OUT);
    const first = String(pseudonymizer.pseudonymize('firstName', 'Astrid'));
    const last = String(pseudonymizer.pseudonymize('lastName', 'Lindqvist'));

    const { text, report } = descriptionOf(extracted);
    expect(text).toBe(`Parcel of ${first} ${last}.`);
    expect(report.passed).toBe(true);

    const kept = rulesOf({
      'Contact.FirstName': { generator: 'keep', approved: true },
      'Contact.LastName': { generator: 'keep', approved: true },
    });
    expect(descriptionOf(extracted, kept).text).toBe('Parcel of Astrid Lindqvist.');
    expect(descriptionOf(extracted, kept).report.passed).toBe(true);
  });

  it('leaves the words that only look like them, and a first name of someone the record does not point at', () => {
    const rose = { Id: ROSE, FirstName: 'Rose', LastName: 'Waters' };
    const people: PeopleOfADataset = {
      named: [{ objectApiName: 'Contact', rows: [ASTRID_ROW, rose] }],
      notRead: [],
    };
    const said = 'Rose waters the garden by Lindqvist Bay. A rose for each. Astrid Street.';
    const { text } = descriptionOf(datasetOf({ Case: [aCase(said, { ContactId: null })] }, people));

    expect(text).toBe(said);
  });

  it('replaces a full name a link holds, which the control then finds nothing left of', () => {
    const first = String(pseudonymizer.pseudonymize('firstName', 'Astrid'));
    const last = String(pseudonymizer.pseudonymize('lastName', 'Lindqvist'));
    for (const [sign, other] of [
      ['.', '%20'],
      ['-', '_'],
    ]) {
      const link = (one: string, two: string): string =>
        `Astrid Lindqvist: https://people.example/${one}${sign}${two}, ` +
        `<a href="https://people.example/?q=${one}${other}${two}">profile</a>`;
      const extracted = datasetOf({ Case: [aCase(link('astrid', 'lindqvist'))] }, LEFT_OUT);

      const { text, report } = descriptionOf(extracted);

      expect(text).toBe(link(first, last).replace('Astrid Lindqvist', `${first} ${last}`));
      expect(report.checks.flatMap(({ violations }) => violations)).toEqual([]);
    }
  });

  it('leaves a link that names no one, and passes the control with it', () => {
    const mark = { Id: ROSE, FirstName: 'Mark', LastName: 'Stone' };
    const people = { named: [{ objectApiName: 'Contact', rows: [ASTRID_ROW, mark] }], notRead: [] };
    const said =
      'https://parcels.example/please-mark-stone-as-delivered, https://people.example/astrid/2026';
    const { text, report } = descriptionOf(datasetOf({ Case: [aCase(said)] }, people));

    expect(text).toBe(said);
    expect(report.passed).toBe(true);
  });

  it('leaves a link that says a first or a last name alone, whoever the text is about, and passes the control', () => {
    const last = String(pseudonymizer.pseudonymize('lastName', 'Lindqvist'));
    const site = 'www.lindqvist-plumbing.example, https://people.example/astrid/2026';
    const { text, report } = descriptionOf(
      datasetOf({ Case: [aCase(`Lindqvist called: ${site}`)] }, LEFT_OUT),
    );

    expect(text).toBe(`${last} called: ${site}`);
    expect(report.checks.flatMap(({ violations }) => violations)).toEqual([]);
  });

  it('takes out the last name alone after a title, set in bold or not, of someone with no first name too', () => {
    const petit = { Id: ROSE, LastName: 'Petit' };
    const people = { named: [{ objectApiName: 'Contact', rows: [petit] }], notRead: [] };
    const last = String(pseudonymizer.pseudonymize('lastName', 'Petit'));
    for (const [open, close] of [
      ['', ''],
      ['<b>', '</b>'],
    ]) {
      const said = (name: string): string => `Seen Mme ${open}${name}${close}, a petit souci`;
      const { text, report } = descriptionOf(datasetOf({ Case: [aCase(said('Petit'))] }, people));

      expect(text).toBe(said(last));
      expect(report.passed).toBe(true);
    }
  });

  it('fails the control on a full name left in a link', () => {
    const said = 'See https://people.example/astrid.lindqvist';
    const extracted = datasetOf({ Case: [aCase(said)] }, LEFT_OUT);
    const { frozen } = descriptionOf(extracted);
    frozen.objects[0].records[0].fields.Description = said.replace('d.l', 'd%20l');

    const report = new NonReidentificationControl().run(extracted, frozen, rulesOf(), {
      pseudonymizer,
    });

    expect(report.checks.flatMap(({ violations }) => violations)).toHaveLength(1);
  });

  it('fails the control on a full name left, whatever its case, and says none of it', () => {
    const extracted = datasetOf({ Case: [aCase('Parcel of astrid lindqvist.')] }, LEFT_OUT);
    const { frozen } = descriptionOf(extracted);
    frozen.objects[0].records[0].fields.Description = 'Parcel of Lindqvist Astrid.';

    const report = new NonReidentificationControl().run(extracted, frozen, rulesOf(), {
      pseudonymizer,
    });

    const left = report.checks.flatMap(({ violations }) => violations);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      check: 'substitution',
      objectApiName: 'Case',
      field: 'Description',
    });
    expect(JSON.stringify(report)).not.toMatch(/Astrid|Lindqvist/i);
  });

  it('passes the control where the name made up for one is the name of another', () => {
    const first = String(pseudonymizer.pseudonymize('firstName', 'Astrid'));
    const last = String(pseudonymizer.pseudonymize('lastName', 'Lindqvist'));
    const people: PeopleOfADataset = {
      named: [
        {
          objectApiName: 'Contact',
          rows: [ASTRID_ROW, { Id: ROSE, FirstName: first, LastName: last }],
        },
      ],
      notRead: [],
    };
    const { text, report } = descriptionOf(
      datasetOf({ Case: [aCase(`Astrid Lindqvist, not ${first} ${last}.`)] }, people),
    );

    expect(text).toContain(`${first} ${last}, not `);
    expect(text).not.toContain('Astrid');
    expect(report.passed).toBe(true);
  });

  it('looks for no one where nobody is named', () => {
    expect(new DatasetNames(datasetOf({}), rulesOf(), pseudonymizer).around({ Id: CASE })).toBe(
      undefined,
    );
  });
});
