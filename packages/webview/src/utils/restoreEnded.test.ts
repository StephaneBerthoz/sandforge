import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { restoreEndedWords } from './restoreEnded';

const ENDED = {
  org: 'uat',
  written: 1200,
  broughtBack: 0,
  unchanged: 0,
  failed: 0,
  rest: [] as string[],
};
const words = (ended: Parameters<typeof restoreEndedWords>[0]) =>
  restoreEndedWords(ended, i18n.t.bind(i18n));

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('restoreEndedWords', () => {
  it('says each count it has, the org’s refusal, and what only the extension says', () => {
    expect(
      words({
        ...ENDED,
        broughtBack: 2,
        unchanged: 1,
        failed: 3,
        refusal: { objectApiName: 'Contact', said: 'Name is required.' },
        maskingCounts: true,
        rest: ['The duplicate rules of uat wrote nothing.'],
      }),
    ).toBe(
      'The restore of uat ended. 1,200 records written back. 2 brought back from the recycle ' +
        "bin. 1 already held the backup's values. The org refused 3, which stay as they are. " +
        'The org said, of Contact: Name is required. The masking its backup was taken for still ' +
        'counts: a rewind, an undo and a replay still ask about it. The Backups tab of DataOps ' +
        'says what is left as it was, and why. The duplicate rules of uat wrote nothing.',
    );
  });

  it('says that you stopped it, in the interface language', async () => {
    await i18n.changeLanguage('fr');
    const said = words({ ...ENDED, written: 1, cancelled: true });
    expect(said).toContain(
      'Vous avez arrêté la restauration de uat avant la fin : la même restauration remet le reste.',
    );
    expect(said).toContain('1 enregistrement réécrit.');
    expect(said).not.toContain('corbeille');
  });
});
