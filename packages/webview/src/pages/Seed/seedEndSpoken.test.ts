import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { seedEndSpoken } from './seedEndSpoken';

const WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';
const RUN = { status: 'partial' as const, totalRecordsCreated: 20 };

describe('seedEndSpoken', () => {
  it('says stopped, and why, a seed its own file stopped, and cancelled one a person stopped', () => {
    expect(seedEndSpoken(i18n.t, { ...RUN, cancelled: true, stoppedByFile: WHY }, 50)).toBe(
      'Stopped. Written: 20 of 50. The seed stopped by itself: the file on this machine that lists ' +
        'what it creates could not be written, so nothing was sent after that. Free some disk ' +
        'space, or restore the right to write there.',
    );
    expect(seedEndSpoken(i18n.t, { ...RUN, cancelled: true }, 50)).toBe(
      'Cancelled. Written: 20 of 50.',
    );
  });

  it('says the status of a seed that reached its end', () => {
    const said = (status: 'success' | 'partial' | 'failure') =>
      seedEndSpoken(i18n.t, { ...RUN, status }, 50).split('.')[0];
    expect(said('success')).toBe('Seed complete');
    expect(said('partial')).toBe('Partially complete');
    expect(said('failure')).toBe('Seed failed');
  });
});
