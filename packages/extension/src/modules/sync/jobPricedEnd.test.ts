import { describe, expect, it } from 'vitest';
import { jobPricedEnd } from './jobPricedEnd.js';

const AT = '2026-12-05T13:36:48.904Z';

describe('jobPricedEnd', () => {
  it('prices a job’s end a minute past its wait and 60 records a second, rounded up to the minute', () => {
    // 250 rows: the wait, then a little over four seconds, and the minute's trail.
    const end = jobPricedEnd({ at: AT, rows: 250 });
    expect(end % 60_000).toBe(0);
    expect(end).toBeGreaterThan(Date.parse(AT) + 60_000 + 4_166);
    expect(end).toBeLessThan(Date.parse(AT) + 3 * 60_000);
    // On the org's clock when told how far it stands ahead.
    expect(jobPricedEnd({ at: AT, rows: 250 }, 120_000)).toBe(end + 120_000);
    // A job of more rows ends later.
    expect(jobPricedEnd({ at: AT, rows: 60_000 })).toBeGreaterThan(end + 15 * 60_000);
  });

  it('prices no end of a job whose date does not read', () => {
    expect(jobPricedEnd({ at: 'not a date', rows: 250 })).toBeNaN();
  });
});
