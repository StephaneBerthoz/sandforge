import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { maskingUntoldText } from './maskingUntold';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

describe('maskingUntoldText', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says in French what was not put back, why, and what to do', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    expect(
      maskingUntoldText(
        'No more Contact records were put back: the masking in slices set-1 is still open, and ' +
          'those it has to mask again could not be noted — ENOSPC: no space left on device. Free ' +
          'room on the disk and restore again, or give that masking up first.',
        t,
      ),
    ).toBe(
      "Plus aucun enregistrement Contact n'a été remis : un masquage par tranches est encore " +
        "ouvert, et ceux qu'il doit masquer de nouveau n'ont pas pu être notés (ENOSPC: no space " +
        "left on device). Libérez de la place sur le disque et relancez, ou renoncez d'abord à ce " +
        "masquage (« Abandonner l'exécution », dans l'onglet Masquage de DataOps).",
    );
  });

  it('leaves any other error to the words of the page', () => {
    expect(maskingUntoldText('UNABLE_TO_LOCK_ROW: unable to obtain access', t)).toBeUndefined();
  });
});
