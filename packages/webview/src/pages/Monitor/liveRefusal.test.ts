import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { liveRefusalText } from './liveRefusal';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('liveRefusalText', () => {
  it('says what an emptying and a rewind were refused for in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');

    expect(
      liveRefusalText(i18n.t, 'A SandForge run is writing to UAT: empty it once it has ended.'),
    ).toBe(
      'Une exécution de SandForge écrit dans UAT : videz-la une fois cette exécution terminée.',
    );
    expect(
      liveRefusalText(
        i18n.t,
        'A rewind is writing to UAT (process 42 on build-01): rewind once it has ended.',
      ),
    ).toContain('Un retour arrière écrit dans UAT (processus 42 sur build-01)');
  });

  it('says why a run that wrote nothing failed in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');

    expect(liveRefusalText(i18n.t, 'No record could be synced.')).toBe(
      "Aucun enregistrement n'a pu être synchronisé.",
    );
  });

  it('knows nothing of what an org answered', () => {
    expect(liveRefusalText(i18n.t, 'INVALID_SESSION_ID: Session expired')).toBeUndefined();
  });
});
