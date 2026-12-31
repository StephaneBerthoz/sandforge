import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { parsePseudonymRules, withSchemaDefaults, type PseudonymRulesFile } from './rulesFile.js';
import { to18 } from '../../core/common/salesforceId.js';
import type { ExtractedDataset, FrozenDataset } from './types.js';

const SRC_ACCOUNT = to18('001A000000aaaaA');
const VALID_ID = to18('001A000000zzzzZ');
const NOW = new Date('2026-08-03T10:00:00Z');

const pseudonymizer = new DeterministicPseudonymizer('control-test-salt');
const control = new NonReidentificationControl();

function makeExtracted(): ExtractedDataset {
  return {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [],
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            sourceId: SRC_ACCOUNT,
            fields: {
              Id: SRC_ACCOUNT,
              Name: 'Acme Corp',
              Plate__c: 'AB-123-CD',
              Free__c: 'texte libre',
            },
          },
        ],
      },
    ],
  };
}

const rules: PseudonymRulesFile = parsePseudonymRules({
  rulesVersion: '1.0.0',
  rules: {
    'Account.Name': { generator: 'companyName' },
    'Account.Plate__c': { generator: 'registrationSIV' },
  },
});

function frozenWith(fields: Record<string, unknown>): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [{ objectApiName: 'Account', records: [{ referenceId: 'Account-000001', fields }] }],
    recordTypes: {},
    personContactSidecar: [],
  };
}

function checkByName(report: ReturnType<typeof control.run>, name: string) {
  const check = report.checks.find((c) => c.name === name);
  expect(check).toBeDefined();
  return check!;
}

describe('NonReidentificationControl — gate PASS', () => {
  it('passes on a properly anonymized dataset', () => {
    const extracted = makeExtracted();
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const report = control.run(extracted, frozen, rules, { author: 'qa-bot', now: () => NOW });
    expect(report.passed).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'substitution',
      'clear-empty',
      'formats',
      'no-residual-id',
    ]);
    for (const check of report.checks) {
      expect(check.violations).toEqual([]);
    }
    expect(report.author).toBe('qa-bot');
    expect(report.checkedAt).toBe(NOW.toISOString());
  });
});

describe('NonReidentificationControl — one failure per check', () => {
  it('check 1 fails when an original value survives in its own field', () => {
    const report = control.run(
      makeExtracted(),
      frozenWith({
        Name: 'Acme Corp', // not substituted
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Free__c: '',
      }),
      rules,
      { now: () => NOW },
    );
    expect(report.passed).toBe(false);
    const substitution = checkByName(report, 'substitution');
    expect(substitution.passed).toBe(false);
    expect(substitution.violations.some((v) => v.field === 'Name')).toBe(true);
  });

  it('check 1 catches a TRANSVERSAL leak (original value in another field)', () => {
    // Free__c has a non-clear, non-keep rule so clear-empty stays green:
    // the only possible violation is the transversal one.
    const transversalRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'companyName' },
        'Account.Plate__c': { generator: 'registrationSIV' },
        'Account.Free__c': { generator: 'contractNumber' },
      },
    });
    const report = control.run(
      makeExtracted(),
      frozenWith({
        Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Free__c: 'Acme Corp', // plate-in-brand-style leak: Name's value migrated here
      }),
      transversalRules,
      { now: () => NOW },
    );
    expect(report.passed).toBe(false);
    const substitution = checkByName(report, 'substitution');
    expect(substitution.passed).toBe(false);
    expect(substitution.violations.some((v) => v.detail.includes('transversal'))).toBe(true);
    // The leak is the ONLY violation: isolation proves the check discriminates.
    expect(report.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['substitution']);
  });

  it('check 2 fails on residue in a clear field', () => {
    const report = control.run(
      makeExtracted(),
      frozenWith({
        Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Free__c: 'résidu', // no rule → clear expected → must be empty
      }),
      rules,
      { now: () => NOW },
    );
    expect(report.passed).toBe(false);
    const clearEmpty = checkByName(report, 'clear-empty');
    expect(clearEmpty.passed).toBe(false);
    expect(clearEmpty.violations.some((v) => v.field === 'Free__c')).toBe(true);
    // The value may be the source's: the report names the field alone.
    expect(clearEmpty.violations[0].detail).toBe('residual value under "clear" generator');
  });

  it('check 3 fails when a format is not conserved (SIV)', () => {
    const report = control.run(
      makeExtracted(),
      frozenWith({
        Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
        Plate__c: 'XX-99', // invalid SIV shape
        Free__c: '',
      }),
      rules,
      { now: () => NOW },
    );
    expect(report.passed).toBe(false);
    const formats = checkByName(report, 'formats');
    expect(formats.passed).toBe(false);
    expect(formats.violations.some((v) => v.field === 'Plate__c')).toBe(true);
  });

  it('check 3 fails a redacted text that still holds an address, without repeating the text', () => {
    const redacting = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'companyName' },
        'Account.Plate__c': { generator: 'registrationSIV' },
        'Account.Free__c': { generator: 'redact' },
      },
    });
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.Free__c = 'write to someone@acme.example.com';
    const frozen = (free: string) =>
      frozenWith({
        Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Free__c: free,
      });

    const left = control.run(extracted, frozen('write to other@acme.example.com'), redacting);
    const formats = checkByName(left, 'formats');
    expect(formats.passed).toBe(false);
    expect(formats.violations[0]).toMatchObject({ field: 'Free__c' });
    expect(formats.violations[0].detail).not.toContain('acme');

    const done = control.run(
      extracted,
      frozen(pseudonymizer.pseudonymize('redact', 'write to someone@acme.example.com') as string),
      redacting,
    );
    expect(done.passed).toBe(true);
  });

  it('check 4 fails on a residual checksum-valid source ID', () => {
    const idRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'companyName' },
        'Account.Plate__c': { generator: 'registrationSIV' },
        // A non-clear rule so only check 4 can fire on the residual ID.
        'Account.Free__c': { generator: 'contractNumber' },
      },
    });
    const report = control.run(
      makeExtracted(),
      frozenWith({
        Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Free__c: VALID_ID,
      }),
      idRules,
      { now: () => NOW },
    );
    expect(report.passed).toBe(false);
    const noResidualId = checkByName(report, 'no-residual-id');
    expect(noResidualId.passed).toBe(false);
    expect(noResidualId.violations.some((v) => v.field === 'Free__c')).toBe(true);
    expect(report.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['no-residual-id']);
  });
});

