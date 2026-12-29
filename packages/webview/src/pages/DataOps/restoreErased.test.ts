import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { restoreErasedWords } from './restoreErased';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const CODE = 'RESTORE_PREDATES_ERASURE';
const REFUSED = {
  message: 'host words, tick “Bring back the people erased since”',
  erasedSince: { objects: ['Account', 'Contact'], at: '2026-12-03T14:42:47.871Z' },
};

describe('a restore refused for a person erased since its backup was kept', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says what was erased, that nothing was written and what to do', () => {
    const said = restoreErasedWords(CODE, REFUSED, t);
    expect(said).toMatch(
      /^DataOps on this machine erased a person's records from Account and Contact after this backup was taken \(last on Dec 3, 2026, .+\)\./,
    );
    expect(said).toContain('tick “Bring back the people erased since” in the restore');
    expect(said).not.toContain('That came after the list you accepted');
  });

  it('says in the interface language that the erasure came after the list accepted', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    const said = restoreErasedWords(CODE, { ...REFUSED, afterList: true }, t);
    expect(said).toContain(
      "C'est arrivé après la liste que vous avez acceptée, qui n'en dit rien. Rien n'a été écrit.",
    );
    // The box by the label it has in French: the host's sentence names it by its English one.
    expect(said).toContain(`cochez « ${fr.dataops.restoreConfirm.erasedSince.accept} »`);
    expect(said).not.toContain('host words');
  });

  it('leaves another refusal, or one that names nothing, as it came', () => {
    expect(restoreErasedWords('BACKUP_BUSY', REFUSED, t)).toBeUndefined();
    expect(restoreErasedWords(CODE, { message: 'host words' }, t)).toBeUndefined();
  });
});
