import { describe, expect, it } from 'vitest';
import {
  DeterministicPseudonymizer,
  FROZEN_SALT_ENV_VAR,
  MissingSaltError,
  PSEUDONYM_GENERATORS,
  type PseudonymGenerator,
} from './DeterministicPseudonymizer.js';

const SALT_A = 'test-salt-alpha';
const SALT_B = 'test-salt-beta';

const pA = new DeterministicPseudonymizer(SALT_A);
const pB = new DeterministicPseudonymizer(SALT_B);

/**
 * Generators whose output is HMAC-derived — a different salt MUST produce
 * a different output. Generalization generators (keep, clear,
 * postalCodeGeneralize, dateMonthStart, geoRound1, kmRound10) are
 * salt-independent by design.
 */
const HMAC_DERIVED: Array<[PseudonymGenerator, unknown]> = [
  ['firstName', 'Jean'],
  ['lastName', 'Dupont'],
  ['fullName', 'Jean Dupont'],
  ['companyName', 'Acme Assistance'],
  ['phoneE164', '+33612345678'],
  ['email', 'jean.dupont@example.com'],
  ['registrationSIV', 'AB-123-CD'],
  ['contractNumber', 'CTR-2024-AB123'],
  ['dateShift', '2024-03-15'],
  ['redact', 'Call back on +33 6 12 34 56 78 or at jean.dupont@example.com'],
];