describe('NonReidentificationControl — a phone held as a number', () => {
  const ruled = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: { 'Account.Mobile__c': { generator: 'phoneE164' } },
  });

  function reportOf(held: number, written: unknown) {
    const source = makeExtracted();
    source.objects[0].records[0].fields = { Mobile__c: held };
    return control.run(source, frozenWith({ Mobile__c: written }), ruled, { pseudonymizer });
  }

  it('passes a 0 left a 0, which rings no one, and refuses one written over it', () => {
    expect(reportOf(0, 0).passed).toBe(true);
    expect(reportOf(0, 33_698_765_432).passed).toBe(false);
  });

  it('refuses the number left as it was, and another that may ring someone', () => {
    const kept = reportOf(33_612_345_678, 33_612_345_678);
    expect(checkByName(kept, 'substitution')?.passed).toBe(false);
    const rings = reportOf(33_612_345_678, 33_712_345_678);
    expect(checkByName(rings, 'formats')?.violations).toMatchObject([
      { field: 'Mobile__c', detail: 'format not conserved for phoneE164' },
    ]);
    expect(JSON.stringify([kept, rings])).not.toMatch(/33[67]12345678/);
  });

  it('takes one kept for fiction, one of too few digits to ring, and none', () => {
    for (const written of [33_639_981_234, 639_981_234, 48_201_377, '']) {
      expect(reportOf(33_612_345_678, written).passed, String(written)).toBe(true);
    }
  });
});

describe('NonReidentificationControl — a field that holds a list', () => {
  const listed = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Account.Name': { generator: 'companyName' },
      'Account.Plate__c': { generator: 'email' },
      'Account.Free__c': { generator: 'phoneE164' },
    },
  });
  const lists = makeExtracted();
  Object.assign(lists.objects[0].records[0].fields, {
    Plate__c: 'jane@acme.com; bob@acme.com',
    Free__c: '0612345678 / 0711223344',
  });
  const written = (fields: Record<string, unknown>) =>
    checkByName(
      control.run(lists, frozenWith({ Name: 'Aster SAS', ...fields }), listed, { now: () => NOW }),
      'formats',
    );

  it('takes one pseudonym for each, and refuses one left among them', () => {
    const Plate__c = pseudonymizer.pseudonymize('email', 'jane@acme.com; bob@acme.com');
    const Free__c = pseudonymizer.pseudonymize('phoneE164', '0612345678 / 0711223344');
    expect(written({ Plate__c, Free__c }).violations).toEqual([]);
    expect(
      written({
        Plate__c: 'user-0a1b2c3d@example.invalid; bob@acme.com',
        Free__c: '+33639981234; 0711223344',
      }).violations.map(({ field }) => field),
    ).toEqual(['Plate__c', 'Free__c']);
  });
});

