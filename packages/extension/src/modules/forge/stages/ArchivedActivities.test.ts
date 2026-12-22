import { describe, expect, it } from 'vitest';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import { sayArchivedActivities } from './ArchivedActivities.js';

const live = { IsArchived: false };
const archived = { IsArchived: true };

describe('sayArchivedActivities', () => {
  it('says how many of the tasks read are archived, and the filter that leaves them out', () => {
    const notes: ExecutionObjectError[] = [];

    sayArchivedActivities(notes, 'Task', [live, archived, archived]);

    expect(notes).toEqual([
      {
        objectApiName: 'Task',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Task: 2 archived in the source org',
            messages: [
              '2 of the 3 Task records read are archived in the source org, and copied with the ' +
                'others. A filter on Task, IsArchived = false, leaves them out.',
            ],
          },
        ],
      },
    ]);
  });

  it('says that a simulation would copy them, which copies nothing', () => {
    const notes: ExecutionObjectError[] = [];

    sayArchivedActivities(notes, 'Task', [archived], { dryRun: true });

    expect(notes[0]?.samples[0]?.messages[0]).toBe(
      '1 of the 1 Task record read is archived in the source org, and would be copied with the ' +
        'others. A filter on Task, IsArchived = false, leaves it out.',
    );
  });

  it('keeps one note for an object read page by page', () => {
    const notes: ExecutionObjectError[] = [];

    sayArchivedActivities(notes, 'Event', [live]);
    sayArchivedActivities(notes, 'Event', [archived]);
    sayArchivedActivities(notes, 'Event', [archived, live]);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.samples[0]?.messages[0]).toContain('2 of the 4 Event records read');
  });

  it('says nothing of none archived, nor of another object', () => {
    const notes: ExecutionObjectError[] = [];

    sayArchivedActivities(notes, 'Task', [live]);
    sayArchivedActivities(notes, 'Case', [archived]);

    expect(notes).toEqual([]);
  });

  it('counts each run on its own', () => {
    const [first, second]: ExecutionObjectError[][] = [[], []];

    sayArchivedActivities(first, 'Task', [archived]);
    sayArchivedActivities(second, 'Task', [archived]);

    expect(second[0]?.samples[0]?.messages[0]).toContain('1 of the 1 Task record read is archived');
  });
});
