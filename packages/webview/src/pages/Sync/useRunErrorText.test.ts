import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { loadRunErrorWords, useRunErrorText } from './useRunErrorText';

beforeAll(async () => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await loadRunErrorWords();
});

afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
});

const said = (error: string | undefined): string | undefined =>
  renderHook(() => useRunErrorText(error)).result.current;

const NOT_TAKEN =
  'The checkpoint before the run could not be taken: no space left on device. Nothing was written.';

describe('useRunErrorText', () => {
  it('says in the language of the page what each gate of the run stopped it for', async () => {
    await i18n.changeLanguage('fr');
    expect(said('Cancelled before Contact, Case were synced.')).toBe(
      'Annulée avant la synchronisation de Contact, Case.',
    );
    await waitFor(() => {
      expect(said(NOT_TAKEN)).toBe(
        "Le point de contrôle avant l'exécution n'a pas pu être créé : no space left on device. Rien n'a été écrit.",
      );
    });
    const emails = said(
      'UAT delivers every email its automation sends (Setup > Deliverability: All email), and what still runs as this sync writes its records sends some: flow "Welcome" on Contact. They go to the addresses the records and the alerts name: those this sync writes are under .invalid, but not the records\' owners, the records already in UAT, nor an address an alert names. Nothing was written. Approve an Approval step put before this Sync step to sync all the same, set the org\'s deliverability to System email only, or turn off what sends them.',
    );
    expect(emails).toContain('Flow « Welcome » sur Contact');
    expect(emails).toContain("Placez une étape d'approbation avant cette étape Sync");
    expect(emails).toContain('quand même. Ou réglez la délivrabilité');
    expect(emails).not.toMatch(/\b(the|sends|records)\b/);
  });

  it('says a run its own file stopped, whatever the language', async () => {
    const stopped =
      "The run's file could not take the line of a call of Contact (ENOSPC: no space left on device, open '/runs/a.ndjson'): the call was not sent, nor any after it, and the run stopped there.";
    await i18n.changeLanguage('fr');
    expect(said(stopped)).toContain('Contact');
    expect(said(stopped)).not.toContain('could not take');
  });

  it('leaves the English as the run wrote it, and what an org answered in every language', async () => {
    expect(said(NOT_TAKEN)).toBe(NOT_TAKEN);
    expect(said(undefined)).toBeUndefined();
    await i18n.changeLanguage('fr');
    expect(said('INVALID_FIELD: No such column')).toBe('INVALID_FIELD: No such column');
  });
});
