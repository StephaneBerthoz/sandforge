import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { unansweredSentence } from './unansweredRun';

const t = i18n.t.bind(i18n);

describe('unansweredSentence', () => {
  it('says that what the call wrote is not known, and never that nothing was written', () => {
    expect(unansweredSentence(t, false, 'UAT')).toBe(
      'A call to UAT was never answered: what it wrote there is not known. ' +
        'No other new record was written.',
    );
    expect(unansweredSentence(t, true, 'UAT')).toBe(
      'Stopped: a call to UAT was never answered, and what it wrote there is not known. ' +
        'No other new record was written.',
    );
  });
});
