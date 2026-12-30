import { describe, expect, it } from 'vitest';
import { conflictsSettledLines, simulatedConflictLines } from './syncConflictLines.js';

const settled = {
  records: 3,
  kept: 2,
  fields: ['Name', 'Phone'],
  strategy: 'target_wins' as const,
};

describe('conflictsSettledLines', () => {
  it('says the records that held other values, on which fields, and what was decided', () => {
    expect(conflictsSettledLines({ conflictsSettled: settled })).toEqual([
      '3 record(s) written held other values in the target on Name, Phone: ' +
        "the target's values kept (target_wins); 2 left with a value of the target's",
    ]);
    expect(conflictsSettledLines({})).toEqual([]);
  });

  it('warns that a value kept may be in clear once the anonymization changed, and how to replace it', () => {
    const delta = {
      read: 'full' as const,
      reason: 'anonymization_rule_changed' as const,
      changed: 3,
      deleted: 0,
      deleteFailed: 0,
      deletionsChecked: false,
    };

    const lines = conflictsSettledLines({
      conflictsSettled: settled,
      delta,
    });

    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('stays as it was, personal data perhaps included');
    expect(lines[1]).toContain('its mode set to full');
    // Nor does a refresh of the target, which is why it was read whole first, silence it.
    expect(
      conflictsSettledLines({
        conflictsSettled: settled,
        delta: {
          ...delta,
          reason: 'target_refreshed',
          otherReasons: ['anonymization_rule_changed'],
        },
      })[1],
    ).toBe(lines[1]);
    // Nothing kept, nothing left in clear.
    expect(
      conflictsSettledLines({ conflictsSettled: { ...settled, kept: 0 }, delta }),
    ).toHaveLength(1);
  });
});

describe('simulatedConflictLines', () => {
  it('names the fields, and warns under a strategy that can keep the target’s value', () => {
    const simulated = {
      conflicts: 3,
      conflictFields: ['Name'],
      delta: {
        read: 'full' as const,
        reason: 'anonymization_changed' as const,
        changed: 3,
        deleted: 0,
        deleteFailed: 0,
        deletionsChecked: false,
      },
    };

    expect(simulatedConflictLines(simulated, 'merge')).toEqual(['differ on: Name']);
    expect(simulatedConflictLines(simulated, 'newest_wins')[1]).toContain('To replace it');
    expect(simulatedConflictLines({ conflicts: 0, conflictFields: [] }, 'target_wins')).toEqual([]);
  });
});