describe('NonReidentificationControl — a redacted text', () => {
  const redacting = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Account.Name': { generator: 'companyName' },
      'Account.Plate__c': { generator: 'registrationSIV' },
      'Account.Free__c': { generator: 'redact' },
    },
  });
  const withFree = (free: string): FrozenDataset =>
    frozenWith({
      Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
      Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
      Free__c: free,
    });

  it("check 1 fails a value of the record's own personal fields left within a redacted text, without repeating it", () => {
    // A loyalty code the org classifies, cleared, and the company's name: a
    // text that repeats them holds what redact takes out, and nothing checked
    // it.
    const classified = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'companyName' },
        'Account.Plate__c': { generator: 'registrationSIV' },
        'Account.Free__c': { generator: 'redact' },
        'Account.Loyalty__c': { generator: 'clear', basis: 'classification' },
      },
    });
    const extracted = makeExtracted();
    Object.assign(extracted.objects[0].records[0].fields, {
      Loyalty__c: 'LOY-884512',
      Free__c: 'Acme Corp renewed, loyalty LOY-884512',
    });
    const company = pseudonymizer.pseudonymize('companyName', 'Acme Corp') as string;
    const frozen = (free: string): FrozenDataset =>
      frozenWith({
        Name: company,
        Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
        Loyalty__c: '',
        Free__c: free,
      });

    const left = control.run(
      extracted,
      frozen(`${company} renewed, loyalty LOY-884512`),
      classified,
    );
    const substitution = checkByName(left, 'substitution');
    expect(substitution.violations).toEqual([
      expect.objectContaining({ field: 'Free__c', referenceId: 'Account-000001' }),
    ]);
    expect(substitution.violations[0].detail).toContain('Loyalty__c');
    expect(substitution.violations[0].detail).not.toContain('LOY');
    expect(left.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['substitution']);

    const done = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules: classified,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(done.objects[0].records[0].fields.Free__c).toBe(
      `${company} renewed, loyalty [REDACTED]`,
    );
    expect(control.run(extracted, done, classified).passed).toBe(true);
  });

  it('check 1 fails a town left within a redacted text where the street is held by another record of the object', () => {
    const extracted = makeExtracted();
    const [first] = extracted.objects[0].records;
    Object.assign(first.fields, { Ort__c: 'Wuppertal', Free__c: 'Treffen in Wuppertal' });
    const sourceId = to18('001A000000bbbbB');
    const other = { Id: sourceId, Name: 'Globex', Plate__c: 'CD-456-EF' };
    extracted.objects[0].records.push({
      referenceId: 'Account-000002',
      sourceId,
      fields: { ...other, Strasse__c: 'Lindenallee 4', Free__c: 'texte' },
    });
    const done = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(control.run(extracted, done, redacting).passed).toBe(true);

    const [written] = done.objects[0].records;
    written.fields.Free__c = 'Treffen in Wuppertal';
    const substitution = checkByName(control.run(extracted, done, redacting), 'substitution');
    expect(substitution.violations.map(({ field, detail }) => [field, detail])).toEqual([
      ['Free__c', expect.stringContaining('"Ort__c" left in the redacted text')],
    ]);
  });

  it.each([
    ['an IBAN', 'IBAN FR76 3000 6000 0112 3456 7890 189'],
    ['an IBAN', '<b>FR76 3000 6000</b> 0112 3456 7890 189'],
    ['a card number', 'carte 4111 1111 1111 1111'],
    ['a card number', 'carte <b>4111</b> 1111 <i>1111</i> 1111'],
    ['a social security number', 'NIR 1 85 05 <b>78 006 084 91</b>'],
    ['a phone number', 'tel <b>07 11</b> 22 33 44'],
    ['a phone number', 'tel +33 7 11 22 33 44'],
  ])('check 3 fails %s left within a redacted text, without repeating it: %s', (kind, free) => {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.Free__c = free;
    const formats = checkByName(control.run(extracted, withFree(free), redacting), 'formats');
    expect(formats.violations.map(({ field, detail }) => [field, detail])).toEqual([
      ['Free__c', `${kind} left in the redacted text`],
    ]);

    const redacted = pseudonymizer.pseudonymize('redact', free) as string;
    expect(control.run(extracted, withFree(redacted), redacting).passed).toBe(true);
  });

  it('check 3 passes the amounts, the dates and the numbers kept for fiction of a redacted text', () => {
    for (const free of [
      '<b>12</b> 500 <i>000</i> pièces le 12/03/2026',
      'commande 4500 1234 77',
      'tel +33 6 39 98 12 34',
    ]) {
      const extracted = makeExtracted();
      extracted.objects[0].records[0].fields.Free__c = free;
      const formats = checkByName(control.run(extracted, withFree(free), redacting), 'formats');
      expect(formats.violations, free).toEqual([]);
    }
  });

  it("check 1 fails the record's own name left within a redacted text, typed without its capitals nor its accents", () => {
    const person = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'companyName' },
        'Account.Plate__c': { generator: 'registrationSIV' },
        'Account.FirstName': { generator: 'firstName' },
        'Account.LastName': { generator: 'lastName' },
        'Account.Free__c': { generator: 'redact' },
      },
    });
    const extracted = makeExtracted();
    Object.assign(extracted.objects[0].records[0].fields, {
      FirstName: 'Will',
      LastName: 'Müller',
      Free__c: 'will muller asked for a quote',
    });
    const options = { extracted, rules: person, pseudonymizer, datasetVersion: '1.0.0' };
    const done = new FrozenDatasetAnonymizer().anonymize(options);
    const { fields } = done.objects[0].records[0];
    expect(fields.Free__c).toBe(`${fields.FirstName} ${fields.LastName} asked for a quote`);
    expect(checkByName(control.run(extracted, done, person), 'substitution').passed).toBe(true);

    fields.Free__c = 'will muller asked for a quote';
    const left = checkByName(control.run(extracted, done, person), 'substitution');
    expect(left.violations.map(({ field, detail }) => [field, detail])).toEqual([
      [
        'Free__c',
        'transversal leak: original value of "FirstName" left in the redacted text "Free__c"',
      ],
      [
        'Free__c',
        'transversal leak: original value of "LastName" left in the redacted text "Free__c"',
      ],
    ]);
  });

  describe('of a case whose web form gives a name', () => {
    const wroteIn = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Case.SuppliedName': { generator: 'lastName' },
        'Case.Description': { generator: 'redact' },
      },
    });

    /** A case of Jean Dupont's as the rules write it, or as given, and what the control says of it. */
    function controlled(Description: string, written?: string) {
      const extracted: ExtractedDataset = {
        ...makeExtracted(),
        objects: [
          {
            objectApiName: 'Case',
            records: [
              {
                referenceId: 'Case-000001',
                sourceId: to18('500A000000aaaaA'),
                fields: { SuppliedName: 'Jean Dupont', Description },
              },
            ],
          },
        ],
      };
      const frozen = new FrozenDatasetAnonymizer().anonymize({
        extracted,
        rules: wroteIn,
        pseudonymizer,
        datasetVersion: '1.0.0',
      });
      const { fields } = frozen.objects[0].records[0];
      if (written !== undefined) fields.Description = written;
      const report = control.run(extracted, frozen, wroteIn, { pseudonymizer });
      return {
        text: String(fields.Description),
        left: report.checks.flatMap(({ violations }) => violations.map(({ detail }) => detail)),
      };
    }

    it.each([
      'Bonjour, voir www.dupont-plomberie.example. Cordialement',
      'Mon profil : https://linkedin.example/in/dupont',
      '<p>Voir <a href="https://x.example/dupont">Dupont</a>, merci</p>',
      `https://org.example/lightning/r/Case/${VALID_ID}/view?for=dupont`,
      'https://linkedin.example/in/jean-dupont?of=dupont',
      'Ecrire à jean.dupont@acme.example',
    ])(
      'passes what redact wrote, a link that holds the last name left as every link: %s',
      (text) => {
        // One such case among thousands refused the whole extraction.
        expect(controlled(text).left).toEqual([]);
      },
    );

    it('leaves the link as it was, and takes the name out beside it', () => {
      const { text } = controlled('M. Dupont, www.dupont-plomberie.example');
      expect(text).toMatch(/^M\. (?!Dupont)\p{L}+, www\.dupont-plomberie\.example$/u);
    });

    it('still fails the last name left beside such a link', () => {
      const text = 'M. Dupont, www.dupont-plomberie.example';
      expect(controlled(text, text).left).toEqual([
        'transversal leak: original value of "SuppliedName" left in the redacted text "Description"',
      ]);
    });
  });

  it('reads a redacted text of 100,000 characters with no address in it in one pass', () => {
    const extracted = makeExtracted();
    const free = `${'texte'.repeat(20_000)}!`;
    extracted.objects[0].records[0].fields.Free__c = free;

    const worked = cpuTimer();
    const report = control.run(extracted, withFree(free), redacting);
    expect(worked()).toBeLessThan(2_500);
    expect(report.passed).toBe(true);
  });

  it('check 4 fails a record id left within a redacted text, without repeating the text', () => {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.Free__c = `duplicate of ${VALID_ID}`;

    const left = control.run(extracted, withFree(`duplicate of ${VALID_ID}`), redacting);
    const noResidualId = checkByName(left, 'no-residual-id');
    expect(noResidualId.passed).toBe(false);
    expect(noResidualId.violations).toEqual([
      expect.objectContaining({ field: 'Free__c', referenceId: 'Account-000001' }),
    ]);
    expect(noResidualId.violations[0].detail).not.toContain(VALID_ID);
    expect(left.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['no-residual-id']);

    expect(control.run(extracted, withFree('duplicate of [RECORD ID]'), redacting).passed).toBe(
      true,
    );
  });
});

