import type { JobInsight, JobInsightFacts } from '@sandforge/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { jobInsightWords } from './jobInsightWords';

const insight = (facts?: JobInsightFacts): JobInsight => ({
  type: facts?.type ?? 'stuck',
  severity: 'critical',
  title: 'as it came',
  detail: 'its detail',
  affectedJobs: [],
  recommendation: '',
  ...(facts ? { facts } : {}),
});
const plain = (text: string): string => text.replace(/\s/g, ' ');

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('jobInsightWords', () => {
  it('says a batch that stopped, for how long and out of how many, in the interface language', async () => {
    await i18n.changeLanguage('fr');
    const { title, detail } = jobInsightWords(
      i18n.t,
      insight({
        type: 'stuck',
        jobType: 'BatchApex',
        jobId: '707000000000001AAA',
        status: 'Processing',
        done: 3,
        total: 12,
        stillMinutes: 190,
        boundMinutes: 45,
      }),
    );
    expect(plain(title)).toBe('BatchApex 707000000000001AAA : aucun lot terminé en 3 h 10 min');
    expect(plain(detail)).toBe(
      'Lots traités : 3 sur 12, un nombre inchangé depuis 3 h 10 min que ce tableau de bord le suit (Processing). Un job est dit bloqué après 45 min sans aucun lot.',
    );
  });

  it('says how many jobs of a type failed, among how many', () => {
    const { title, detail } = jobInsightWords(
      i18n.t,
      insight({
        type: 'frequent_failures',
        jobType: 'Queueable',
        failed: 4,
        jobs: 1200,
        errors: 5,
        threshold: 3,
      }),
    );
    expect(title).toBe('4 Queueable jobs failed');
    expect(detail).toBe(
      'Of the last 1,200 jobs, 4 are Queueable jobs that failed, with 5 batch executions in error. From 3 failures on, it is a pattern.',
    );
  });

  it.each([
    [undefined, 'It counts no batches, so its progress cannot be watched.'],
    [{ done: 1, total: 2 }, 'Batches processed: 1 of 2, as this refresh first saw it.'],
    [
      { done: 1, total: 2, stillMinutes: 9 },
      'Batches processed: 1 of 2, the same for the 9 min watched so far.',
    ],
  ])('says what is known of the batches of a job not finished: %o', (batches, said) => {
    const { title, detail } = jobInsightWords(
      i18n.t,
      insight({
        type: 'long_running',
        count: 1,
        boundMinutes: 60,
        oldest: {
          jobType: 'BatchApex',
          jobId: '707000000000001AAA',
          status: 'Queued',
          ageMinutes: 120,
          ...(batches ? { batches } : {}),
        },
      }),
    );
    expect(plain(title)).toBe('1 job unfinished 2 hr after it was submitted');
    expect(plain(detail)).toBe(
      `BatchApex 707000000000001AAA (Queued) was submitted 2 hr ago. ${said} The time since it was submitted counts the time spent queued: it proves no stall.`,
    );
  });

  it('says as it came an insight that carries no facts', () => {
    expect(jobInsightWords(i18n.t, insight())).toEqual({
      title: 'as it came',
      detail: 'its detail',
    });
  });
});
