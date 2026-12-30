import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { seedEndSpoken } from './seedEndSpoken';

const WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';
const RUN = { totalRecordsCreated: 20, totalRecordsFailed: 0 };

describe('seedEndSpoken', () => {
  it('says why a seed its own file stopped stopped, and nothing more of one a person did', () => {
    expect(seedEndSpoken(i18n.t, { ...RUN, cancelled: true, stoppedByFile: WHY }, 50, 'dev1')).toBe(
      'Stopped after creating 20 of 50 records in dev1. The seed stopped by itself: the file on this ' +
        'machine that lists what it creates could not be written, so nothing was sent after ' +
        'that. Free some disk space, or restore the right to write there.',
    );
    expect(seedEndSpoken(i18n.t, { ...RUN, cancelled: true }, 50, 'dev1')).toBe(
      'Stopped after creating 20 of 50 records in dev1.',
    );
  });

  it('says what a seed that reached its end created, of what it set out to, and what failed', () => {
    expect(seedEndSpoken(i18n.t, RUN, 20, 'dev1')).toBe('Created 20 records in dev1.');
    expect(seedEndSpoken(i18n.t, { ...RUN, totalRecordsFailed: 30 }, 50, '')).toBe(
      'Created 20 of 50 records in the org. 30 records failed.',
    );
  });
});