describe('NonReidentificationControl — what a record keeps on purpose', () => {
  const RECORD_TYPE = to18('012A00000000001');
  const OTHER_TYPE = to18('012A00000000002');
  const empty = parsePseudonymRules({ rulesVersion: '1.0.0', rules: {} });

  /** An account of a record type whose name is its developer name, with fields that mirror it. */
  function mirrored(fields: Record<string, unknown>): ExtractedDataset {
    return {
      asOf: '2026-08-01T00:00:00Z',
      unboundedObjects: [],
      fileFields: {},
      recordTypeMap: [
        {
          id: RECORD_TYPE,
          sobjectType: 'Account',
          developerName: 'Particulier',
          name: 'Particulier',
        },
        { id: OTHER_TYPE, sobjectType: 'Account', developerName: 'Societe', name: 'Société' },
      ],
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              sourceId: SRC_ACCOUNT,
              fields: { Id: SRC_ACCOUNT, RecordTypeId: RECORD_TYPE, ...fields },
            },
          ],
        },
      ],
    };
  }

  it("does not count a field that mirrors the record type's name as a leak into RecordTypeId", () => {
    // Run against a real org, three such fields made fifty "leaks".
    const extracted = mirrored({
      TECH_RecordTypeDeveloperName__c: 'Particulier',
      RecordtypeName__c: 'Particulier',
      LastName: 'Martin',
    });
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules: empty,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields.RecordTypeId).toBe('Particulier');
    const report = control.run(extracted, frozen, empty, { now: () => NOW });
    expect(checkByName(report, 'substitution').violations).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it('does not count a value a kept picklist holds as a leak of a field that repeats it', () => {
    const extracted = mirrored({ Segment_Text__c: 'Premium', Segment__c: 'Premium' });
    const rules = withSchemaDefaults(
      empty,
      new Map([
        [
          'Account',
          [
            {
              name: 'Segment__c',
              type: 'picklist',
              restrictedPicklist: true,
              picklistValues: ['Premium'],
            },
          ],
        ],
      ]),
      new PIIDetector(),
    );
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields.Segment__c).toBe('Premium');
    expect(control.run(extracted, frozen, rules, { now: () => NOW }).passed).toBe(true);
  });

  it('still fails a cleared personal value found in another field', () => {
    const rules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Account.Description': { generator: 'contractNumber' } },
    });
    const report = control.run(
      mirrored({ LastName: 'Martin', Description: 'Dossier' }),
      frozenWith({ RecordTypeId: 'Particulier', LastName: '', Description: 'Martin' }),
      rules,
      { now: () => NOW },
    );

    expect(report.passed).toBe(false);
    expect(checkByName(report, 'substitution').violations).toEqual([
      expect.objectContaining({
        field: 'Description',
        detail: 'transversal leak: original value of "LastName" found in "Description"',
      }),
    ]);
  });

  it("still fails a personal value found in RecordTypeId that is not the record type's name", () => {
    const report = control.run(
      mirrored({ LastName: 'Martin', RecordtypeName__c: 'Société' }),
      frozenWith({ RecordTypeId: 'Martin', LastName: '', RecordtypeName__c: '' }),
      empty,
      { now: () => NOW },
    );

    expect(checkByName(report, 'substitution').violations).toEqual([
      expect.objectContaining({
        field: 'RecordTypeId',
        detail: 'transversal leak: original value of "LastName" found in "RecordTypeId"',
      }),
    ]);
  });

  it("still fails the name of another record type than the record's own in RecordTypeId", () => {
    const report = control.run(
      mirrored({ RecordtypeName__c: 'Société' }),
      frozenWith({ RecordTypeId: 'Société', RecordtypeName__c: '' }),
      empty,
      { now: () => NOW },
    );

    expect(report.passed).toBe(false);
  });
});

