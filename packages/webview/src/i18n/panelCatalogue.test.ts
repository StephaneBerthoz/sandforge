import { describe, expect, it } from 'vitest';

import en from './locales/en.json';
import panelCatalogue from './panelCatalogue';
import { ENGLISH_PIECES, namespaceOf, sectionsApart } from './englishPieces';

describe('the English a panel starts with', () => {
  it('carries each namespace it names whole, as the catalogue has it', () => {
    for (const [namespace, strings] of Object.entries(panelCatalogue)) {
      expect(strings).toEqual(en[namespace as keyof typeof en]);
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
    // A panel would parse it from the start, and a loader would fetch it again.
    const apart = Object.keys(ENGLISH_PIECES).map(namespaceOf);
    expect(apart).not.toEqual([]);
    expect(Object.keys(panelCatalogue).filter((namespace) => apart.includes(namespace))).toEqual(
      [],
    );
    expect(Object.keys(panelCatalogue).flatMap(sectionsApart)).toEqual([]);
  });
});
