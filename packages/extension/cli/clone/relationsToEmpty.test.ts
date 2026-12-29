import { describe, expect, it } from 'vitest';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { earlierOfTheRun, runRemovalsAfter } from './remove.js';
import {
  relationsFilledOption,
  relationsPlanLines,
  relationsToEmpty,
  removalAutomationOf,
} from './relationsToEmpty.js';

const FILLED = [{ id: '07k000000000001AAA', fields: ['Roles'] }];
const result = (created: string[] = ['001000000000001AAA']) => ({
  directRelations: { filled: { relations: FILLED } },
  createdByObject: [{ objectApiName: 'Account', sourceIds: created }],
});

describe('the relations a removal empties again', () => {
  it('are those the run filled, until a removal gave every one of them back', () => {
    expect(relationsToEmpty(result(), undefined)).toEqual(FILLED);
    expect(relationsToEmpty(result(), {})).toEqual(FILLED);
    expect(relationsToEmpty(result(), { relationsLeft: 1 })).toEqual(FILLED);
    expect(relationsToEmpty(result(), { relationsLeft: 0 })).toEqual([]);
    expect(relationsToEmpty({ createdByObject: [] }, undefined)).toEqual([]);
  });

  it('are read again of a run that created nothing, whose removals no record tells from another run’s', () => {
    expect(relationsToEmpty(result([]), { relationsLeft: 0 })).toEqual(FILLED);
  });

  it('are settled for every part of a run cut and taken up by the removal of its journal, and by that of a part for its own alone', () => {
    const none = { removalStamps: {}, removalSpans: [] };

    expect(earlierOfTheRun(none, { ...none, relationsLeft: 0 })?.relationsLeft).toBe(0);
    expect(earlierOfTheRun({ ...none, relationsLeft: 0 }, none)?.relationsLeft).toBe(0);
    expect(earlierOfTheRun(none, { ...none, relationsLeft: 2 })?.relationsLeft).toBeUndefined();
    const taken = { stamps: {}, spans: [], gone: ['001000000000001AAA'], parts: [0] };
    const run = { key: 'k', created: [{ objectApiName: 'Account', ids: taken.gone }] };
    expect(runRemovalsAfter(run, taken)).not.toHaveProperty('relationsLeft');
    expect(
      runRemovalsAfter({ ...run, earlier: { ...none, relationsLeft: 2 } }, taken)?.relationsLeft,
    ).toBe(2);
  });

  it('are handed over with when the run was recorded, and not at all when there is none', () => {
    expect(relationsFilledOption(FILLED, '2026-10-01T10:00:06.000Z')).toEqual({
      relationsFilled: { relations: FILLED, recordedAt: new Date('2026-10-01T10:00:06.000Z') },
    });
    expect(relationsFilledOption(FILLED, undefined)).toEqual({
      relationsFilled: { relations: FILLED },
    });
    expect(relationsFilledOption([], '2026-10-01T10:00:06.000Z')).toEqual({});
    expect(relationsPlanLines([])).toEqual([]);
  });
});

describe('the automation a removal asks about', () => {
  /** A trigger as a relation is deleted, and one as it is updated. */
  const automation: ForgeTargetAutomation = {
    objectsRead: ['Contact', 'AccountContactRelation'],
    objects: [
      {
        objectApiName: 'AccountContactRelation',
        flows: [],
        triggers: [
          { name: 'RelationGone', events: ['beforeDelete'] },
          { name: 'RelationChanged', events: ['afterUpdate'] },
        ],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 0,
  };
  const writes = { removed: ['Contact'], drafted: ['Order'] };

  it('reads and mutes the update of the relations, never their delete, when it empties some', () => {
    const its = removalAutomationOf({ ...writes, givesBack: true });

    expect(its.reads).toEqual(['Contact', 'AccountContactRelation']);
    expect(its.writes('AccountContactRelation', 'update')).toBe(true);
    expect(its.writes('AccountContactRelation', 'delete')).toBe(false);
    expect(its.writes('Contact', 'delete')).toBe(true);
    expect(its.writes('Order', 'update')).toBe(true);
    const said = [
      ...its.lines(automation, 'TGT'),
      its.refusal(automation, 'TGT', false) ?? '',
    ].join('\n');
    expect(said).toContain('RelationChanged');
    expect(said).not.toContain('RelationGone');
  });

  it('is what it was before for a removal that empties none', () => {
    const its = removalAutomationOf({ ...writes, givesBack: false });

    expect(its.reads).toEqual(['Contact']);
    expect(its.writes('Contact', 'delete')).toBe(true);
    expect(its.writes('Order', 'update')).toBe(true);
    expect(its.writes('Contact', 'update')).toBe(false);
    expect(
      its.lines({ objects: [], unread: [] } as unknown as ForgeTargetAutomation, 'TGT'),
    ).toEqual([
      'removal automation: what TGT runs as the removal takes the records back',
      expect.stringContaining('Contact'),
    ]);
  });
});