describe('NonReidentificationControl — a value its generalizing rule writes as it was', () => {
  const general = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Account.Birthdate__c': { generator: 'dateMonthStart' },
      'Account.BillingPostalCode': { generator: 'postalCodeGeneralize' },
      'Account.ShippingPostalCode': { generator: 'postalCodeGeneralize' },
      'Account.Latitude__c': { generator: 'geoRound1' },
      'Account.Mileage__c': { generator: 'kmRound10' },
      'Account.Code__c': { generator: 'contractNumber' },
    },
  });

  /** The control's violations on one account of these fields, once anonymized. */
  function violationsOf(fields: Record<string, unknown>) {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = { Id: SRC_ACCOUNT, ...fields };
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules: general,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    return control.run(extracted, frozen, general).checks.flatMap((c) => c.violations);
  }

  it.each([
    { Birthdate__c: '1985-06-01' },
    { Birthdate__c: '1985-06-01T00:00:00.000Z' },
    { BillingPostalCode: '75000' },
    { BillingPostalCode: '69' },
    { Latitude__c: 48.9 },
    { Mileage__c: 120 },
    { Mileage__c: 0 },
  ])('passes %j, already as general as the rule makes it', (fields) => {
    // One contact in thirty is born on the 1st: each refused the whole extraction.
    expect(violationsOf(fields)).toEqual([]);
  });

  it('passes a postal code that becomes the one another address of the record holds', () => {
    expect(violationsOf({ BillingPostalCode: '13008', ShippingPostalCode: '13000' })).toEqual([]);
  });

  it.each(['94043-1351', 'SW1A 1AA', '1012 AB', 'M5V 3L9', '100-0001', 'L-1009'])(
    'passes the shape the rule gives the postal code %s',
    (code) => {
      expect(violationsOf({ BillingPostalCode: code })).toEqual([]);
    },
  );

  it.each(['94000-1351', '94000', '95000-0000', 'SW0X 0XA'])(
    'check 3 fails %s, no general form of the postal code 94043-1351',
    (written) => {
      const extracted = makeExtracted();
      extracted.objects[0].records[0].fields = {
        Id: SRC_ACCOUNT,
        BillingPostalCode: '94043-1351',
      };

      const report = control.run(extracted, frozenWith({ BillingPostalCode: written }), general);

      expect(checkByName(report, 'formats').violations.map((v) => v.field)).toEqual([
        'BillingPostalCode',
      ]);
    },
  );

  it('check 3 fails a value less general than its rule makes it, and repeats none of it', () => {
    // Each says more of a person than the rule lets it: the control asked the
    // rule's own code, or nothing, what a general value is.
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = {
      Id: SRC_ACCOUNT,
      Birthdate__c: '1985-06-12',
      BillingPostalCode: '94043-1351',
      Latitude__c: 48.8566,
      Mileage__c: 123456,
    };

    const report = control.run(
      extracted,
      frozenWith({
        Birthdate__c: '1985-06-11',
        BillingPostalCode: '94043-0000',
        Latitude__c: 48.86,
        Mileage__c: 123455,
      }),
      general,
    );

    const { violations } = checkByName(report, 'formats');
    expect(violations.map((v) => v.field)).toEqual([
      'Birthdate__c',
      'BillingPostalCode',
      'Latitude__c',
      'Mileage__c',
    ]);
    expect(violations.map((v) => v.detail).join(' ')).not.toMatch(/1985|94043|48\.86|123455/);
  });

  it('passes a lookup a generalizing rule names, which holds the reference of its record', () => {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = { Id: SRC_ACCOUNT, BillingPostalCode: SRC_ACCOUNT };

    const report = control.run(
      extracted,
      frozenWith({ BillingPostalCode: 'Account-000001' }),
      general,
    );

    expect(report.passed).toBe(true);
  });

  it('still fails a value the rule makes more general, left as it was', () => {
    const extracted = makeExtracted();
    const exact = { Birthdate__c: '1985-06-12', BillingPostalCode: '75012', Latitude__c: 48.87 };
    extracted.objects[0].records[0].fields = { Id: SRC_ACCOUNT, ...exact };

    const report = control.run(extracted, frozenWith(exact), general);

    expect(checkByName(report, 'substitution').violations.map((v) => v.field)).toEqual([
      'Birthdate__c',
      'BillingPostalCode',
      'Latitude__c',
    ]);
  });

  it('still fails a general value copied into a field whose own rule did not write it', () => {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = {
      Id: SRC_ACCOUNT,
      BillingPostalCode: '75000',
      Code__c: 'C-12',
    };

    const report = control.run(
      extracted,
      frozenWith({ BillingPostalCode: '75000', Code__c: '75000' }),
      general,
    );

    expect(checkByName(report, 'substitution').violations.map((v) => v.field)).toEqual(['Code__c']);
  });
});

