import { describe, it, expect } from 'vitest';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import { runAct } from './runActs';

describe('runAct', () => {
  it('says what a run of a module that does several things did', () => {
    expect(runAct(i18n.t, 'anonymize_execute')).toBe('Masking');
    expect(runAct(i18n.t, 'backup_restore')).toBe('Restore');
    expect(runAct(i18n.t, 'cleanup_delete')).toBe('Deletion');
  });

  it('says nothing of a run its module names, of an act it does not know, and of none', () => {
    expect(runAct(i18n.t, 'forge_execute')).toBeUndefined();
    expect(runAct(i18n.t, 'something_else')).toBeUndefined();
    expect(runAct(i18n.t, undefined)).toBeUndefined();
  });

  it('has the words of every act it names', () => {
    for (const [action, words] of Object.entries(en.home.acts)) {
      expect(runAct(i18n.t, action), action).toBe(words);
    }
  });
});
