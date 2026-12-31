import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { orgStatusWord } from './monitorUtils';

describe('orgStatusWord', () => {
  beforeAll(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterAll(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['a job', 'Completed', 'Terminé'],
    ['a job', 'Holding', 'En attente'],
    ['a deployment', 'InProgress', 'En cours'],
    ['a deployment', 'Succeeded', 'Réussi'],
    ['a deployment', 'Canceling', 'Annulation en cours'],
    ['a deployment', 'FinalizingDeploy', 'Finalisation en cours'],
    ['a sandbox copy', 'Pending Activation', "En attente d'activation"],
    ['a copy SandForge noticed', 'Unknown', 'Inconnu'],
  ])('says the status of %s, %s, in the language of the page', (_of, status, word) => {
    expect(orgStatusWord(i18n.t, status)).toBe(word);
  });

  it('shows a status it does not know as the org writes it', () => {
    expect(orgStatusWord(i18n.t, 'Quarantined')).toBe('Quarantined');
  });
});
