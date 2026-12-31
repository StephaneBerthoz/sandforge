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
      lookup('AccountId', 'Account'),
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

  it('reads the account of a record its texts point at and the dataset does not hold, and says one it could not', async () => {
    const account = idOf('001', 1);
    const quorvath = { Id: account, Name: 'Quorvath Reliures SARL' };
    const comment = {
      Id: idOf('00a', 1),
      CommentBody: 'Vu chez Quorvath Reliures',
      ParentId: CASE,
    };
    const rules = rulesOf({ 'CaseComment.CommentBody': { generator: 'redact' } });
    const reading = (rows: Record<string, Row[]>) => {
      const { source, soqls } = sourceOf({ Account: [quorvath], ...rows });
      const describe: PeopleSource['describe'] = async (name) =>
        name === 'CaseComment'
          ? [{ name: 'CommentBody' }, { name: 'ParentId', referenceTo: ['Case'] }]
          : source.describe(name);
      return { source: { ...source, describe }, soqls };
    };
    const onIt = { Id: CASE, AccountId: account };

    const left = reading({ Case: [onIt] });
    const people = await peopleOfADataset(
      datasetOf({ CaseComment: [comment] }),
      rules,
      left.source,
    );
    expect(people).toEqual({
      named: [{ objectApiName: 'Account', rows: [quorvath] }],
      between: [onIt],
      notRead: [],
    });
    const names = new DatasetNames(
      { ...datasetOf({ CaseComment: [comment] }), people },
      rules,
      pseudonymizer,
    );
    expect(names.around(comment)?.companies.map(({ original }) => original)).toEqual([
      'Quorvath Reliures SARL',
    ]);

    // One the dataset holds is asked for nowhere, a text in it or not.
    const held = reading({});
    await peopleOfADataset(datasetOf({ CaseComment: [comment], Case: [onIt] }), rules, held.source);
    expect(held.soqls.filter((soql) => / FROM Case /.test(soql))).toEqual([]);

    const lost = reading({ Case: [] });
    const { notRead } = await peopleOfADataset(
      datasetOf({ CaseComment: [comment] }),
      rules,
      lost.source,
    );
    expect(notRead).toEqual([{ object: 'Case' }]);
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

  it('writes for a record of an admin’s object that is someone the name its own Name gets', () => {
    const PATIENT = idOf('a01', 1);
    const rules = rulesOf({
      'Patient__c.Name': { generator: 'fullName' },
      'Patient__c.First_Name__c': { generator: 'firstName' },
    });
    const held = datasetOf({
      Case: [aCase('Lindqvist Astrid called.', { ContactId: null, Patient__c: PATIENT })],
      Patient__c: [{ Id: PATIENT, Name: 'Astrid Lindqvist', First_Name__c: 'Astrid' }],
    });

    const { text, report, frozen } = descriptionOf(held, rules);
    const patient = frozen.objects.find(({ objectApiName }) => objectApiName === 'Patient__c');
    const { Name, First_Name__c: first } = patient?.records[0].fields ?? {};
    const [, last] = String(Name).split(' ');
    expect(Name).toBe(`${String(first)} ${last}`);
    expect(text).toBe(`${last} ${String(first)} called.`);
    expect(report.passed).toBe(true);
  });

  it('writes for one whose object has a field for each name the ones those fields get, held or not', () => {
    const PATIENT = idOf('a0P', 1);
    const rules = rulesOf({
      'Patient__c.First_Name__c': { generator: 'firstName' },
      'Patient__c.Last_Name__c': { generator: 'lastName' },
    });
    const row = {
      Id: PATIENT,
      Name: 'P-0001',
      First_Name__c: 'Octavia',
      Last_Name__c: 'Pemberwick',
    };
    const about = aCase('Octavia Pemberwick called about P-0001.', {
      ContactId: null,
      Patient__c: PATIENT,
    });
    const { text, report, frozen } = descriptionOf(
      datasetOf({ Case: [about], Patient__c: [row] }),
      rules,
    );
    const patient = frozen.objects.find(({ objectApiName }) => objectApiName === 'Patient__c');
    const { First_Name__c: first, Last_Name__c: last } = patient?.records[0].fields ?? {};
    expect(first).not.toBe('Octavia');
    expect(text).toBe(`${String(first)} ${String(last)} called about P-0001.`);
    expect(report.passed).toBe(true);

    // Left out of the dataset, the names its source gave: one made up for each.
    const left = {
      named: [
        {
          objectApiName: 'Patient__c',
          rows: [{ Id: PATIENT, FirstName: 'Octavia', LastName: 'Pemberwick' }],
        },
      ],
      notRead: [],
    };
    const without = descriptionOf(datasetOf({ Case: [about] }, left), rules);
    expect(without.text).toMatch(/ called about P-0001\.$/);
    expect(without.text).not.toMatch(/Octavia|Pemberwick/);
    expect(without.report.passed).toBe(true);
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

  describe('the half of a full name', () => {
    /** What the control says of a dataset whose text became `now`, and the text the dataset holds. */
    const controlOf = (said: string, now: (written: string) => string) => {
      const extracted = datasetOf({ Case: [aCase(said)] }, LEFT_OUT);
      const { frozen, text } = descriptionOf(extracted);
      frozen.objects[0].records[0].fields.Description = now(text);
      const report = new NonReidentificationControl().run(extracted, frozen, rulesOf(), {
        pseudonymizer,
      });
      return { report, violations: report.checks.flatMap(({ violations }) => violations) };
    };
    const [first, last] = ['Astrid', 'Lindqvist'].map((name, at) =>
      String(pseudonymizer.pseudonymize(at === 0 ? 'firstName' : 'lastName', name)),
    ) as [string, string];

    it.each([
      ['the first name before a made-up last one', () => [first, 'Astrid'] as const],
      ['the last name after a made-up first one', () => [last, 'Lindqvist'] as const],
      ['the first name alone', () => [`${first} ${last}`, 'Astrid'] as const],
    ])('fails the control on %s, and says none of it', (_, change) => {
      const [from, to] = change();
      const { report, violations } = controlOf(
        '<p>Bonjour Astrid Lindqvist,</p><p>Votre colis est parti.</p>',
        (text) => {
          expect(text).toContain(`Bonjour ${first} ${last},`);
          return text.replace(from, to);
        },
      );
      expect(report.passed).toBe(false);
      expect(violations.map(({ field, detail }) => [field, detail])).toEqual([
        [
          'Description',
          'transversal leak: a first or a last name, of a full name its source says, left in the redacted text "Description"',
        ],
      ]);
      expect(JSON.stringify(report)).not.toMatch(/Astrid|Lindqvist/i);
    });

    it.each([
      'Astrid et Astrid Lindqvist.',
      'Astrid Lindqvist. Astrid est absente.',
      'LINDQVIST ASTRID / Astrid Lindqvist',
    ])('passes the control on what the dataset wrote: %s', (said) => {
      expect(controlOf(said, (text) => text).violations).toEqual([]);
    });

    it('passes the control on a word that is the first name of someone else it holds', () => {
      const rose = { Id: ROSE, FirstName: 'Rose', LastName: 'Quillfeather' };
      const people: PeopleOfADataset = {
        named: [{ objectApiName: 'Contact', rows: [ASTRID_ROW, rose] }],
        notRead: [],
      };
      const said = 'Rose pâle, livrée à Rose Quillfeather. Pierre bleue.';
      const { text, report } = descriptionOf(datasetOf({ Case: [aCase(said)] }, people));
      expect(text).toMatch(/^Rose pâle, livrée à /);
      expect(text).not.toMatch(/à Rose|Quillfeather/);
      expect(report.passed).toBe(true);
    });
  });

  describe('a name left, in any form a text writes it', () => {
    const made = ['Astrid', 'Lindqvist'].map((name, at) =>
      String(pseudonymizer.pseudonymize(at === 0 ? 'firstName' : 'lastName', name)),
    ) as [string, string];
    const loginOf = ([first, last]: readonly [string, string]): string =>
      `${first.charAt(0)}${last}`.toLowerCase();
    const said = (form: string, [first, last]: readonly [string, string]): string =>
      form
        .replaceAll('{first}', first)
        .replaceAll('{last}', last)
        .replaceAll('{login}', loginOf([first, last]));

    it.each([
      ['a last name after its title', 'Mme {last} a dit'],
      ['one in bold', 'Mme <b>{last}</b> a dit'],
      ['one a tag alone parts from a label', '<label>Dossier 12</label>Mme {last} a dit'],
      ['a last name before its first one', '<p>vu <b>{last}</b> ({first})</p>'],
      ['a full name over two tags', '<p>vu <b>{first}</b> <i>{last}</i></p>'],
      ['one a sign parts', '<p>vu <b>{first}</b> / <b>{last}</b></p>'],
      ['one beside a label', '<p><b>Contact</b><i>{first}</i> {last}</p>'],
      ['one without a space', 'joint {first}{last}'],
      ['one in the name of a file', 'joint CV_{first}_{last}.pdf'],
      ['a login', 'login: {login}'],
      ['one in bold after its word', 'login <b>{login}</b>'],
    ])('fails the control on %s', (_, form) => {
      const real = said(form, ['Astrid', 'Lindqvist']);
      const extracted = datasetOf({ Case: [aCase(real)] }, LEFT_OUT);
      const { frozen, text, report } = descriptionOf(extracted);
      expect(text).toBe(said(form, made));
      expect(report.checks.flatMap(({ violations }) => violations)).toEqual([]);

      frozen.objects[0].records[0].fields.Description = real;
      const control = new NonReidentificationControl().run(extracted, frozen, rulesOf(), {
        pseudonymizer,
      });
      expect(control.passed).toBe(false);
      expect(JSON.stringify(control)).not.toMatch(/Astrid|Lindqvist/i);
    });

    it.each([
      ['a dataset that holds the case', (held: Row) => ({ rows: { Case: [held] }, between: [] })],
      ['one that does not', (held: Row) => ({ rows: {}, between: [held] })],
    ])(
      'fails the control on a name alone in a comment on the case of its person, in %s',
      (_, at) => {
        const { rows, between } = at({ Id: CASE, ContactId: ASTRID });
        const rules = rulesOf({ 'CaseComment.CommentBody': { generator: 'redact' } });
        const form = '{first} injoignable, {last} sera rappelée';
        const real = said(form, ['Astrid', 'Lindqvist']);
        const comment = { Id: idOf('00a', 1), ParentId: CASE, CommentBody: real };
        const extracted = datasetOf({ CaseComment: [comment], ...rows }, { ...LEFT_OUT, between });
        const frozen = new FrozenDatasetAnonymizer().anonymize({
          extracted,
          rules,
          pseudonymizer,
          datasetVersion: '1.0.0',
        });
        const passes = () =>
          new NonReidentificationControl().run(extracted, frozen, rules, { pseudonymizer }).passed;
        const { fields } = frozen.objects[0].records[0];
        expect(fields.CommentBody).toBe(said(form, made));
        expect(passes()).toBe(true);
        for (const left of ['{first} injoignable', 'Le dossier {last} avance']) {
          fields.CommentBody = said(left, ['Astrid', 'Lindqvist']);
          expect(passes(), left).toBe(false);
        }
      },
    );

    it('fails the control on a last name a tag cuts in its middle', () => {
      const real = '<p>vu Astrid Lind<b>qvist</b></p>';
      const extracted = datasetOf({ Case: [aCase(real)] }, LEFT_OUT);
      const { frozen, text, report } = descriptionOf(extracted);
      expect(text).toBe(`<p>vu ${made[0]} ${made[1]}<b></b></p>`);
      expect(report.passed).toBe(true);
      frozen.objects[0].records[0].fields.Description = real;
      const control = new NonReidentificationControl().run(extracted, frozen, rulesOf(), {
        pseudonymizer,
      });
      expect(control.passed).toBe(false);
    });

    it('passes the control on the words of a sentence that are names too', () => {
      const rose = { Id: ROSE, FirstName: 'Rose', LastName: 'Waters' };
      const people = { named: [{ objectApiName: 'Contact', rows: [rose] }], notRead: [] };
      for (const text of [
        '<p>The <b>waters</b> rose by 3 cm</p>',
        'login: rwatersson',
        'Mme Water',
      ]) {
        const { text: kept, report } = descriptionOf(datasetOf({ Case: [aCase(text)] }, people));
        expect(kept).toBe(text);
        expect(report.passed, text).toBe(true);
      }
    });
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

describe('the companies of a dataset', () => {
  const ACCOUNT = idOf('001', 1);
  const OTHER = idOf('001', 2);
  const OPPORTUNITY = idOf('006', 1);
  const LEAD = idOf('00Q', 1);
  const NAME = 'Quorvath Reliures';
  const made = String(pseudonymizer.pseudonymize('companyName', NAME));
  const account = { Id: ACCOUNT, Name: NAME };
  const COMPANIES = {
    'Account.Name': { generator: 'companyName' },
    'Lead.Company': { generator: 'companyName' },
    'Case.SuppliedCompany': { generator: 'companyName' },
  };
  const redacted = (...fields: string[]) =>
    parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        ...COMPANIES,
        ...Object.fromEntries(fields.map((field) => [field, { generator: 'redact' }])),
      },
    });
  const accountsNamed = (...rows: Row[]): PeopleOfADataset => ({
    named: [{ objectApiName: 'Account', rows }],
    notRead: [],
  });

  /** A field of the first record of an object, once frozen, and what the control finds. */
  function frozenField(extracted: ExtractedDataset, of: string, rules = redacted(of)) {
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const [objectApiName, field] = of.split('.');
    const held = frozen.objects.find((object) => object.objectApiName === objectApiName);
    const violations = (dataset = frozen) =>
      new NonReidentificationControl()
        .run(extracted, dataset, rules, { pseudonymizer })
        .checks.flatMap((check) => check.violations);
    return { text: held?.records[0].fields[field], fields: held?.records[0].fields, violations };
  }

  const mail = (company: string): string =>
    `<p>Regards,<br><b>${company}</b></p><a href="https://desk.example/?q=${company.replaceAll(' ', '%20')}">file</a>`;

  it.each<[string, (company: string) => string, Row, Row]>([
    ['Opportunity.Name', (it) => `${it} - presse 2027`, { AccountId: ACCOUNT }, {}],
    ['Contact.Title', (it) => `Gérante de ${it}`, { AccountId: ACCOUNT }, {}],
    ['Case.Subject', (it) => `Devis ${it}`, { AccountId: ACCOUNT }, {}],
    ['Case.Description', (it) => `Seen with ${it}, twice.\n${it}`, { AccountId: ACCOUNT }, {}],
    ['Contract.Name', (it) => `${it} 2027`, { AccountId: ACCOUNT }, {}],
    ['Order.Name', (it) => `Order of ${it}`, { AccountId: ACCOUNT }, {}],
    ['Quote.Name', (it) => `Quote for ${it}`, { OpportunityId: OPPORTUNITY }, {}],
    ['Task.Subject', (it) => `Call ${it}`, { WhatId: OPPORTUNITY }, {}],
    ['CaseComment.CommentBody', (it) => `${it} agrees`, { ParentId: CASE }, {}],
    ['EmailMessage.TextBody', (it) => `Regards,\n${it}`, { ParentId: CASE }, {}],
    ['EmailMessage.HtmlBody', mail, { ParentId: CASE }, {}],
    ['Lead.Title', (it) => `Buyer at ${it}`, { Company: NAME }, { Id: LEAD }],
    ['Case.Subject', (it) => `Site of ${it}`, { SuppliedCompany: NAME }, {}],
    ['Task.Description', (it) => `Rang ${it}`, { WhoId: LEAD }, {}],
  ])('%s is written the name the dataset gives that company', (of, said, lookups, more) => {
    const [objectApiName, field] = of.split('.');
    const beside: Record<string, Row[]> = {
      Account: [account],
      Opportunity: [{ Id: OPPORTUNITY, AccountId: ACCOUNT }],
      Case: [{ Id: CASE, AccountId: ACCOUNT }],
      Lead: [{ Id: LEAD, Company: NAME }],
    };
    const record = { Id: idOf('999', 1), ...lookups, ...more, [field]: said(NAME) };
    const extracted = datasetOf({ ...beside, [objectApiName]: [record] });

    const { text, violations } = frozenField(extracted, of);

    expect(text).toBe(said(made));
    expect(violations()).toEqual([]);
  });

  it('writes one name for the record of a company and for the texts about it, by its short name too', () => {
    const extracted = datasetOf({
      Account: [{ Id: ACCOUNT, Name: `${NAME} SARL`, Description: `${NAME} moved.` }],
      Opportunity: [{ Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `QUORVATH RELIURES SARL - 2027` }],
    });
    const rules = redacted('Opportunity.Name', 'Account.Description');

    const { Name, Description } = frozenField(extracted, 'Account.Description', rules).fields ?? {};
    const { text, violations } = frozenField(extracted, 'Opportunity.Name', rules);

    expect(Name).toBe(pseudonymizer.pseudonymize('companyName', `${NAME} SARL`));
    expect(text).toBe(`${String(Name)} - 2027`);
    expect(Description).not.toMatch(/quorvath/i);
    expect(violations()).toEqual([]);
  });

  it('makes one up for an account it does not hold, and takes a cleared one out', () => {
    const opportunity = { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${NAME} - presse` };
    const apart = datasetOf({ Opportunity: [opportunity] }, accountsNamed(account));
    expect(frozenField(apart, 'Opportunity.Name').text).toBe(`${made} - presse`);

    const cleared = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Opportunity.Name': { generator: 'redact' } },
    });
    const held = datasetOf({ Opportunity: [opportunity], Account: [account] });
    const { text, violations } = frozenField(held, 'Opportunity.Name', cleared);
    expect(text).toBe('[REDACTED] - presse');
    expect(violations()).toEqual([]);
  });

  it('makes one up for a company whose field older rules read as a text', () => {
    const rules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Lead.Company': { generator: 'redact' }, 'Lead.Title': { generator: 'redact' } },
    });
    const lead = { Id: LEAD, Company: NAME, Title: `Buyer at ${NAME}` };
    const { fields, violations } = frozenField(datasetOf({ Lead: [lead] }), 'Lead.Title', rules);

    expect(fields).toMatchObject({ Company: made, Title: `Buyer at ${made}` });
    expect(violations()).toEqual([]);
  });

  it('keeps the name the rules keep, and passes the control with it', () => {
    const rules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'keep', approved: true },
        'Opportunity.Name': { generator: 'redact' },
      },
    });
    const opportunity = { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${NAME} - presse` };
    for (const extracted of [
      datasetOf({ Opportunity: [opportunity], Account: [account] }),
      datasetOf({ Opportunity: [opportunity] }, accountsNamed(account)),
    ]) {
      const { text, violations } = frozenField(extracted, 'Opportunity.Name', rules);
      expect(text).toBe(opportunity.Name);
      expect(violations()).toEqual([]);
    }
  });

  it.each<[string, string, Row, Row]>([
    ['a company of another record', `Same words as ${NAME}`, account, { AccountId: OTHER }],
    ['no company at all', `Same words as ${NAME}`, account, {}],
    ['a word of the sentence', 'An orange box', { Id: ACCOUNT, Name: 'Orange SA' }, {}],
    ['part of a longer word', 'Quorvath Reliuresque', account, {}],
    ['a person account, which is no company', NAME, { ...account, IsPersonAccount: true }, {}],
    ['a link that says part of it', 'See https://www.quorvath.example/shop', account, {}],
  ])('leaves the words of %s, and passes the control', (_, said, row, lookups) => {
    const tied = row === account && !('AccountId' in lookups) && said.startsWith('Same');
    const extracted = datasetOf(
      {
        Opportunity: [
          { Id: OPPORTUNITY, ...(tied ? {} : { AccountId: ACCOUNT }), ...lookups, Name: said },
        ],
      },
      accountsNamed(row),
    );
    const { text, violations } = frozenField(extracted, 'Opportunity.Name');

    expect(text).toBe(said);
    expect(violations()).toEqual([]);
  });

  it('fails the control on the name of a company left in a text, whatever its case, and says none of it', () => {
    const opportunity = { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${NAME} - presse` };
    const extracted = datasetOf({ Opportunity: [opportunity], Account: [account] });
    const { fields, violations } = frozenField(extracted, 'Opportunity.Name');
    for (const left of [opportunity.Name, 'QUORVATH RELIURES - presse', `${made}, ${NAME}`]) {
      Object.assign(fields ?? {}, { Name: left });

      const found = violations();

      expect(found, left).toHaveLength(1);
      expect(found[0]).toMatchObject({
        check: 'substitution',
        objectApiName: 'Opportunity',
        referenceId: 'Opportunity-1',
        field: 'Name',
      });
      expect(JSON.stringify(found)).not.toMatch(/quorvath|reliures/i);
    }
  });

  it.each(['Global', 'Express', 'SAP', 'Service Client', 'Orange'])(
    'refuses no dataset for a company named by a word any text says: %s',
    (name) => {
      const row = { Id: ACCOUNT, Name: name };
      const opportunity = { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${name} - presse` };
      const extracted = datasetOf({ Opportunity: [opportunity], Account: [row] });
      const { fields, violations } = frozenField(extracted, 'Opportunity.Name');
      Object.assign(fields ?? {}, { Name: opportunity.Name });

      expect(violations()).toEqual([]);
    },
  );

  it('asks for the accounts its records point at and it does not hold, one of a case for its comments', async () => {
    const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
    const described: Record<string, ReadonlyArray<{ name: string; referenceTo?: string[] }>> = {
      Opportunity: [lookup('AccountId', 'Account'), { name: 'Name' }],
      Case: [lookup('AccountId', 'Account')],
      CaseComment: [lookup('ParentId', 'Case'), { name: 'CommentBody' }],
      Account: [
        { name: 'Name' },
        { name: 'FirstName' },
        { name: 'LastName' },
        { name: 'IsPersonAccount' },
      ],
    };
    const person = { Id: OTHER, Name: 'Astrid Lindqvist', LastName: 'Lindqvist' };
    const rows: Row[] = [
      { ...account, IsPersonAccount: false },
      { ...person, FirstName: 'Astrid', IsPersonAccount: true },
      { Id: idOf('001', 3), Name: 'Zelmira Papeterie', IsPersonAccount: false },
    ];
    const soqls: string[] = [];
    const source: PeopleSource = {
      describe: async (name) => described[name] ?? [],
      query: async (soql) => {
        soqls.push(soql);
        return / FROM Account /.test(soql)
          ? rows.filter(({ Id }) => soql.includes(String(Id)))
          : [];
      },
      stopped: () => false,
    };
    const extracted = datasetOf({
      Opportunity: [
        { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${NAME} - presse` },
        { Id: idOf('006', 2), AccountId: OTHER, Name: 'Astrid Lindqvist, a reliure' },
      ],
      Case: [{ Id: CASE, AccountId: idOf('001', 3) }],
      CaseComment: [{ Id: idOf('00a', 1), ParentId: CASE, CommentBody: 'Zelmira Papeterie rang' }],
    });
    const rules = redacted('Opportunity.Name', 'CaseComment.CommentBody');

    const people = await peopleOfADataset(extracted, rules, source);

    expect(people.notRead).toEqual([]);
    expect(soqls.filter((soql) => / FROM Account /.test(soql))).toHaveLength(2);
    const frozen = { ...extracted, people };
    expect(frozenField(frozen, 'Opportunity.Name', rules).text).toBe(`${made} - presse`);
    expect(frozenField(frozen, 'CaseComment.CommentBody', rules).text).toBe(
      `${String(pseudonymizer.pseudonymize('companyName', 'Zelmira Papeterie'))} rang`,
    );
    expect(frozenField(frozen, 'Opportunity.Name', rules).violations()).toEqual([]);
  });

  it('counts the accounts the source does not give', async () => {
    const lookup = { name: 'AccountId', referenceTo: ['Account'] };
    const source: PeopleSource = {
      describe: async (name) => (name === 'Opportunity' ? [lookup] : [{ name: 'Name' }]),
      query: async () => [],
      stopped: () => false,
    };
    const opportunity = { Id: OPPORTUNITY, AccountId: ACCOUNT, Name: `${NAME} - presse` };

    const people = await peopleOfADataset(
      datasetOf({ Opportunity: [opportunity] }),
      redacted('Opportunity.Name'),
      source,
    );

    expect(people).toEqual({ named: [], notRead: [{ object: 'Account', people: 1 }] });
  });
});
