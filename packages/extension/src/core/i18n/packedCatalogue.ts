import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

/**
 * A catalogue as the package carries it: its values alone, in the order of the
 * English keys.
 *
 * The six catalogues share the same 8,700 keys, and each file repeated them:
 * a fifth of its size once compressed, 240 kB of the package in all. The
 * English file keeps its keys, and gives them back to the five others.
 *
 * The webview's build packs (`scripts/copy-locales.mjs`) and the extension
 * unpacks (`localeBundles.ts`). Node runs this very file for the build, with
 * its types stripped: it can import Node's own modules and nothing else.
 */
export interface PackedCatalogue {
  /** The hash of the list of English keys the values follow. */
  keys: string;
  /** One value for each English key, null for a key the language does not have. */
  values: unknown[];
}

type Catalogue = Record<string, unknown>;

/** Whether a value holds keys of its own. An empty group has none, and is a value. */
function isGroup(value: unknown): value is Catalogue {
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

function valuesOf(english: Catalogue, catalogue: Catalogue): unknown[] {
  return Object.entries(english).flatMap(([key, reference]) => {
    const value = catalogue[key];
    if (isGroup(reference)) return valuesOf(reference, isGroup(value) ? value : {});
    return [value ?? null];
  });
}

/**
 * Puts the values, one after the other, in the place of the texts `catalogue`
 * holds, and takes out a key whose value is null and a group left with none.
 *
 * Written over the English texts rather than into a new object, which takes
 * longer: a panel waits for this before it shows its language.
 *
 * @returns The hash of the keys met, each group's between braces.
 */
function putValues(catalogue: Catalogue, values: unknown[]): string {
  let next = 0;
  const visit = (group: Catalogue): string => {
    let keys = '';
    for (const key of Object.keys(group)) {
      const held = group[key];
      if (isGroup(held)) {
        keys += `${key}{\n${visit(held)}}\n`;
        if (!isGroup(held)) delete group[key];
      } else {
        keys += `${key}\n`;
        const value = values[next++];
        if (value === null) delete group[key];
        else group[key] = value;
      }
    }
    return keys;
  };
  const keys = createHash('sha256').update(visit(catalogue)).digest('hex').slice(0, 16);
  if (next !== values.length) throw new Error(MISMATCH);
  return keys;
}

const MISMATCH = 'The translation does not follow the keys of the English texts beside it.';

/**
 * The catalogue a packed file stands for, key by key. A key the language does
 * not have is absent from it.
 *
 * Throws when the values follow another list of keys than this English
 * catalogue's: a text would be shown in place of another.
 *
 * @param englishJson - The text of the packaged `en.json`.
 * @param packedJson - The text of the language's file beside it.
 */
export function unpackCatalogue(englishJson: string, packedJson: string): Catalogue {
  const catalogue = JSON.parse(englishJson) as Catalogue;
  const { keys, values } = (JSON.parse(packedJson) ?? {}) as Partial<PackedCatalogue>;
  if (!Array.isArray(values) || putValues(catalogue, values) !== keys) throw new Error(MISMATCH);
  return catalogue;
}

/** The first key, by its path, that two catalogues do not hold alike. */
function firstDifference(one: Catalogue, other: Catalogue): string {
  const key = Object.keys({ ...one, ...other }).find(
    (name) => !(name in one && name in other && isDeepStrictEqual(one[name], other[name])),
  );
  if (key === undefined) return '';
  const [mine, theirs] = [one[key], other[key]];
  return isGroup(mine) && isGroup(theirs) ? `${key}.${firstDifference(mine, theirs)}` : key;
}

/**
 * The values of a catalogue, in the order of the English keys.
 *
 * Throws when they do not give the same catalogue back, as with a key English
 * does not have: the build stops there.
 */
export function packCatalogue(english: Catalogue, catalogue: Catalogue): PackedCatalogue {
  const values = valuesOf(english, catalogue);
  const unpacked = structuredClone(english);
  const keys = putValues(unpacked, values);
  if (!isDeepStrictEqual(unpacked, catalogue)) {
    throw new Error(
      'The catalogue holds a key English does not have, or a null or an empty group in place ' +
        `of its texts: ${firstDifference(unpacked, catalogue)}`,
    );
  }
  return { keys, values };
}
