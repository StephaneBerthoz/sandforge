import { describe, expect, it, vi } from 'vitest';
import type { DescribedObject } from './DataQualityScanner.js';
import { cleanedRows, heldTo } from './cleanedRows.js';

const OWN = ['IsChild = false', 'IsRecurrence = false'];
const HELD = 'IsChild = false AND IsRecurrence = false';

const described = (name: string, fields: string[]): Pick<DescribedObject, 'name' | 'fields'> => ({
  name,
  fields: fields.map((field) => ({ name: field, label: field, type: 'string' })),
});

describe('heldTo', () => {
  it.each([
    ['SELECT COUNT() FROM Event', `SELECT COUNT() FROM Event WHERE ${HELD}`],
    [
      'SELECT COUNT(WhatId), COUNT(OwnerId) FROM Event',
      `SELECT COUNT(WhatId), COUNT(OwnerId) FROM Event WHERE ${HELD}`,
    ],
    [
      'SELECT Subject k, COUNT(Id) n FROM Event WHERE Subject != null GROUP BY Subject HAVING COUNT(Id) > 1 ORDER BY COUNT(Id) DESC LIMIT 200',
      `SELECT Subject k, COUNT(Id) n FROM Event WHERE (Subject != null) AND ${HELD} GROUP BY Subject HAVING COUNT(Id) > 1 ORDER BY COUNT(Id) DESC LIMIT 200`,
    ],
    [
      'SELECT Id, LastModifiedDate FROM Event WHERE LastModifiedDate < LAST_N_DAYS:365 ORDER BY LastModifiedDate, Id LIMIT 50',
      `SELECT Id, LastModifiedDate FROM Event WHERE (LastModifiedDate < LAST_N_DAYS:365) AND ${HELD} ORDER BY LastModifiedDate, Id LIMIT 50`,
    ],
    [
      "SELECT Id, Subject FROM Event WHERE Subject IN ('a WHERE b', 'c ORDER BY d LIMIT 2') ORDER BY Id LIMIT 2000",
      `SELECT Id, Subject FROM Event WHERE (Subject IN ('a WHERE b', 'c ORDER BY d LIMIT 2')) AND ${HELD} ORDER BY Id LIMIT 2000`,
    ],
  ])('holds %s', (soql, held) => {
    expect(heldTo(soql, OWN)).toBe(held);
  });

  it('refuses a statement it cannot hold, rather than send it whole', () => {
    expect(() => heldTo('FIND {Visit}', OWN)).toThrow('Not a statement a cleanup holds');
    expect(heldTo('FIND {Visit}', [])).toBe('FIND {Visit}');
  });
});

describe('cleanedRows', () => {
  it('holds events to those that are neither a copy nor a series, by the flags the org lists', async () => {
    const query = vi.fn(async () => ({ totalSize: 0, records: [] }));

    const events = cleanedRows({ describe: vi.fn(), query }, described('Event', ['Id', 'IsChild']));
    await events.query('SELECT COUNT() FROM Event');

    expect(query).toHaveBeenCalledWith(
      'SELECT COUNT() FROM Event WHERE IsChild = false',
      undefined,
    );
  });

  it('reads another object as it is', () => {
    const conn = { describe: vi.fn(), query: vi.fn() };

    expect(cleanedRows(conn, described('Contact', ['Id', 'Email']))).toBe(conn);
  });
});
