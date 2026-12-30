import { describe, expect, it } from 'vitest';
import fr from '../i18n/locales/fr.json';
import { saveRefusedWords } from './saveRefused';

/** Reads a key of the French catalogue, its values filled in: what i18next does with it. */
function t(key: string, vars: Record<string, string>): string {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], fr);
  return Object.entries(vars).reduce(
    (text, [name, filled]) => text.replace(`{{${name}}}`, filled),
    String(value),
  );
}

const MESSAGE = "EACCES: permission denied, open '/nightly.sh'";

describe('saveRefusedWords', () => {
  it('says the refusal in the reader’s language, with what to do and none of the disk’s English', () => {
    const said = saveRefusedWords({ message: MESSAGE, why: 'denied', path: '/nightly.sh' }, t);
    expect(said).toContain("vous n'avez pas le droit d'écrire /nightly.sh");
    expect(said).toContain('votre dossier personnel');
    expect(said).not.toContain('EACCES');
  });

  it.each(['full', 'missing', 'inUse', 'notOnDisk', 'tooLong'])(
    'has words of its own for %s',
    (why) => {
      const said = saveRefusedWords({ message: MESSAGE, why, path: '/nightly.sh' }, t);
      expect(said).toContain('/nightly.sh');
      expect(said).not.toContain('EACCES');
    },
  );

  it('keeps the disk’s words for a reason it has none for, and a failure that is not the disk’s as it came', () => {
    const odd = { message: 'EIO: i/o error', why: 'later', path: '/a.csv' };
    expect(saveRefusedWords(odd, t)).toContain('EIO: i/o error');
    expect(saveRefusedWords({ message: 'The backup is damaged' }, t)).toBe('The backup is damaged');
  });
});
