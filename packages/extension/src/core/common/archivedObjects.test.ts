import { describe, expect, it } from 'vitest';

// First, as the clone's executor loads it: it loads the store of the
// checkpoints, the journal of the runs and the removal of their records, which
// ask what an org archives while this module is still loading.
import { ARCHIVED_ACTIVITIES as asTheTablesGiveThem } from '../removal/tableIds.js';
import { archivesRows } from '../../modules/dataops/archivedActivities.js';
import { ARCHIVED_ACTIVITIES } from './archivedObjects.js';

describe('ARCHIVED_ACTIVITIES', () => {
  it('names the tasks and the events, to whoever asks as the modules load', () => {
    expect([...ARCHIVED_ACTIVITIES]).toEqual(['Task', 'Event']);
    expect(asTheTablesGiveThem).toBe(ARCHIVED_ACTIVITIES);
    expect(['Task', 'event', 'Case'].map(archivesRows)).toEqual([true, true, false]);
  });
});
