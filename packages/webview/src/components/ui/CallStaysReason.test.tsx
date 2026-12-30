import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { CallStaysWhy } from '@sandforge/shared';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import { CallStaysReason } from './CallStaysReason';

const CALL = { objectApiName: 'Lead', rows: 25 };
const WINDOW = { from: '2026-10-17T07:59:59.000Z', to: '2026-10-17T08:02:00.000Z' };
/** The line of the run's log: English, whatever the page is in. */
const SAID = 'the call of 25 Lead row(s) the run stopped during stays named: …';

const said = (
  why: CallStaysWhy | undefined,
  call: React.ComponentProps<typeof CallStaysReason>['call'] = CALL,
): string => {
  cleanup();
  const { container } = render(
    <CallStaysReason why={why} said={SAID} call={call} org="DEV-SANDBOX" />,
  );
  return container.textContent ?? '';
};

const left = (counts: Partial<Extract<CallStaysWhy, { code: 'left' }>['left']>): CallStaysWhy => ({
  code: 'left',
  left: { tied: 0, late: 0, untied: 0, handWork: 0, kept: 0, ...counts },
  window: WINDOW,
});

/** Every reason that names nothing of its own. */
const PLAIN = [
  'notRead',
  'refused',
  'notThrough',
  'notLooked',
  'clockUnread',
  'windowShort',
  'undated',
  'unseen',
  'fileRefused',
  'runGone',
  'userUnknown',
] as const;

describe('CallStaysReason', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says the records the call or a person made, when they were made, and that no one can tell which', () => {
    expect(said(left({ handWork: 25 }))).toMatch(
      /^25 Lead records created from 2026-10-17 \d\d:59:59 to 2026-10-17 \d\d:02:00 are still in DEV-SANDBOX: the call wrote them, 25 at most, or someone did by hand, and nothing tells which\. No sweep deletes them: look at them in DEV-SANDBOX, and delete there the call's own\.$/,
    );
    // More than the call sent: the rest is someone's.
    expect(said(left({ handWork: 40 }))).toContain('the call wrote them, 25 at most');
    expect(said(left({ handWork: 1 }))).toContain('1 Lead record created from');
  });

  it('says each part of what is left, with what takes it', () => {
    const all = said(left({ tied: 2, late: 1, untied: 3, kept: 4 }));

    expect(all).toContain('2 Lead records tied to the run are still in DEV-SANDBOX');
    expect(all).toContain('1 Lead record that came late is still in DEV-SANDBOX');
    expect(all).toContain('3 Lead records tied to nothing of the run are still in DEV-SANDBOX');
    expect(all).toContain('4 Lead records the sweep found are still in DEV-SANDBOX');
    expect(all).not.toContain('by hand');
  });

  it('words every reason in the page’s language, and never shows the log’s line beside one', async () => {
    i18n.addResourceBundle('en', 'translation', en, true, true);
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    const reasons: CallStaysWhy[] = [
      ...PLAIN.map((code): CallStaysWhy => ({ code })),
      { code: 'overBound', count: 10_000 },
      { code: 'clockApart', seconds: 90 },
      { code: 'stillRunning', retryAt: '2026-10-17T00:10:05Z' },
      { code: 'unread', said: 'QUERY_TIMEOUT' },
      { code: 'unread', said: 'QUERY_TIMEOUT', tie: 'Account.Main_Lead__c' },
      left({ tied: 1 }),
      left({ late: 2 }),
      left({ untied: 1 }),
      left({ handWork: 25 }),
      left({ kept: 2 }),
    ];
    const english = reasons.map((why) => said(why));
    await i18n.changeLanguage('fr');
    const french = reasons.map((why) => said(why));

    for (const [i, words] of [...english, ...french].entries()) {
      const why = JSON.stringify(reasons[i % reasons.length]);
      expect(words, why).not.toBe('');
      // Neither a key left bare, nor the log's words.
      expect(words, why).not.toContain('callStays');
      expect(words, why).not.toContain('stays named');
      expect(words, why).not.toContain('{{');
    }
    french.forEach((words, i) => expect(words).not.toBe(english[i]));
    expect(french.at(-2)).toContain(
      "l'appel les a écrits, 25 au plus, ou quelqu'un à la main, et rien ne dit lesquels",
    );
  });

  it('says of a call the org may still be running when a removal can settle it', () => {
    const retryAt = new Date(2026, 9, 17, 8, 10, 5).toISOString();

    expect(said({ code: 'stillRunning', retryAt })).toBe(
      'DEV-SANDBOX may still be running the call, which it lets last ten minutes at most: what ' +
        'the call has yet to write was not seen. Ask for the removal again from 2026-10-17 ' +
        '08:10:05 on.',
    );
  });

  it('says what could not be read, why, and what reads it again, never to look by hand', () => {
    expect(said({ code: 'unread', said: 'QUERY_TIMEOUT' })).toBe(
      'The sweep could not read Lead in DEV-SANDBOX (QUERY_TIMEOUT): what the call left there ' +
        'is not known. A removal with “Sweep first” ticked reads it again.' +
        'Should DEV-SANDBOX refuse it each time, connect SandForge there as a user who may read Lead.',
    );
    expect(said({ code: 'unread', said: 'QUERY_TIMEOUT', tie: 'Account.Main_Lead__c' })).toBe(
      "The run's user created Lead records in the window that are still in DEV-SANDBOX, and " +
        "Account.Main_Lead__c, which may name some as the run's, could not be read " +
        '(QUERY_TIMEOUT). A removal with “Sweep first” ticked reads it again.' +
        'Should DEV-SANDBOX refuse it each time, connect SandForge there as a user who may read ' +
        'Account.Main_Lead__c.',
    );
  });

  it('says what to do of every reason, unless the word that settles the call is given under it', () => {
    const way =
      "Ask for this removal again: it looks again, and says what settles the call. If it ends the same way, delete the run's records without “Sweep first” and empty them from the recycle bin of DEV-SANDBOX: asked for once more, the removal gives what settles the call.";
    const reading = ['notRead', 'refused', 'notThrough', 'clockUnread', 'undated'] as const;
    for (const code of reading) {
      expect(said({ code }), code).toContain(way);
      expect(said({ code }, { ...CALL, unchecked: { at: WINDOW.from } }), code).not.toContain(way);
    }
    // Its object left out by the sweep, or its window short of the call: asked again, the same.
    for (const code of ['notLooked', 'windowShort'] as const) {
      expect(said({ code }), code).not.toContain(way);
    }
    expect(said({ code: 'fileRefused' })).toContain(
      'Free disk space, or restore the right to write to that file, then ask for this removal again',
    );
  });

  it('shows the log’s line when nothing else says why', () => {
    expect(said(undefined)).toBe(SAID);
  });
});
