import { describe, expect, it, vi } from 'vitest';
import { NO_FIELDS } from './namesOfTheRun.js';
import { peopleOfTheRecords, type PeopleOfARun } from './peopleOfTheRecords.js';

const run = (over: Partial<PeopleOfARun> = {}): PeopleOfARun => ({
  config: {
    isScoped: false,
    objectSoqlFilters: undefined,
    owners: 'me',
    writtenBefore: new Set<string>(),
  },
  sourceOrgId: 'source',
  readsEverythingFirst: true,
  writtenObjects: new Set(['Account', 'Contact']),
  ...over,
});

const read = (
  of: PeopleOfARun,
  how: Partial<Parameters<typeof peopleOfTheRecords>[1]> = {},
): ReturnType<typeof peopleOfTheRecords> =>
  peopleOfTheRecords(of, {
    anonymization: NO_FIELDS,
    capped: false,
    few: () => false,
    hold: vi.fn(),
    ...how,
  });

describe('peopleOfTheRecords', () => {
  it('knows an object whole where the clone copies all of its table, and nowhere else', () => {
    const { config } = run();
    expect(read(run()).whole('Contact')).toBe(true);
    expect(read(run()).held?.('Contact')).toBe(true);
    // One it does not copy, one under a condition, the records of a scope, the few of a sample.
    expect(read(run()).whole('Lead')).toBe(false);
    const filtered = { ...config, objectSoqlFilters: { Contact: "LastName != ''" } };
    expect(read(run({ config: filtered })).whole('Contact')).toBe(false);
    expect(read(run({ config: { ...config, isScoped: true } })).whole('Contact')).toBe(false);
    expect(read(run(), { few: (name) => name === 'Contact' }).whole('Contact')).toBe(false);
  });

  it('knows none whole of a run capped or taken up again that takes the names of its own rows', () => {
    const { config } = run();
    const again = { ...config, writtenBefore: new Set(['001000000000001AAA']) };
    expect(read(run(), { capped: true }).whole('Contact')).toBe(false);
    expect(read(run({ config: again })).whole('Contact')).toBe(false);
    // One that writes as it reads takes them in the whole table, whatever it copies.
    const ahead = { readsEverythingFirst: false };
    expect(read(run(ahead), { capped: true }).whole('Contact')).toBe(true);
    expect(read(run({ ...ahead, config: again })).whole('Contact')).toBe(true);
  });

  it('looks for the users, but in a clone that keeps the owners by their name', () => {
    const { config } = run();
    expect(read(run()).users).toBe(true);
    expect(read(run({ config: { ...config, owners: 'same' } })).users).toBe(false);
  });

  it('counts a statement once a run, the reader made again', async () => {
    const countRecords = vi.fn(async () => 12);
    const of = run();
    const soql = 'SELECT COUNT() FROM Contact';
    expect(await read(of, { countRecords }).count?.(soql)).toBe(12);
    expect(await read(of, { countRecords }).count?.(soql)).toBe(12);
    expect(countRecords).toHaveBeenCalledExactlyOnceWith('source', soql);
    expect(read(of).count).toBeUndefined();
  });

  it('holds a read to the bound of the run’s reads, and none once every row is read', () => {
    const hold = vi.fn();
    const of = run();
    const people = read(of, { hold });
    people.before?.('Contact');
    expect(hold).toHaveBeenCalledExactlyOnceWith('Contact');
    of.readRequests = 4;
    people.before?.('Contact');
    expect(hold).toHaveBeenCalledTimes(1);
  });
});
