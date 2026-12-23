import { describe, expect, it } from 'vitest';
import { packCatalogue, unpackCatalogue } from './packedCatalogue';

const english = {
  nav: { seed: 'Seed', compare: 'Compare' },
  runs: { count_one: '{{count}} run', count_other: '{{count}} runs' },
  stops: { left_one: '{{count}} stop left' },
  soon: {},
};

const french = {
  nav: { compare: 'Comparaison', seed: 'Seed' },
  runs: { count_one: '{{count}} exécution', count_other: '{{count}} exécutions' },
  stops: { left_one: '{{count}} arrêt restant' },
  soon: {},
};

/** English but its first group. */
function rest({ nav: _, ...others }: typeof english): Omit<typeof english, 'nav'> {
  return others;
}

describe('packCatalogue', () => {
  it('writes the values in the order of the English keys, and none of the keys', () => {
    expect(packCatalogue(english, french)).toEqual({
      keys: expect.stringMatching(/^[0-9a-f]{16}$/),
      values: [
        'Seed',
        'Comparaison',
        '{{count}} exécution',
        '{{count}} exécutions',
        '{{count}} arrêt restant',
        {},
      ],
    });
  });

  it('refuses a key English does not have, which no value could stand for', () => {
    const extra = { ...french, nav: { ...french.nav, forge: 'Forge' } };

    expect(() => packCatalogue(english, extra)).toThrow(
      /a key English does not have.*: nav\.forge$/,
    );
  });

  it('names an empty group English does not have, which the parity check says nothing of', () => {
    const withoutSoon: Record<string, unknown> = { ...english };
    delete withoutSoon.soon;

    expect(() => packCatalogue(withoutSoon, french)).toThrow(/: soon$/);
  });

  it('refuses a null in place of an empty group', () => {
    expect(() => packCatalogue(english, { ...french, nav: { seed: 'Seed' }, soon: null })).toThrow(
      /in place of its texts: soon$/,
    );
  });
});

describe('unpackCatalogue', () => {
  const unpack = (englishCatalogue: unknown, packed: unknown) =>
    unpackCatalogue(JSON.stringify(englishCatalogue), JSON.stringify(packed));

  it('gives back the catalogue that was packed', () => {
    expect(unpack(english, packCatalogue(english, french))).toStrictEqual(french);
  });

  it('leaves out a key the language does not have, and a group it has nothing in', () => {
    const japanese = { nav: { seed: 'Seed' }, runs: { count_other: '{{count}} 件' }, soon: {} };

    const unpacked = unpack(english, packCatalogue(english, japanese));

    expect(unpacked).toStrictEqual(japanese);
    expect(unpacked).not.toHaveProperty('stops');
  });

  it.each([
    ['in another order', { ...english, nav: { compare: 'Compare', seed: 'Seed' } }],
    ['with one more', { ...english, nav: { ...english.nav, forge: 'Forge' } }],
    ['with one renamed', { ...english, nav: { seed: 'Seed', diff: 'Compare' } }],
    ['grouped another way', { nav: { seed: 'Seed' }, compare: 'Compare', ...rest(english) }],
  ])('refuses values that follow the English keys %s', (_, other) => {
    const packed = packCatalogue(other, other);

    expect(() => unpack(english, packed)).toThrow(/does not follow the keys/);
  });

  it('refuses a list with a value too many or too few', () => {
    const packed = packCatalogue(english, french);

    for (const values of [packed.values.slice(1), [...packed.values, 'x']]) {
      expect(() => unpack(english, { ...packed, values })).toThrow(/does not follow the keys/);
    }
  });

  it.each([null, {}, { nav: { seed: 'Seed' } }, 'text'])(
    'refuses %j, which packs nothing',
    (file) => {
      expect(() => unpack(english, file)).toThrow(/does not follow the keys/);
    },
  );
});
