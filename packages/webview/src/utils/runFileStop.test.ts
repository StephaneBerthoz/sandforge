import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { runFileStopWords } from './runFileStop';

const FULL =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';
const WAY_OUT =
  "Free some disk space, or restore the right to write in SandForge's storage folder, before " +
  'you run it again.';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('runFileStopWords', () => {
  it('names the object of the call that was not sent, and why, without the disk’s sentence', () => {
    expect(runFileStopWords(i18n.t, `${FULL} ${WAY_OUT}`)).toBe(
      'The call of Contact was not sent, nor any after it: the file on this machine that keeps ' +
        'what the run writes took no more lines. The disk is full (ENOSPC). Free some disk ' +
        "space, or restore the right to write in SandForge's storage folder, before you run it " +
        'again.',
    );
  });

  it('says it in the language of the page, the file named when the disk names it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');

    const words = runFileStopWords(
      i18n.t,
      "The run's journal could not take a line (EACCES: permission denied, open '/r/j.ndjson'): " +
        'the run stopped there, and sent no call after it.',
    );

    expect(words).toBe(
      "L'appel n'est pas parti, ni aucun après lui : le fichier de cette machine qui garde ce " +
        "que l'exécution écrit n'a plus accepté de ligne. Vous n'avez pas le droit d'y écrire " +
        '(EACCES). Le fichier : /r/j.ndjson',
    );
  });

  it('gives the words of a disk whose code it does not know', () => {
    expect(
      runFileStopWords(
        i18n.t,
        "The run's file could not take the line of a call (EIO: i/o error, write): the call was " +
          'not sent.',
      ),
    ).toContain('The disk said: EIO: i/o error, write.');
  });

  it('leaves a refusal of the org as it came', () => {
    const refused = 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]';
    expect(runFileStopWords(i18n.t, refused)).toBe(refused);
  });
});
