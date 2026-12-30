import { describe, expect, it } from 'vitest';
import { deltaLine } from './syncDeltaLine.js';

describe('the line of an object a delta configuration read', () => {
  it('says how each object of a delta configuration was read, and whether its watermark moved', () => {
    expect(
      deltaLine({
        read: 'delta',
        since: '2026-10-14T08:00:00.000Z',
        changed: 2,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
        recorded: '2026-10-14T09:00:00.000Z',
      }),
    ).toBe('delta: 2 record(s) changed since 2026-10-14T08:00:00.000Z; watermark recorded');
    expect(
      deltaLine({
        read: 'full',
        reason: 'first_run',
        changed: 5,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
      }),
    ).toBe(
      'delta: read whole (first_run), 5 record(s); watermark kept as it was: the next run ' +
        'reads from the same point',
    );
  });

  it('says so when the deletions a configuration carries were not looked for', () => {
    const read = {
      read: 'full' as const,
      reason: 'first_run' as const,
      changed: 5,
      deletionsChecked: false,
      deleted: 0,
      deleteFailed: 0,
    };
    expect(deltaLine({ ...read, deletionsNotLooked: 'noPoint' }, true)).toBe(
      "delta: read whole (first_run), 5 record(s), the source's deletions not looked for: no " +
        'earlier run says since when; a dry run records no watermark',
    );
    expect(deltaLine({ ...read, deletionsNotLooked: 'notReached' })).toContain(
      "the source's deletions not looked for: the run ended first; watermark kept",
    );
  });

  it('says what of a filter a delta read does not follow, and how to copy what it left', () => {
    expect(
      deltaLine({
        read: 'delta',
        since: '2026-10-14T08:00:00.000Z',
        changed: 0,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
        recorded: '2026-10-14T09:00:00.000Z',
        filterNotFollowed: ['Account.Type', 'TODAY'],
      }),
    ).toBe(
      'delta: 0 record(s) changed since 2026-10-14T08:00:00.000Z; watermark recorded; its ' +
        'filter reads Account.Type, TODAY, which can change without the record being edited: a ' +
        'record that came under it that way was not read, run the configuration in full to copy it',
    );
  });

  it('says the fields that came since the last full read, and how many records keep values behind', () => {
    const read = {
      read: 'delta' as const,
      since: '2026-10-14T08:00:00.000Z',
      changed: 0,
      deletionsChecked: false,
      deleted: 0,
      deleteFailed: 0,
      recorded: '2026-10-14T09:00:00.000Z',
    };
    expect(deltaLine({ ...read, fieldsSince: { fields: ['Region__c'], records: 12 } })).toBe(
      'delta: 0 record(s) changed since 2026-10-14T08:00:00.000Z; watermark recorded; it writes ' +
        'Region__c, which it did not when it last read the object in full: 12 record(s) not ' +
        'changed since hold a value there that no delta run writes, run the configuration in ' +
        'full to copy it',
    );
    expect(deltaLine({ ...read, fieldsSince: { fields: ['Notes__c'] } })).toContain(
      'records not changed since may hold a value there',
    );
  });

  it('says the point a delta read started from, and the watermark it is earlier than', () => {
    const read = {
      read: 'delta' as const,
      since: '2026-12-03T23:56:00.000Z',
      readFrom: '2026-12-03T23:51:52Z',
      changed: 3,
      deletionsChecked: false,
      deleted: 0,
      deleteFailed: 0,
      recorded: '2026-12-04T00:01:00.000Z',
    };
    // A contact saved at 23:56:00 sharp was counted in a line that said
    // "changed since 23:56:00": the read started at 23:51:52.
    expect(deltaLine(read)).toBe(
      'delta: 3 record(s) changed since 2026-12-03T23:51:52Z, before the watermark ' +
        '2026-12-03T23:56:00.000Z to catch saves that landed during the last read; ' +
        'watermark recorded',
    );
    // Started at the watermark itself, the line names it once.
    expect(deltaLine({ ...read, readFrom: '2026-12-03T23:56:00Z' })).toBe(
      'delta: 3 record(s) changed since 2026-12-03T23:56:00Z; watermark recorded',
    );
  });

  it("says a simulation's read as the run's, with what it would delete and no watermark recorded", () => {
    expect(
      deltaLine(
        {
          read: 'delta',
          since: '2026-12-03T23:56:00.000Z',
          readFrom: '2026-12-03T23:51:52Z',
          changed: 2,
          deletionsChecked: true,
          deleted: 1,
          deleteFailed: 0,
        },
        true,
      ),
    ).toBe(
      'delta: 2 record(s) changed since 2026-12-03T23:51:52Z, before the watermark ' +
        '2026-12-03T23:56:00.000Z to catch saves that landed during the last read, 1 would be ' +
        'deleted as the source deleted them; a dry run records no watermark',
    );
    expect(
      deltaLine(
        {
          read: 'full',
          reason: 'anonymization_changed',
          changed: 22,
          deletionsChecked: false,
          deleted: 0,
          deleteFailed: 0,
        },
        true,
      ),
    ).toBe(
      'delta: read whole (anonymization_changed), 22 record(s); a dry run records no watermark',
    );
    // Every reason that holds, the first alone being what it was read whole for.
    expect(
      deltaLine({
        read: 'full',
        reason: 'target_refreshed',
        otherReasons: ['scope_changed', 'anonymization_rule_changed'],
        changed: 22,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
        recorded: '2026-12-04T00:01:00.000Z',
      }),
    ).toBe(
      'delta: read whole (target_refreshed, scope_changed, anonymization_rule_changed), ' +
        '22 record(s); watermark recorded',
    );
  });

  it('says why the watermark of an object stayed when the run left lookups it was to set', () => {
    expect(
      deltaLine({
        read: 'delta',
        since: '2026-10-14T08:00:00.000Z',
        changed: 2,
        deletionsChecked: false,
        deleted: 0,
        deleteFailed: 0,
        lookupsOwed: 1,
      }),
    ).toBe(
      'delta: 2 record(s) changed since 2026-10-14T08:00:00.000Z; watermark kept as it was: ' +
        'the next run reads from the same point, 1 record(s) left without a lookup this run ' +
        'was to set among them',
    );
  });
});
