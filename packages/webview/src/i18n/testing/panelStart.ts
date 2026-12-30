import { englishNamespaceLoaders } from 'virtual:english-catalogue';
import { vi } from 'vitest';

import i18n from '../index';
import en from '../locales/en.json';
import panelCatalogue from '../panelCatalogue';
import type { EnglishName } from '../englishPieces';

/** The attributes a text is read aloud or shown from, beside the text itself. */
const SPOKEN_ATTRIBUTES = ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'];

/** A key of the catalogue as it is: one of its namespaces, then a path under it. */
const RAW_KEY = new RegExp(`(?<![\\w./-])(?:${Object.keys(en).join('|')})\\.[a-z]\\w*(?:\\.\\w+)*`);

/**
 * Starts i18next as a panel does, with the English of its shell alone, where a
 * test starts with the whole catalogue; and holds what loads each of `held`
 * until `letGo` is called, as a chunk still on its way.
 *
 * Once a file, before its first page: a part loaded once is not asked for
 * again, so its English does not come twice. `putBack` gives the whole
 * catalogue back.
 */
export function startAsAPanel(held: readonly EnglishName[]): {
  letGo: () => void;
  putBack: () => void;
} {
  i18n.removeResourceBundle('en', 'translation');
  i18n.addResourceBundle('en', 'translation', panelCatalogue, true, true);
  let letGo = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const loaders = englishNamespaceLoaders as Record<
    string,
    () => Promise<{ default: Record<string, unknown> }>
  >;
  const spies = held.map((name) => {
    const load = loaders[name];
    return vi.spyOn(loaders, name).mockImplementation(() => gate.then(load));
  });
  return {
    letGo,
    putBack: () => {
      for (const spy of spies) spy.mockRestore();
      i18n.removeResourceBundle('en', 'translation');
      i18n.addResourceBundle('en', 'translation', en, true, true);
    },
  };
}

/** The texts on screen, and those read aloud or shown on hover, that show a key in place of its words. */
export function rawKeysOnScreen(): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? '');
  for (const element of document.body.querySelectorAll('*')) {
    for (const name of SPOKEN_ATTRIBUTES) texts.push(element.getAttribute(name) ?? '');
  }
  return texts.filter((text) => RAW_KEY.test(text));
}