describe("NonReidentificationControl — a value a field's own rule writes, equal to another by chance", () => {
  const drawn = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Account.StartDate__c': { generator: 'dateShift' },
      'Account.EndDate__c': { generator: 'dateShift' },
      'Account.Contact__c': { generator: 'lastName' },
      'Account.Assistant__c': { generator: 'lastName' },
    },
  });

  /** The control's violations on one account of these fields, written as given or by the rules. */
  function violationsOf(fields: Record<string, unknown>, written?: Record<string, unknown>) {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = { Id: SRC_ACCOUNT, ...fields };
    const frozen = written
      ? frozenWith(written)
      : new FrozenDatasetAnonymizer().anonymize({
          extracted,
          rules: drawn,
          pseudonymizer,
          datasetVersion: '1.0.0',
        });
    return control
      .run(extracted, frozen, drawn, { pseudonymizer })
      .checks.flatMap((c) => c.violations.map((v) => v.detail));
  }

  /** A day before another by as many days as the salt shifts a date. */
  const shiftBefore = (day: string): string =>
    new Date(Date.parse(`${day}T00:00:00Z`) - pseudonymizer.dateShiftDays * 86_400_000)
      .toISOString()
      .slice(0, 10);

  it('passes a contract that lasted as long as the dates are shifted', () => {
    // Among a thousand contracts one lasts exactly that long, and it refused them all.
    const start = shiftBefore('2026-06-01');
    expect(violationsOf({ StartDate__c: start, EndDate__c: '2026-06-01' })).toEqual([]);
  });

  it("passes a name drawn for one person that is another's of the record", () => {
    const assistant = Array.from({ length: 1000 }, (_, i) => `Assistant ${i}`).find(
      (name) => pseudonymizer.pseudonymize('lastName', name) === 'Fontaine',
    );
    expect(assistant).toBeDefined();
    expect(violationsOf({ Contact__c: 'Fontaine', Assistant__c: assistant })).toEqual([]);
  });

  it('still fails a date or a name copied from another field, which its own rule did not write', () => {
    expect(
      violationsOf(
        {
          StartDate__c: '2025-04-01',
          EndDate__c: '2026-06-01',
          Contact__c: 'Fontaine',
          Assistant__c: 'Durand',
        },
        {
          StartDate__c: shiftBefore('2025-04-01'),
          EndDate__c: '2025-04-01',
          Contact__c: pseudonymizer.pseudonymize('lastName', 'Fontaine'),
          Assistant__c: 'Fontaine',
        },
      ),
    ).toEqual([
      'transversal leak: original value of "StartDate__c" found in "EndDate__c"',
      'transversal leak: original value of "Contact__c" found in "Assistant__c"',
    ]);
  });
});

