import { describe, expect, it } from 'vitest';
import { RowsLeftToThePlatform, leftToThePlatformNote } from '../../core/common/platformRecords.js';
import {
  leaveOutUntiedRelations,
  leaveOutUntypedRelation,
  relationsToSend,
  tiesAnEmail,
} from './datasetEmailRelations.js';

const RELATION = 'EmailMessageRelation';

/** What was said of the relations left out. */
const saidOf = (left: RowsLeftToThePlatform): string[] =>
  left.counts(RELATION).map(({ why, count }) => leftToThePlatformNote(count, why));

describe('tiesAnEmail', () => {
  it('names the lookup of a relation at its contact, and no other', () => {
    expect(tiesAnEmail(RELATION, 'RelationId')).toBe(true);
    expect(tiesAnEmail(RELATION, 'EmailMessageId')).toBe(false);
    expect(tiesAnEmail('TaskRelation', 'RelationId')).toBe(false);
  });
});

describe('leaveOutUntiedRelations', () => {
  it('takes out the relations at a record the dataset does not hold', () => {
    const relations = new Map<string, Record<string, unknown>>([
      ['r1', { RelationId: 'c1' }],
      ['r2', { RelationId: 'u1' }],
      ['r3', { RelationId: 'l1' }],
    ]);
    const left = new RowsLeftToThePlatform();

    leaveOutUntiedRelations(
      new Map([
        [RELATION, relations],
        ['Contact', new Map([['c1', {}]])],
        ['Lead', new Map([['l1', {}]])],
      ]),
      left,
    );

    expect([...relations.keys()]).toEqual(['r1', 'r3']);
    expect(saidOf(left)).toEqual([
      expect.stringContaining('1 email relation tied to nobody: the dataset does not hold'),
    ]);
  });

  it('has nothing to say of a dataset without them', () => {
    const left = new RowsLeftToThePlatform();
    leaveOutUntiedRelations(new Map([['Contact', new Map([['c1', {}]])]]), left);
    expect(left.counts()).toEqual([]);
  });
});

describe('leaveOutUntypedRelation', () => {
  const record = (fields: Record<string, unknown>) => ({ referenceId: 'r1', fields });

  it('leaves out one tied to somebody without its type, and says which rule keeps it', () => {
    const left = new RowsLeftToThePlatform();

    expect(leaveOutUntypedRelation(RELATION, record({ RelationId: 'c1' }), left)).toBe(true);
    expect(saidOf(left)[0]).toContain('with rules that keep EmailMessageRelation.RelationType');
  });

  it('leaves the others alone', () => {
    const left = new RowsLeftToThePlatform();
    const typed = record({ RelationId: 'c1', RelationType: 'ToAddress' });

    expect(leaveOutUntypedRelation(RELATION, typed, left)).toBe(false);
    expect(leaveOutUntypedRelation(RELATION, record({ RelationId: '' }), left)).toBe(false);
    expect(leaveOutUntypedRelation('TaskRelation', record({ RelationId: 'c1' }), left)).toBe(false);
    expect(left.counts()).toEqual([]);
  });
});

describe('relationsToSend', () => {
  const rows = [
    { referenceId: 'r1', fields: { RelationId: 'Contact-000001' } },
    { referenceId: 'r2', fields: { RelationId: 'Contact-000002' } },
  ];
  const inTarget = new Map([['Contact-000001', '003000000000001AAA']]);

  it('sends the relations whose contact is in the target, and leaves the others', () => {
    const left = new RowsLeftToThePlatform();

    expect(relationsToSend(RELATION, rows, inTarget, left)).toEqual([rows[0]]);
    expect(saidOf(left)).toEqual([
      expect.stringContaining('1 email relation tied to nobody: no match was found in the target'),
    ]);
  });

  it('sends every row of another object', () => {
    const left = new RowsLeftToThePlatform();

    expect(relationsToSend('TaskRelation', rows, new Map(), left)).toEqual(rows);
    expect(left.counts()).toEqual([]);
  });
});
