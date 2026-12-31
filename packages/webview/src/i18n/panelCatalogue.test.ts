import { describe, expect, it } from 'vitest';

import en from './locales/en.json';
import panelCatalogue from './panelCatalogue';
import sidepanelCatalogue from './sidepanelCatalogue';
import { ENGLISH_PIECES, englishOf, namespaceOf, sectionsApart } from './englishPieces';

describe('the English a panel starts with', () => {
  it('carries each namespace it names as the catalogue has it, less what loads apart from it', () => {
    for (const [namespace, strings] of Object.entries(panelCatalogue)) {
      expect(strings).toEqual(englishOf(namespace, en));
    }
  });

  it('leaves out what only pages render, the big namespaces among them', () => {
    // Which namespaces the shell renders is read from its source by
    // src/PanelRouter.english.test.ts; these four are 150 kB of the catalogue.
    for (const namespace of ['forge', 'onboarding', 'errors', 'sync']) {
      expect(Object.keys(panelCatalogue)).not.toContain(namespace);
    }
    expect(Object.keys(panelCatalogue)).toContain('common');
  });

  it('holds no section that loads apart from its namespace', () => {
    // A panel would parse it from the start, and no loader would fetch it: 10 kB
    // of lines a run's results say were in every panel, and in the sidebar.
    const apart = Object.keys(ENGLISH_PIECES).map(namespaceOf);
    expect(apart).toContain('common');
    for (const catalogue of [panelCatalogue, sidepanelCatalogue]) {
      for (const [namespace, strings] of Object.entries(catalogue)) {
        const held = sectionsApart(namespace).filter((section) => section in strings);
        expect(held, namespace).toEqual([]);
      }
    }
    expect(panelCatalogue.common).not.toHaveProperty('rowNote');
    expect(en.common).toHaveProperty('rowNote');
  });
});
