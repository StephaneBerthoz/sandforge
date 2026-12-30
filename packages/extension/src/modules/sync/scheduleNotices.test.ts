import { describe, expect, it } from 'vitest';
import { scheduleNotice } from './scheduleNotices.js';

describe('scheduleNotice', () => {
  it('names the schedule alone where there is nothing to give a reason for', () => {
    expect(scheduleNotice('SYNC_SCHEDULE_STARTED', 'Nightly')).toEqual({
      level: 'info',
      title: 'Sync schedule started',
      message: 'Nightly',
      words: { code: 'SYNC_SCHEDULE_STARTED', params: { name: 'Nightly' } },
    });
  });

  it('gives each reason apart, for a panel to say it in its own language', () => {
    const { message, words } = scheduleNotice('SYNC_SCHEDULE_WITH_ERRORS', 'Nightly', ['a', 'b'], {
      instead: 'some records failed.',
      after: 'See its entry.',
    });
    expect(message).toBe('Nightly: a; b See its entry.');
    expect(words.said).toEqual(['a', 'b']);
  });

  it('says what stands for a reason nobody gave, and hands no panel one', () => {
    const notice = scheduleNotice('SYNC_SCHEDULE_FAILED', 'Nightly', [], {
      instead: 'the run failed.',
    });
    expect(notice.message).toBe('Nightly: the run failed.');
    expect(notice.words).not.toHaveProperty('said');
  });
});