describe('NonReidentificationControl — absence vs emptiness semantics', () => {
  it('absent and null clear-fields are NOT confounded with non-empty residue', () => {
    const extracted = makeExtracted();
    // Original Free__c was already null → nothing to substitute, and the
    // frozen record may omit the field entirely (tree-export semantics).
    extracted.objects[0].records[0].fields.Free__c = null;
    const frozen: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: {
                Name: pseudonymizer.pseudonymize('companyName', 'Acme Corp'),
                Plate__c: pseudonymizer.pseudonymize('registrationSIV', 'AB-123-CD'),
                // Free__c absent — acceptable, not a residue.
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const report = control.run(extracted, frozen, rules, { now: () => NOW });
    expect(report.passed).toBe(true);
  });
});

describe('NonReidentificationControl — objects left out on purpose', () => {
  it('does not report an object the anonymizer left out as a missing record', () => {
    // An object that holds files is left out of the dataset; the
    // control read their absence as a record lost, and failed every
    // extraction that reached a quote document.
    const extracted = makeExtracted();
    extracted.fileFields = { QuoteDocument: ['Document'] };
    extracted.objects.push({
      objectApiName: 'QuoteDocument',
      records: [
        {
          referenceId: 'QuoteDocument-000001',
          sourceId: 'doc',
          fields: { Id: 'doc', Document: 'JVBERi0xLjQK' },
        },
      ],
    });
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.filesLeftOut).toEqual(['QuoteDocument']);

    const report = control.run(extracted, frozen, rules, { now: () => NOW });

    expect(checkByName(report, 'substitution').violations).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it('still reports a record lost from an object that was kept', () => {
    const extracted = makeExtracted();
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    frozen.objects[0].records = [];

    const report = control.run(extracted, frozen, rules, { now: () => NOW });

    expect(checkByName(report, 'substitution').violations[0].detail).toBe(
      'record missing from the frozen dataset',
    );
  });
});

describe('NonReidentificationControl — a field kept without a rule', () => {
  const REAL_ADDRESS = 'jane.doe@customer.example';
  const segment = (picklistValues: string[]) =>
    withSchemaDefaults(
      parsePseudonymRules({ rulesVersion: '1.0.0', rules: {} }),
      new Map([
        [
          'Account',
          [{ name: 'Segment__c', type: 'picklist', restrictedPicklist: true, picklistValues }],
        ],
      ]),
      new PIIDetector(),
    );

  /** The control of one account whose fields the dataset kept as read. */
  function keptAsRead(fields: Record<string, unknown>, held: PseudonymRulesFile) {
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields = { Id: SRC_ACCOUNT, ...fields };
    return control.run(extracted, frozenWith(fields), held, { now: () => NOW });
  }

  it.each([
    [REAL_ADDRESS, 'an address or a phone number kept without a rule'],
    ['+33 1 23 45 67 89', 'an address or a phone number kept without a rule'],
    ['Jane Doe', 'a value its picklist does not list, kept without a rule'],
  ])('refuses %s in a restricted picklist, and never repeats it', (value, detail) => {
    // Listed or not: a list of addresses is no list of words.
    for (const listed of value === 'Jane Doe' ? [[], ['Gold']] : [[], [value]]) {
      const report = keptAsRead({ Segment__c: value }, segment(listed));

      expect(report.passed).toBe(false);
      expect(checkByName(report, 'clear-empty').violations).toEqual([
        expect.objectContaining({ field: 'Segment__c', referenceId: 'Account-000001', detail }),
      ]);
      expect(JSON.stringify(report)).not.toContain(value);
    }
  });

  it("refuses an address in one of the platform's own settings", () => {
    const report = keptAsRead(
      { CurrencyIsoCode: REAL_ADDRESS },
      parsePseudonymRules({ rulesVersion: '1.0.0', rules: {} }),
    );

    expect(report.passed).toBe(false);
    expect(checkByName(report, 'clear-empty').violations).toEqual([
      expect.objectContaining({ field: 'CurrencyIsoCode' }),
    ]);
  });

  it('passes a value the list holds, a made-up address, and what a person approved keeping', () => {
    expect(keptAsRead({ Segment__c: 'gold' }, segment(['Gold'])).passed).toBe(true);
    const madeUp = 'c1a2@example.invalid';
    expect(keptAsRead({ Segment__c: madeUp }, segment([madeUp])).passed).toBe(true);
    expect(
      keptAsRead(
        { Segment__c: REAL_ADDRESS },
        parsePseudonymRules({
          rulesVersion: '1.0.0',
          rules: { 'Account.Segment__c': { generator: 'keep', approved: true } },
        }),
      ).passed,
    ).toBe(true);
  });
});
