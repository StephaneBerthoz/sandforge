import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sweepListErrorWords } from './sweepListErrorWords';

const ENGLISH = 'said in English';

/** Why the list was refused under `code`, as the page says it. */
const words = (code: string | null, payload: Record<string, unknown> | null = null): string =>
  sweepListErrorWords(i18n.t, { error: ENGLISH, errorCode: code, errorPayload: payload });

describe('sweepListErrorWords, on a page in French', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['NOT_KEPT', 'SandForge ne garde plus la liste de ce que cette exécution a créé'],
    ['ORG_GONE', "n'est plus connectée : reconnectez-la"],
    ['RUN_NOT_IN_HISTORY', 'Supprimez ses enregistrements sans le balayage.'],
    ['NOT_RECORDED', 'avant que Forge garde'],
    ['JOURNAL_GONE', 'étaient gardés dans son journal'],
    ['TIMEOUT', "l'org a mis trop de temps à répondre"],
  ])('says %s', (code, said) => {
    expect(words(code)).toContain(said);
    expect(words(code)).not.toContain(ENGLISH);
    expect(words(code)).not.toMatch(/\{\{|runRemoval|errors\./);
  });

  it('names the run at work, to go on from the sentence begun before it', () => {
    expect(words('RUN_WRITING', { writing: { by: 'thisWindow' } })).toMatch(
      /^une exécution de cette fenêtre écrit encore/,
    );
  });

  it('shows what the org answered as it came, and a run at work the host did not name', () => {
    expect(words('SWEEP_ERROR')).toBe(ENGLISH);
    expect(words(null)).toBe(ENGLISH);
    expect(words('RUN_WRITING', {})).toBe(ENGLISH);
  });
});
