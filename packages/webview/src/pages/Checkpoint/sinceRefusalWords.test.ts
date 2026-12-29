import { afterEach, describe, expect, it } from 'vitest';
import type { CheckpointRefusalReason } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sinceRefusalWords } from './sinceRefusalWords';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const AT = '2026-12-29T12:55:00.000Z';

/** The refusal of a rewind or its undo, as the extension answers it. */
function refusal(...reasons: CheckpointRefusalReason[]): Record<string, unknown> {
  return { code: 'REWIND_PREDATES_ERASURE', message: 'host words, --accept-unmask', reasons };
}

describe('a rewind or its undo refused for what DataOps did since, in the interface language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says of a rewind what was masked, that it came after the list accepted, and where the new list is', async () => {
    const masked = refusal({
      code: 'maskedSince',
      names: ['Account.Description', 'Account.Fax'],
      at: AT,
      afterList: true,
    });
    expect(sinceRefusalWords('rewind', masked, t)).toMatch(
      /^DataOps on this machine masked Account\.Description and Account\.Fax after this checkpoint was taken \(last on Dec 29, 2026, .*\)\. The rewind would give back the values from before the masking\. That came after the list you accepted, which says nothing of it\. Nothing was written\. Choose “Rewind again”/,
    );

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    const said = sinceRefusalWords('rewind', masked, t);
    expect(said).toContain('Account.Description et Account.Fax');
    expect(said).toContain("C'est arrivé après la liste que vous avez acceptée");
    // The button is named as the page draws it.
    expect(said).toContain(`« ${t('checkpoint.result.rewindAgain')} »`);
  });

  it('says of a rewind that a masking ended once its preview was read, which does not say it', () => {
    const said = sinceRefusalWords(
      'rewind',
      refusal({ code: 'maskedAfterPreview', names: ['Account.Name'], at: AT }),
      t,
    );
    expect(said).toMatch(
      /^DataOps on this machine masked Account\.Name after the preview was read \(last on Dec 29, 2026, .*\): .* Nothing was written\. Choose “Rewind again”/,
    );
    expect(said).not.toContain('host words');
  });

  it('says of an undo each thing that refuses it, what the list accepted did not say last', () => {
    const said = sinceRefusalWords(
      'undo',
      refusal(
        { code: 'maskedSince', names: ['Contact.Email'], at: AT, afterList: true },
        { code: 'maskedOutside', names: ['Task.Description'], at: AT, afterList: true },
        { code: 'erasedSince', names: ['Lead'], at: AT },
      ),
      t,
    );
    expect(said).toMatch(
      /^DataOps on this machine erased a person's records from Lead .* masked Contact\.Email .* masked Task\.Description .* That came after the list you accepted, .* Choose “Undo this rewind”/,
    );
    expect(said?.match(/after the list you accepted/g)).toHaveLength(1);
    expect(said).not.toContain('--accept');
  });

  it('says nothing of a list when none was accepted, and keeps what else refused the act', () => {
    const said = sinceRefusalWords(
      'rewind',
      {
        ...refusal({ code: 'erasedSince', names: ['Contact'], at: AT }),
        alsoRefused: [{ code: 'AUTOMATION', message: 'A flow runs on update.' }],
      },
      t,
    );
    expect(said).toContain('the rewind would bring them back from the recycle bin');
    expect(said).not.toContain('the list you accepted');
    expect(said).toMatch(/A flow runs on update\.$/);
  });

  it('leaves any other refusal, or one of a reason it does not know, as the extension said it', () => {
    expect(sinceRefusalWords('undo', null, t)).toBeUndefined();
    expect(sinceRefusalWords('undo', { code: 'AUTOMATION', message: 'x' }, t)).toBeUndefined();
    expect(sinceRefusalWords('undo', refusal(), t)).toBeUndefined();
    expect(
      sinceRefusalWords(
        'rewind',
        refusal({ code: 'somethingLater' as 'maskedSince', names: [], at: AT }),
        t,
      ),
    ).toBeUndefined();
  });
});
