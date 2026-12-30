import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ForgeRunWriting } from '@sandforge/shared';

import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { formatStoredDate } from './formatters';
import { runWritingSentence, runWritingWords } from './runWritingWords';

const writing = (run: ForgeRunWriting): string | undefined => runWritingWords(run, i18n.t);

describe('runWritingWords, on a page in French', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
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

    for (const said of [terminal, editor]) expect(said).toContain('réessayez');

    expect(writing({ by: 'thisWindow' })).toContain('une exécution de cette fenêtre écrit encore');
    expect(writing({ by: 'unread', folder: '/runs', said: 'EACCES' })).toContain(
      "dans /runs, n'a pas pu être lu (EACCES)",
    );
  });

  it('tells a removal under way from a run', () => {
    const run = { removes: true, since: '2026-11-14T14:02:00.000Z', pid: 7, host: 'pc' } as const;

    expect(writing({ by: 'commandLine', ...run })).toMatch(
      /^une suppression de ce que cette exécution a créé est en cours/,
    );
    expect(writing({ by: 'editor', ...run })).toMatch(
      /^une suppression de ce que cette exécution a créé est en cours/,
    );
  });

  it('says it alone as a sentence of its own', () => {
    expect(runWritingSentence({ by: 'thisWindow' }, i18n.t)).toMatch(/^Une exécution de cette/);
  });

  it('names nothing of what no run at work can be told by', () => {
    for (const value of [
      undefined,
      null,
      'a run',
      {},
      { by: 'someone' },
      { by: 'editor', pid: 7, host: 'pc' },
      { by: 'unread', folder: '/runs' },
    ]) {
      expect(runWritingWords(value, i18n.t)).toBeUndefined();
      expect(runWritingSentence(value, i18n.t)).toBeUndefined();
    }
  });
});
