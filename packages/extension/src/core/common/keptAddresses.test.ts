import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddressBook } from './contactPointLists.js';
import {
  addressesFile,
  addressesInMemory,
  keepAddresses,
  together,
  type AddressesPlace,
} from './keptAddresses.js';

const KEY = 'key-of-the-run';
const HELD = 'ottoline@acme.example';

describe('the addresses a run keeps for the part that takes it up', () => {
  let folder: string;
  let file: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-kept-addresses-'));
    file = path.join(folder, 'run-1.addresses');
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** A part of the run, over `place`: its book, and what keeps what it gave. */
  function part(place: AddressesPlace): { book: AddressBook; keep: () => void } {
    const book = new AddressBook(KEY);
    return { book, keep: keepAddresses(book, place, () => expect.unreachable()) };
  }

  it.each<[string, () => AddressesPlace]>([
    ['on the disk', () => addressesFile(path.join(folder, 'run-1.addresses'))],
    ['in memory', () => addressesInMemory()],
  ])('gives a record the address a text written before it was given, %s', (_where, placeOf) => {
    const place = placeOf();
    const first = part(place);
    const said = first.book.of(HELD, 'drawn@example.invalid');
    first.keep();

    const second = part(place);
    expect(second.book.own('Ottoline@Acme.example', '003-1', 'emery@example.invalid')).toBe(said);
    second.keep();

    // The record took it: the next part gives it to it again, and to no other.
    const third = part(place);
    expect(third.book.own(HELD, '003-1', 'emery@example.invalid')).toBe(said);
    expect(third.book.own(HELD, '003-2', 'other@example.invalid')).toBe('other@example.invalid');
  });

  it('gives a text the address of a record written before it', () => {
    const place = addressesFile(file);
    const first = part(place);
    first.book.own(HELD, '003-1', 'emery@example.invalid');
    first.keep();

    expect(part(place).book.of(HELD, 'drawn@example.invalid')).toBe('emery@example.invalid');
  });

  it('keeps none given since the last call until the next one', () => {
    const { book, keep } = part(addressesFile(file));
    book.of(HELD);
    expect(addressesFile(file).read()).toEqual([]);
    keep();
    expect(addressesFile(file).read()).toHaveLength(1);
    keep();
    expect(addressesFile(file).read()).toHaveLength(1);
  });

  it('says nothing of the org’s: neither an address nor the id of a record', () => {
    const { book, keep } = part(addressesFile(file));
    book.own(HELD, '003000000000001AAA', 'emery@example.invalid');
    keep();
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('emery@example.invalid');
    expect(text).not.toMatch(/ottoline|acme|003000000000001/i);
  });

  it('keeps in one file what several books give, each finding its own there', () => {
    const books = (): [AddressBook, AddressBook] => [
      new AddressBook(KEY),
      new AddressBook('other'),
    ];
    const [one, other] = books();
    const keep = keepAddresses(together(one, other), addressesFile(file), () =>
      expect.unreachable(),
    );
    one.of(HELD, 'one@example.invalid');
    other.of(HELD, 'other@example.invalid');
    keep();

    const [again, otherAgain] = books();
    keepAddresses(together(again, otherAgain), addressesFile(file), () => expect.unreachable());
    expect(again.known(HELD)).toBe('one@example.invalid');
    expect(otherAgain.known(HELD)).toBe('other@example.invalid');
  });

  it('passes over a line that reads as no address', () => {
    const { book, keep } = part(addressesFile(file));
    book.of(HELD, 'emery@example.invalid');
    keep();
    writeFileSync(file, `{"at":"x"}\nnull\n${readFileSync(file, 'utf8')}{"at":"00`);
    expect(
      addressesFile(file)
        .read()
        .map(({ made }) => made),
    ).toEqual(['emery@example.invalid']);
  });

  it('says once that the disk refuses them, and the run goes on', () => {
    // A folder where the file goes: nothing is added to it.
    mkdirSync(file);
    const refused = vi.fn();
    const book = new AddressBook(KEY);
    const keep = keepAddresses(book, addressesFile(file), refused);
    for (const address of [HELD, 'b@acme.example', 'c@acme.example']) {
      expect(book.of(address)).toContain('@example.invalid');
      keep();
    }
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform === 'win32')(
    'is read by its owner alone, and leaves the folder it goes in as it is',
    () => {
      const beside = path.join(folder, 'work');
      mkdirSync(beside, { mode: 0o755 });
      const kept = path.join(beside, 'run-1.addresses');
      const { book, keep } = part(addressesFile(kept));
      book.of(HELD);
      keep();
      expect(statSync(kept).mode & 0o777).toBe(0o600);
      expect(statSync(beside).mode & 0o777).toBe(0o755);

      const own = path.join(folder, 'own', 'run-1.addresses');
      const made = part(addressesFile(own, { makeFolder: true }));
      made.book.of(HELD);
      made.keep();
      expect(statSync(path.dirname(own)).mode & 0o777).toBe(0o700);
    },
  );
});
