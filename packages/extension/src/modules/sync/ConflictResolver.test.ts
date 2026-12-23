import { describe, it, expect, beforeEach } from 'vitest';
import { ConflictResolver } from './ConflictResolver';
import type { ConflictRecord, SyncConflictStrategy } from '@sandforge/shared';

function createConflict(overrides?: Partial<ConflictRecord>): ConflictRecord {
  return {
    objectApiName: 'Account',
    recordId: 'EXT-001',
    sourceValues: { Name: 'Acme Source' },
    targetValues: { Name: 'Acme Target' },
    conflictFields: ['Name'],
    ...overrides,
  };
}

describe('ConflictResolver', () => {
  let resolver: ConflictResolver;

  beforeEach(() => {
    resolver = new ConflictResolver();
  });

  describe('resolve', () => {
    it('leaves nothing to the target under source wins', () => {
      const results = resolver.resolve([createConflict()], 'source_wins');

      expect(results[0]).toEqual({
        recordId: 'EXT-001',
        strategy: 'source_wins',
        leftToTarget: [],
      });
    });

    it('leaves every field that differs to the target under target wins, but the id', () => {
      const results = resolver.resolve(
        [createConflict({ conflictFields: ['Id', 'Name', 'Email'] })],
        'target_wins',
      );

      expect(results[0].leftToTarget).toEqual(['Name', 'Email']);
      expect(results[0].strategy).toBe('target_wins');
    });

    it.each([
      ['the target is newer', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', true],
      ['the source is newer', '2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z', false],
      ['neither is', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', false],
      ['a date is missing', undefined, '2026-02-01T00:00:00Z', false],
    ])('settles newest wins on one side whole when %s', (_when, source, target, targetWins) => {
      const conflict = createConflict({
        sourceValues: { Name: 'Acme Source', LastModifiedDate: source },
        targetValues: { Name: 'Acme Target', LastModifiedDate: target },
        conflictFields: ['Name', 'LastModifiedDate'],
      });

      const [result] = resolver.resolve([conflict], 'newest_wins');

      expect(result.leftToTarget).toEqual(targetWins ? ['Name', 'LastModifiedDate'] : []);
    });

    it('leaves the target under merge what the source has no value for, and nothing else', () => {
      const conflict = createConflict({
        sourceValues: { Name: 'Source Name', Industry: null, Active__c: false, Count__c: 0 },
        targetValues: { Name: 'Target Name', Industry: 'Tech', Active__c: true, Count__c: 3 },
        conflictFields: ['Name', 'Industry', 'Active__c', 'Count__c', 'Only_In_Target__c'],
      });

      const results = resolver.resolve([conflict], 'merge');

      expect(results[0].leftToTarget).toEqual(['Industry', 'Only_In_Target__c']);
    });

    it('refuses manual rather than answering it with the source values', () => {
      // A stored config round-tripping through JSON is the only way in: the
      // types and the bridge both leave manual out of a run.
      const manual = 'manual' as unknown as SyncConflictStrategy;

      expect(() => resolver.resolve([createConflict()], manual)).toThrow(/not by "manual"/);
    });

    it('should respect per-conflict resolution override', () => {
      const conflict = createConflict({ resolution: 'target_wins' });
      const results = resolver.resolve([conflict], 'source_wins');

      expect(results[0].leftToTarget).toEqual(['Name']);
      expect(results[0].strategy).toBe('target_wins');
    });

    it('should resolve multiple conflicts', () => {
      const conflicts = [
        createConflict({ recordId: 'EXT-001' }),
        createConflict({ recordId: 'EXT-002' }),
      ];
      const results = resolver.resolve(conflicts, 'source_wins');

      expect(results).toHaveLength(2);
      expect(results[0].recordId).toBe('EXT-001');
      expect(results[1].recordId).toBe('EXT-002');
    });

    it('should set recordId on resolved records', () => {
      const results = resolver.resolve([createConflict()], 'source_wins');

      expect(results[0].recordId).toBe('EXT-001');
    });
  });

  describe('detectConflicts', () => {
    it.each([
      ['one record on a key whose case the target does not tell apart', false, 1],
      ['two records on a key whose case it does', true, 0],
    ])('reads K1 and k1 as %s', (_what, caseSensitive, conflicts) => {
      const found = resolver.detectConflicts(
        [{ Ext__c: 'K1', Name: 'Source' }],
        [{ Ext__c: 'k1', Name: 'Target' }],
        'Ext__c',
        caseSensitive,
      );

      expect(found).toHaveLength(conflicts);
    });

    it('should detect conflicting fields between matching records', () => {
      const source = [{ Id: '001', Name: 'Source', Industry: 'Tech' }];
      const target = [{ Id: '001', Name: 'Target', Industry: 'Tech' }];

      const conflicts = resolver.detectConflicts(source, target, 'Id');

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].conflictFields).toContain('Name');
      expect(conflicts[0].conflictFields).not.toContain('Industry');
    });

    it('should return empty array when no conflicts exist', () => {
      const source = [{ Id: '001', Name: 'Same', Industry: 'Tech' }];
      const target = [{ Id: '001', Name: 'Same', Industry: 'Tech' }];

      const conflicts = resolver.detectConflicts(source, target, 'Id');

      expect(conflicts).toHaveLength(0);
    });

    it('should not report conflicts for records only in source', () => {
      const source = [{ Id: '001', Name: 'Source Only' }];
      const target: Record<string, unknown>[] = [];

      const conflicts = resolver.detectConflicts(source, target, 'Id');

      expect(conflicts).toHaveLength(0);
    });

    it('should handle records matched by external ID field', () => {
      const source = [{ ExtId: 'EXT-001', Name: 'Source' }];
      const target = [{ ExtId: 'EXT-001', Name: 'Target' }];

      const conflicts = resolver.detectConflicts(source, target, 'ExtId');

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].recordId).toBe('EXT-001');
    });

    it('should extract only conflicting field values', () => {
      const source = [{ Id: '001', Name: 'A', Phone: '111' }];
      const target = [{ Id: '001', Name: 'B', Phone: '111' }];

      const conflicts = resolver.detectConflicts(source, target, 'Id');

      expect(conflicts[0].sourceValues).toEqual({ Name: 'A' });
      expect(conflicts[0].targetValues).toEqual({ Name: 'B' });
    });

    it('matches a key as written before one written in another case', () => {
      const source = [
        { ExtId: 'k1', Name: 'Lower' },
        { ExtId: 'K2', Name: 'Upper' },
      ];
      const target = [
        { ExtId: 'K1', Name: 'Another record' },
        { ExtId: 'k1', Name: 'Lower' },
        { ExtId: 'k2', Name: 'Edited' },
      ];

      const conflicts = resolver.detectConflicts(source, target, 'ExtId');

      expect(conflicts.map((c) => [c.recordId, c.targetValues.Name])).toEqual([['K2', 'Edited']]);
    });

    it('should skip records with empty match field', () => {
      const source = [{ Id: '', Name: 'No ID' }];
      const target = [{ Id: '', Name: 'No ID Either' }];

      const conflicts = resolver.detectConflicts(source, target, 'Id');

      expect(conflicts).toHaveLength(0);
    });
  });
});
