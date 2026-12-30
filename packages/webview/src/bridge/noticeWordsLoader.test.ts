import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { whenNoticeText } from './noticeWordsLoader';

describe('whenNoticeText', () => {
  it('says what a run said in the language of the interface', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    const said = await new Promise<string>((resolve) => {
      whenNoticeText(i18n.getFixedT('fr'), (say) =>
        resolve(say('Scheduled sync cancelled (confirmation declined).')),
      );
    });
    expect(said).toBe(fr.refusals.syncDeclined);
  });

  it('leaves what no wording knows as it came', async () => {
    const said = await new Promise<string>((resolve) => {
      whenNoticeText(i18n.getFixedT('fr'), (say) => resolve(say('INVALID_SESSION_ID: expired')));
    });
    expect(said).toBe('INVALID_SESSION_ID: expired');
  });
});
