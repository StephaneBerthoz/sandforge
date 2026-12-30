import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { whenStepText } from './stepWordsLoader';

describe('whenStepText', () => {
  it('says a text outside a render, once its words are in', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    const said = await new Promise<string>((resolve) => {
      whenStepText(i18n.getFixedT('fr'), (say) =>
        resolve(say('Step "Load" was stopped before it started.')),
      );
    });
    expect(said).toBe("L'étape « Load » a été arrêtée avant de démarrer.");
  });
});