describe('DeterministicPseudonymizer — salt handling', () => {
  it('refuses to start without a salt, with a message that works in bash and in PowerShell', () => {
    expect(() => new DeterministicPseudonymizer('')).toThrow(MissingSaltError);
    expect(() => new DeterministicPseudonymizer('')).toThrow(FROZEN_SALT_ENV_VAR);
    const said = new MissingSaltError().message;
    expect(said).toContain(`export ${FROZEN_SALT_ENV_VAR}=`);
    expect(said).toContain(`$env:${FROZEN_SALT_ENV_VAR} =`);
    expect(said).toContain('--salt-file');
  });

  it('exposes a 12-hex SHA-256 fingerprint, never the salt', () => {
    expect(pA.saltFingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(pA.saltFingerprint).not.toBe(pB.saltFingerprint);
  });
});

describe('DeterministicPseudonymizer — determinism of every generator', () => {
  const cases: Array<[PseudonymGenerator, unknown]> = [
    ['keep', 'anything'],
    ['clear', 'secret'],
    ...HMAC_DERIVED,
    ['postalCodeGeneralize', '75012'],
    ['dateMonthStart', '1985-06-23'],
    ['geoRound1', 48.8566],
    ['kmRound10', 12344],
  ];

  it.each(cases)('%s: same input ⇒ same output', (generator, value) => {
    const first = pA.pseudonymize(generator, value);
    const second = new DeterministicPseudonymizer(SALT_A).pseudonymize(generator, value);
    expect(first).toEqual(second);
  });

  it.each(HMAC_DERIVED)('%s: different salt ⇒ different output', (generator, value) => {
    expect(pA.pseudonymize(generator, value)).not.toEqual(pB.pseudonymize(generator, value));
  });

  it('supports all documented generator names', () => {
    expect(PSEUDONYM_GENERATORS).toContain('dateShift');
    expect(PSEUDONYM_GENERATORS).toContain('redact');
    expect(PSEUDONYM_GENERATORS).toContain('fullName');
    expect(PSEUDONYM_GENERATORS).toHaveLength(16);
  });

  it('null/undefined pass through for every generator', () => {
    for (const generator of PSEUDONYM_GENERATORS) {
      expect(pA.pseudonymize(generator, null)).toBeNull();
      expect(pA.pseudonymize(generator, undefined)).toBeUndefined();
    }
  });
});

describe('DeterministicPseudonymizer — cross-object joins', () => {
  it('same value on different objects/fields ⇒ same pseudonym', () => {
    // The HMAC input is "generator|value" only — no object, no field.
    const onContact = pA.pseudonymize('lastName', 'Dupont'); // Contact.LastName
    const onAccount = pA.pseudonymize('lastName', 'Dupont'); // Account.Name (same rule)
    const onAsset = pA.pseudonymize('lastName', 'Dupont'); // Asset.Beneficiary__c
    expect(onContact).toBe(onAccount);
    expect(onContact).toBe(onAsset);
  });
});

describe('DeterministicPseudonymizer — a whole name', () => {
  const both = (first: string, last: string): string =>
    `${String(pA.pseudonymize('firstName', first))} ${String(pA.pseudonymize('lastName', last))}`;

  it.each([
    ['Marie Durand', 'Marie', 'Durand'],
    ['Durand, Marie', 'Marie', 'Durand'],
    ['DURAND Marie', 'Marie', 'DURAND'],
    ['Marie de la Tour', 'Marie', 'de la Tour'],
  ])(
    '%s takes what its first and its last name take in fields of their own',
    (name, first, last) => {
      expect(pA.pseudonymize('fullName', name)).toBe(both(first, last));
    },
  );

  it('takes those the record’s other fields hold, which say the words apart', () => {
    expect(
      pA.pseudonymize('fullName', 'Jean Pierre Roy', undefined, {
        first: 'Jean Pierre',
        last: 'Roy',
      }),
    ).toBe(both('Jean Pierre', 'Roy'));
    expect(pA.pseudonymize('fullName', 'P-00042', undefined, { last: 'Roy' })).toBe(
      both('P-00042', 'Roy'),
    );
  });
});

describe('DeterministicPseudonymizer — formats', () => {
  it('firstName / lastName are one made-up word each', () => {
    expect(String(pA.pseudonymize('firstName', 'Jean'))).toMatch(/^[\p{Lu}][\p{L}]+$/u);
    expect(String(pA.pseudonymize('lastName', 'Dupont'))).toMatch(/^[\p{Lu}][\p{L}]+$/u);
    expect(pA.pseudonymize('firstName', 'Jean')).not.toBe('Jean');
  });

  it('companyName is a two-part fictional name', () => {
    const out = String(pA.pseudonymize('companyName', 'Acme'));
    expect(out).toMatch(/^\p{Lu}\p{L}+ [\p{L} ]+$/u);
    expect(out).not.toContain('Acme');
  });

  it('phoneE164 gives a number no country gives', () => {
    expect(pA.pseudonymize('phoneE164', '+33612345678')).toMatch(/^\+343\d{11}$/);
  });

  it('phoneE164 gives one number to a number, however it is written', () => {
    const one = pA.pseudonymize('phoneE164', '+33 1 98 76 54 32');
    for (const written of ['01 98 76 54 32', '0198765432', '0033 1.98.76.54.32', '+33198765432']) {
      expect(pA.pseudonymize('phoneE164', written), written).toBe(one);
    }
    expect(pA.pseudonymize('phoneE164', '01 98 76 54 33')).not.toBe(one);
  });

  it('email lands on example.invalid', () => {
    expect(pA.pseudonymize('email', 'jean.dupont@example.com')).toMatch(
      /^user-[0-9a-f]{8}@example\.invalid$/,
    );
  });

  it('gives each address of a list its own, the one it has alone, names and case left out', () => {
    const one = pA.pseudonymize('email', 'jean.dupont@example.com');
    const two = pA.pseudonymize('email', 'ada@acme.com');
    expect(pA.pseudonymize('email', '"Dupont, Jean" <Jean.Dupont@example.com>; ada@acme.com')).toBe(
      `${one}; ${two}`,
    );
    expect(pA.pseudonymize('email', 'Jean <jean.dupont@example.com>')).toBe(one);
    expect(pA.pseudonymize('redact', 'cc: jean.dupont@example.com')).toBe(`cc: ${one}`);
    // What is no address is still given one.
    expect(pA.pseudonymize('email', 'n/a')).toMatch(/^user-[0-9a-f]{8}@example\.invalid$/);
  });

  it('holds a list to its field by whole addresses', () => {
    const list = Array.from({ length: 200 }, (_, i) => `p${i}@acme.com`).join('; ');
    const held = String(pA.pseudonymize('email', list, 4000));
    expect(held.length).toBeLessThanOrEqual(4000);
    expect(held).toMatch(/^[a-z0-9-]+@example\.invalid(?:; [a-z0-9-]+@example\.invalid)+$/);
    expect(held.split('; ').length).toBeGreaterThan(150);
  });

  it('gives each number of a list its own, and one to a number whatever its layout holds', () => {
    const both = [
      pA.pseudonymize('phoneE164', '0612345678'),
      pA.pseudonymize('phoneE164', '0711223344'),
    ];
    expect(pA.pseudonymize('phoneE164', '06 12 34 56 78 / 07 11 22 33 44')).toBe(both.join('; '));
    expect(new Set(both).size).toBe(2);
    // A field that takes one alone, in a clone, draws it from the range kept for fiction.
    expect(pA.oneOf('phoneE164', '0612345678 / 0711223344')).toMatch(/^\+3363998\d{4}$/);
  });

  it('registrationSIV keeps the AA-123-BB shape (letters without I/O/Q)', () => {
    const out = String(pA.pseudonymize('registrationSIV', 'AB-123-CD'));
    expect(out).toMatch(/^[A-HJ-NPR-Z]{2}-\d{3}-[A-HJ-NPR-Z]{2}$/);
  });

  it('contractNumber preserves shape: digit→digit, letter→letter, rest kept', () => {
    const out = String(pA.pseudonymize('contractNumber', 'CTR-2024-AB123'));
    expect(out).toMatch(/^[A-Z]{3}-\d{4}-[A-Z]{2}\d{3}$/);
    expect(out).toHaveLength('CTR-2024-AB123'.length);
    expect(out).not.toBe('CTR-2024-AB123');
  });

  it('contractNumber gives what is typed in A to Z and 0 to 9 the value it always gave', () => {
    // A dataset, or a Sync done again on the same salt, matches what the last one wrote.
    const p = new DeterministicPseudonymizer('unit-test-salt-A');
    for (const [value, given] of [
      ['CTR-2024-AB123', 'NZN-2159-IM070'],
      ['Quorvath', 'Jethwjdc'],
      ['7', '8'],
      ['42', '48'],
      ['a.b_c/9 Z — 10 €', 'g.v_x/1 T — 25 €'],
      ['x'.repeat(40), 'iagpkwnarfhgyvbgjopjsqrmmcgbrtafamvhaebz'],
    ]) {
      expect(p.pseudonymize('contractNumber', value)).toBe(given);
    }
  });

  it.each([
    'Юлия',
    '山田太郎',
    '\u0639\u0644\u064a',
    'Zoé Güneş',
    'クヴォルヴァス',
    'Νίκος',
    '김철수',
    'राम',
    'é',
    '李',
    '\u0663',
  ])('contractNumber leaves no letter and no digit of %s where it stood, for any salt', (value) => {
    for (let i = 0; i < 200; i++) {
      const p = new DeterministicPseudonymizer(`salt-${i}`);
      const drawn = String(p.pseudonymize('contractNumber', value));
      expect(drawn).not.toBe(value);
      expect(drawn.normalize('NFD').replace(/\p{M}/gu, '')).not.toBe(
        value.normalize('NFD').replace(/\p{M}/gu, ''),
      );
      expect(drawn).not.toMatch(/[éüş]/);
      expect(drawn.length).toBeLessThanOrEqual(value.length);
      expect(p.pseudonymize('contractNumber', value)).toBe(drawn);
    }
  });

  it('postalCodeGeneralize zeroes at length — 5 AND 4 digits', () => {
    expect(pA.pseudonymize('postalCodeGeneralize', '75012')).toBe('75000');
    expect(pA.pseudonymize('postalCodeGeneralize', '8011')).toBe('8000');
    expect(pA.pseudonymize('postalCodeGeneralize', '69003')).toBe('69000');
  });

  it('postalCodeGeneralize masks any other code by its shape, in every script', () => {
    expect(pA.pseudonymize('postalCodeGeneralize', 'SW1A 1AA')).toBe('SW0X 0XX');
    expect(pA.pseudonymize('postalCodeGeneralize', '94043-1351')).toBe('94000-0000');
    // Full-width digits, as a Japanese form keeps them, went out whole.
    expect(
      pA.pseudonymize('postalCodeGeneralize', '\uff11\uff10\uff12\u2212\uff10\uff10\uff17\uff12'),
    ).toBe('\uff11\uff100\u22120000');
  });

  it('dateMonthStart snaps to the first of the month', () => {
    expect(pA.pseudonymize('dateMonthStart', '1985-06-23')).toBe('1985-06-01');
    expect(pA.pseudonymize('dateMonthStart', 'June 1985')).toBe('');
  });

  it('dateShift offset is uniform, derived from the salt, within 200–400 days', () => {
    expect(pA.dateShiftDays).toBeGreaterThanOrEqual(200);
    expect(pA.dateShiftDays).toBeLessThanOrEqual(400);
    // Uniform: the same offset object-wide, dataset-wide.
    expect(new DeterministicPseudonymizer(SALT_A).dateShiftDays).toBe(pA.dateShiftDays);
  });

  it('dateShift preserves durations exactly', () => {
    const d1 = '2024-01-10';
    const d2 = '2024-03-15';
    const s1 = Date.parse(String(pA.pseudonymize('dateShift', d1)));
    const s2 = Date.parse(String(pA.pseudonymize('dateShift', d2)));
    expect(s2 - s1).toBe(Date.parse(d2) - Date.parse(d1));
    // And the applied shift matches the advertised offset.
    expect(Date.parse(d1) - s1).toBe(pA.dateShiftDays * 86_400_000);
  });

  it('dateShift keeps date-only shape and shifts datetimes as instants', () => {
    expect(String(pA.pseudonymize('dateShift', '2024-01-10'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const shifted = String(pA.pseudonymize('dateShift', '2024-01-10T08:30:00.000Z'));
    expect(shifted).toMatch(/^\d{4}-\d{2}-\d{2}T08:30:00\.000Z$/);
  });

  it('dateShift shifts a datetime as the REST API writes it, with its +0000 offset', () => {
    // The org's own form: a Z-only pattern cleared every one of them.
    const written = '2026-10-01T08:00:00.000+0000';
    const shifted = String(pA.pseudonymize('dateShift', written));

    expect(shifted).toMatch(/^\d{4}-\d{2}-\d{2}T08:00:00\.000Z$/);
    expect(Date.parse('2026-10-01T08:00:00.000Z') - Date.parse(shifted)).toBe(
      pA.dateShiftDays * 86_400_000,
    );
  });

  it('dateShift takes every offset the platform writes or accepts, as the same instant', () => {
    const utc = String(pA.pseudonymize('dateShift', '2026-10-01T13:00:00.000Z'));
    for (const written of [
      '2026-10-01T13:00:00.000+0000',
      '2026-10-01T13:00:00+00:00',
      '2026-10-01T08:00:00.000-0500',
      '2026-10-01T08:00:00-05:00',
      '2026-10-01T15:00:00.000+0200',
    ]) {
      expect(pA.pseudonymize('dateShift', written)).toBe(utc);
    }
  });

  it('dateShift still clears what is no datetime', () => {
    expect(pA.pseudonymize('dateShift', '01/10/2026 08:00')).toBe('');
    expect(pA.pseudonymize('dateShift', '2026-10-01T08:00:00.000+00')).toBe('');
  });

  it.each(['1985-06-23T10:30:00Z', '1985-06-23T10:30:00.000+0000', '1985-06-01T00:00:00.000Z'])(
    'dateMonthStart keeps the datetime %s one, as a datetime field takes no date alone',
    (value) => {
      expect(pA.pseudonymize('dateMonthStart', value)).toBe('1985-06-01T00:00:00.000Z');
    },
  );

  it('geoRound1 rounds to ~11 km (1 decimal), preserving type', () => {
    const num = pA.pseudonymize('geoRound1', 48.8566);
    expect(num).toBe(48.9);
    expect(Math.abs((num as number) - 48.8566)).toBeLessThanOrEqual(0.05);
    expect(pA.pseudonymize('geoRound1', '2.3522')).toBe('2.4');
  });

  it('kmRound10 rounds to the nearest 10, preserving type', () => {
    expect(pA.pseudonymize('kmRound10', 12344)).toBe(12340);
    expect(pA.pseudonymize('kmRound10', 12345)).toBe(12350);
    expect(pA.pseudonymize('kmRound10', '12346')).toBe('12350');
  });

  it('clear empties, keep preserves', () => {
    expect(pA.pseudonymize('clear', 'secret')).toBe('');
    expect(pA.pseudonymize('keep', 'public')).toBe('public');
  });
});

describe('DeterministicPseudonymizer — a value is never its own pseudonym', () => {
  // The control refuses an original left in its field, and a draw depends on
  // the salt and the value alone: once drawn for itself, always so.
  const salts = Array.from({ length: 400 }, (_, i) => new DeterministicPseudonymizer(`salt-${i}`));

  it.each<[PseudonymGenerator, string[]]>([
    ['firstName', ['Camille', 'Léa', ' victor ', 'HELOISE']],
    ['lastName', ['Fontaine', 'FONTAINE', 'Marchand']],
    ['companyName', ['Aster Conseil', 'GRANIT SAS']],
  ])('%s draws no name for itself, however it is spelled', (generator, names) => {
    const plain = (name: string): string =>
      name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
    for (const p of salts) {
      for (const name of names) {
        const drawn = String(p.pseudonymize(generator, name));
        expect(plain(drawn)).not.toBe(plain(name));
        expect(p.pseudonymize(generator, name)).toBe(drawn);
      }
    }
  });

  it('contractNumber redraws a short code drawn for itself, its shape kept', () => {
    for (const p of salts) {
      for (const code of ['7', '42', 'A']) {
        const drawn = String(p.pseudonymize('contractNumber', code));
        expect(drawn).not.toBe(code);
        expect(drawn).toMatch(code === 'A' ? /^[A-Z]$/ : /^\d+$/);
        expect(drawn).toHaveLength(code.length);
      }
    }
    expect(pA.pseudonymize('contractNumber', '—')).toBe('—');
  });

  it('phoneE164 gives a number made up before another one', () => {
    // A source whose numbers were masked before: two people of it stay two.
    const [p] = salts;
    const drawn = p.pseudonymize('phoneE164', '+33639989876');
    expect(drawn).toMatch(/^\+343\d{11}$/);
    const again = p.pseudonymize('phoneE164', drawn);
    expect(again).toMatch(/^\+343\d{11}$/);
    expect(again).not.toBe(drawn);
  });
});

describe('DeterministicPseudonymizer — redact', () => {
  const text =
    'Customer called from +33 6 12 34 56 78, wrote to jean.dupont@example.com, IBAN FR76 3000 6000 0112 3456 7890 189.';

  it('replaces the contact points and identifiers a text holds, and keeps the rest of it', () => {
    const redacted = pA.pseudonymize('redact', text) as string;

    expect(redacted).not.toContain('jean.dupont@example.com');
    expect(redacted).not.toContain('12 34 56 78');
    expect(redacted).not.toContain('FR76');
    expect(redacted).toMatch(
      /^Customer called from \+34 3\d\d \d{3} \d{3} \d{3}, wrote to user-[0-9a-f]{8}@example\.invalid, IBAN \[IBAN\]\.$/,
    );
  });

  it('writes the same replacement for the same address wherever it stands, and another with another salt', () => {
    const one = pA.pseudonymize('redact', 'from jean.dupont@example.com') as string;
    const two = pA.pseudonymize('redact', 'cc: jean.dupont@example.com') as string;

    expect(one.slice('from '.length)).toBe(two.slice('cc: '.length));
    expect(pB.pseudonymize('redact', 'from jean.dupont@example.com')).not.toBe(one);
  });

  it("writes another machine's address over that of a machine, never a phone number", () => {
    const redacted = pA.pseudonymize('redact', 'from mail.example ([203.0.113.7])');

    expect(redacted).not.toContain('203.0.113.7]');
    expect(redacted).toMatch(
      /^from mail\.example \(\[(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\]\)$/,
    );
  });

  it('leaves a text with nothing personal in it as it is, and clears a value that is no text', () => {
    expect(pA.pseudonymize('redact', 'Renewal quoted for 2027, 12 seats')).toBe(
      'Renewal quoted for 2027, 12 seats',
    );
    expect(pA.pseudonymize('redact', 1234567890)).toBe('');
    expect(pA.pseudonymize('redact', true)).toBe('');
  });

  it("takes out of a text the record's own values, as what the record's own fields became", () => {
    const redacted = pA.redact('Jeanne Dupontel asked to be called back', [
      { original: 'Jeanne', masked: 'Camille' },
      { original: 'Dupontel', masked: 'Fontaine' },
    ]);

    expect(redacted).toBe('Camille Fontaine asked to be called back');
  });

  it('takes out its own name however it is typed, a first name that is a verb as well', () => {
    const redacted = (first: string, last: string, text: string): unknown =>
      pA.redact(text, [
        { field: 'FirstName', original: first, masked: 'Camille' },
        { field: 'LastName', original: last, masked: 'Fontaine' },
      ]);

    expect(redacted('Will', 'Müller', 'will muller called')).toBe('Camille Fontaine called');
    expect(redacted('Hope', 'de la Tour', 'DE LA TOUR, hope: refund')).toBe(
      'Fontaine, Camille: refund',
    );
    expect(redacted('Rémi', 'Lefèvre', 'vu remi lefevre')).toBe('vu Camille Fontaine');
    expect(redacted('Will', 'Müller', 'she will call back')).toBe('she will call back');
  });
});
