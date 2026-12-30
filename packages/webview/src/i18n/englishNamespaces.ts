import { englishNamespaceLoaders } from 'virtual:english-catalogue';
import i18n from './index';
import { namespaceOf, sectionsApart, sectionsOfPiece, type EnglishName } from './englishPieces';

/** Whether i18next holds `name`, a namespace of the English catalogue or a piece of one, yet. */
function holdsEnglish(name: string): boolean {
  const english = i18n.getResourceBundle('en', 'translation') as
    | Record<string, Record<string, unknown> | undefined>
    | undefined;
  const held = english?.[namespaceOf(name)];
  if (held === undefined) return false;
  const piece = sectionsOfPiece(name);
  if (piece) return piece.every((section) => section in held);
  // A piece loaded before its namespace put that one there, with its own sections alone.
  const apart = sectionsApart(name);
  return Object.keys(held).some((key) => !apart.includes(key));
}

/** The loads whose chunk has not come yet, by what they load. */
const onTheirWay = new Map<string, Promise<void>>();

/** Fetch the chunk of `name` and add what it holds under its namespace; one fetch for those who ask meanwhile. */
function fetchEnglish(name: string): Promise<void> {
  const underWay = onTheirWay.get(name);
  if (underWay) return underWay;
  const loaders = englishNamespaceLoaders as Readonly<
    Record<string, (() => Promise<{ default: Record<string, unknown> }>) | undefined>
  >;
  const load = loaders[name];
  if (!load) {
    return Promise.reject(new Error(`The English catalogue has no namespace "${name}"`));
  }
  const started = load()
    .then(({ default: strings }) => {
      i18n.addResourceBundle('en', 'translation', { [namespaceOf(name)]: strings }, true, false);
    })
    .finally(() => onTheirWay.delete(name));
  onTheirWay.set(name, started);
  return started;
}

/**
 * Load the English of `names` that i18next does not hold yet, each from its
 * own chunk, and add it to the catalogue: namespaces, and the pieces of one
 * that load apart from it (englishPieces.ts), in whichever order they come.
 *
 * A panel starts with the namespaces its shell renders (panelCatalogue.ts):
 * a page brings its own when it loads (PanelRouter), and an overlay its own
 * when it opens. Another language comes whole over the bridge; English is the
 * fallback under it, so a page's English is loaded whatever the language.
 * Loaded once: what is held is never asked again, and in the tests, which
 * start with the whole catalogue, nothing is.
 */
export async function loadEnglishNamespaces(names: readonly EnglishName[]): Promise<void> {
  await Promise.all(names.filter((name) => !holdsEnglish(name)).map(fetchEnglish));
}

/**
 * `load`, which loads a part of the panel, with the English that part
 * renders: what it resolves to is ready to render once both are in.
 *
 * src/PanelRouter.english.test.ts reads what each loader names against the
 * keys the part it loads spells.
 */
export function withEnglish<T>(
  load: () => Promise<T>,
  names: readonly EnglishName[],
): () => Promise<T> {
  return () => Promise.all([load(), loadEnglishNamespaces(names)]).then(([loaded]) => loaded);
}
