import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ForgeRunWriting } from '@sandforge/shared';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { formatStoredDate } from '../../utils/formatters';
import { sweepListErrorWords } from './sweepListErrorWords';

const ENGLISH = 'said in English';

/** Why the list was refused under `code`, as the page says it. */
const words = (code: string | null, payload: Record<string, unknown> | null = null): string =>
  sweepListErrorWords(i18n.t, { error: ENGLISH, errorCode: code, errorPayload: payload });

const writing = (run: ForgeRunWriting): string => words('RUN_WRITING', { writing: run });

describe('sweepListErrorWords, on a page in French', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['NOT_KEPT', "Ce que cette exécution a créé n'est plus conservé"],
    ['ORG_GONE', "n'est plus connectée : reconnectez-la"],
    ['RUN_NOT_IN_HISTORY', 'Retirez ses enregistrements sans le balayage.'],
    ['NOT_RECORDED', 'avant que Forge garde'],
    ['JOURNAL_GONE', 'étaient gardés dans son journal'],
    ['TIMEOUT', "l'org a mis trop de temps à répondre"],
  ])('says %s', (code, said) => {
    expect(words(code)).toContain(said);
    expect(words(code)).not.toContain(ENGLISH);
    expect(words(code)).not.toMatch(/\{\{|runRemoval|errors\./);
  });

  it('names the run at work, how to stop it, and the lock one that is gone left', () => {
    const since = '2026-11-14T14:02:00.000Z';
    const run = { since, pid: 12345, host: 'portable' };
    const at = formatStoredDate(since, 'yyyy-MM-dd HH:mm')!;

    const terminal = writing({ by: 'commandLine', ...run, lockFile: '/runs/run-1.lock' });
    expect(terminal).toContain(`d'une ligne de commande le ${at} (processus 12345 sur portable)`);
    expect(terminal).toContain('Ctrl-C');
    expect(terminal).toContain('supprimez /runs/run-1.lock');

    const editor = writing({ by: 'editor', ...run });
    expect(editor).toContain(`lancée dans VS Code le ${at}`);
    expect(editor).not.toContain('supprimez');

    expect(writing({ by: 'thisWindow' })).toContain('une exécution de cette fenêtre écrit encore');
    expect(writing({ by: 'unread', folder: '/runs', said: 'EACCES' })).toContain(
      "dans /runs, n'a pas pu être lu (EACCES)",
    );
  });

  it('tells a removal under way from a run', () => {
    const run = { removes: true, since: '2026-11-14T14:02:00.000Z', pid: 7, host: 'pc' } as const;

    expect(writing({ by: 'commandLine', ...run })).toMatch(/^un retrait de cette exécution/);
    expect(writing({ by: 'editor', ...run })).toMatch(/^un retrait de cette exécution/);
  });

  it('shows what the org answered as it came, and a run at work the host did not name', () => {
    expect(words('SWEEP_ERROR')).toBe(ENGLISH);
    expect(words(null)).toBe(ENGLISH);
    expect(words('RUN_WRITING', {})).toBe(ENGLISH);
  });
});
