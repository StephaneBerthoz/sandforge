import { describe, it, expect } from 'vitest';
import {
  AddressBook,
  type AddressKept,
  addressesOf,
  addressWithin,
  asAddress,
  eachAddress,
  eachNumber,
  numbersOf,
  withinField,
} from './contactPointLists.js';

describe('addressesOf', () => {
  it.each([
    ['one address', 'jane@acme.com', ['jane@acme.com']],
    ['the list of an email', 'jane@acme.com; bob@acme.com', ['jane@acme.com', 'bob@acme.com']],
    ['a list with commas', 'jane@acme.com,bob@acme.com', ['jane@acme.com', 'bob@acme.com']],
    ['a list on several lines', 'jane@acme.com\r\nbob@acme.com', ['jane@acme.com', 'bob@acme.com']],
    ['a list with spaces alone', 'jane@acme.com bob@acme.com', ['jane@acme.com', 'bob@acme.com']],
    ['an address after a name', 'Jane Doe <jane@acme.com>', ['jane@acme.com']],
    [
      'a name with a comma in quotes',
      '"Doe, Jane" <jane@acme.com>; bob@acme.com',
      ['jane@acme.com', 'bob@acme.com'],
    ],
    ['a name with a comma as it is', 'Doe, Jane <jane@acme.com>', ['jane@acme.com']],
    ['an address given as the name too', '"jane@acme.com" <jane@acme.com>', ['jane@acme.com']],
    ['the same address twice', 'jane@acme.com; jane@acme.com', ['jane@acme.com', 'jane@acme.com']],
    [
      'an address among words',
      'Billing: jane@acme.com (Mondays), bob@acme.com.',
      ['jane@acme.com', 'bob@acme.com'],
    ],
    [
      'an apostrophe and an accent',
      "o'brien@acme.com; élodie@société.example",
      ["o'brien@acme.com", 'élodie@société.example'],
    ],
    ['two run together', 'jane@acme.com/bob@acme.com', ['jane@acme.com', 'bob@acme.com']],
    ['empty parts', '; jane@acme.com ;;', ['jane@acme.com']],
    ['a quote left open', '"Doe jane@acme.com; bob@acme.com', ['jane@acme.com', 'bob@acme.com']],
  ])('reads %s', (_, value, expected) => {
    expect(addressesOf(value)).toEqual(expected);
  });

  it.each(['', 'undisclosed-recipients:;', 'Yes', 'Weekly digest, 2 mails', 'a @ b', '@handle'])(
    'reads none in %j',
    (value) => {
      expect(addressesOf(value)).toEqual([]);
    },
  );
});

describe('eachAddress', () => {
  const made = (address: string): string => `made-${address.split('@')[0]}@example.invalid`;

  it('writes one address for each, without the names around them', () => {
    expect(eachAddress('"Doe, Jane" <jane@acme.com>,bob@acme.com', made)).toBe(
      'made-jane@example.invalid; made-bob@example.invalid',
    );
  });

  it('gives a value that holds no address whole', () => {
    expect(eachAddress(' undisclosed ', (value) => `[${value}]`)).toBe('[undisclosed]');
  });

  it('writes nothing where the method empties the field', () => {
    expect(eachAddress('jane@acme.com; bob@acme.com', () => '')).toBe('');
  });

  it.each([100, 150])('keeps %i recipients in the 4,000 characters of an email', (count) => {
    const list = Array.from({ length: count }, (_, i) => `p${i}@acme.com`).join('; ');
    const long = (address: string): string =>
      `mackenzie.hazelcombe.${address.split('@')[0]}@example.invalid`;

    const written = eachAddress(list, long, { maxLength: 4000 });

    const each = written.split('; ');
    expect(written.length).toBeLessThanOrEqual(4000);
    expect(new Set(each).size).toBe(count);
    for (const address of each) expect(address).toMatch(/^[a-z0-9.]+@example\.invalid$/);
    // The first ones keep the address their record was given.
    expect(each[0]).toBe(long('p0@acme.com'));
  });

  it('leaves the last ones out whole where the field takes no more, and cuts none', () => {
    const list = Array.from({ length: 12 }, (_, i) => `p${i}@acme.com`).join('; ');
    const long = (address: string): string => `someone.${made(address)}`;
    const written = eachAddress(list, long, { maxLength: 60 });
    expect(written).toMatch(/^[0-9a-f]{8}@example\.invalid; [0-9a-f]{8}@example\.invalid$/);
    expect(eachAddress(list, made, { maxLength: 10 })).toBe('');
  });

  it('counts what the run still adds to each', () => {
    const takes = (address: string): number =>
      address.length + (address.endsWith('.invalid') ? 0 : 8);
    const list = 'a@acme.com; b@acme.com';
    const long = (address: string): string => `someone.${address[0]}@example.com`;
    // 21 characters each, and 29 once made unreachable.
    expect(eachAddress(list, long, { maxLength: 60, takes })).toBe(
      'someone.a@example.com; someone.b@example.com',
    );
    expect(eachAddress(list, long, { maxLength: 59, takes })).toMatch(
      /^someone\.a@example\.com; [0-9a-f]{8}@example\.invalid$/,
    );
  });
});

describe('addressWithin', () => {
  const made = 'user-db0a401b@example.invalid';

  it('keeps an address its field holds, or whose field has no bound', () => {
    expect(addressWithin(made)).toBe(made);
    expect(addressWithin(made, 0)).toBe(made);
    expect(addressWithin(made, made.length)).toBe(made);
  });

  it.each([28, 24, 23, 20])('writes a shorter one, whole, in a field of %i characters', (most) => {
    const given = Array.from({ length: 200 }, (_, i) =>
      addressWithin(`user-${i}-db0a401b@example.invalid`, most),
    );
    for (const address of given) {
      expect(address).toMatch(/^[a-z0-9]{4,8}@example\.invalid$/);
      expect(address!.length).toBe(Math.min(most, 24));
    }
    expect(new Set(given).size).toBe(200);
    expect(addressWithin(made, most)).toBe(addressWithin(made, most));
  });

  it('writes none in a field too short for one', () => {
    expect(addressWithin(made, 19)).toBeUndefined();
    expect(addressWithin(made, 1)).toBeUndefined();
  });

  it('is what a list of one takes in a field shorter still', () => {
    expect(eachAddress('jo@b.example; al@b.example', () => made, { maxLength: 21 })).toMatch(
      /^[a-z0-9]{5}@example\.invalid$/,
    );
    expect(eachAddress('jo@b.example', () => made, { maxLength: 19 })).toBe('');
    // What the method writes there is no address: nothing to make shorter.
    expect(eachAddress('jo@b.example', () => 'a digest of the value', { maxLength: 20 })).toBe('');
  });
});

describe('withinField', () => {
  it('cuts a value at its end, never between the two halves of a character, and an address nowhere', () => {
    expect(withinField('12 rue des Lilas', 6)).toBe('12 rue');
    expect(withinField('12 rue 🏠🏠', 8)).toBe('12 rue ');
    expect(withinField('12 rue', 6)).toBe('12 rue');
    expect(withinField('12 rue')).toBe('12 rue');
    expect(withinField('user-db0a401b@example.invalid', 24)).toMatch(
      /^[0-9a-f]{8}@example\.invalid$/,
    );
    expect(withinField('user-db0a401b@example.invalid', 12)).toBe('');
  });
});

describe('asAddress', () => {
  it('keeps an address, makes one of any other value, and leaves an empty one', () => {
    expect(asAddress('jane@acme.com')).toBe('jane@acme.com');
    expect(asAddress('[REDACTED]')).toBe('REDACTED@example.invalid');
    expect(asAddress('****')).toBe('anonymized@example.invalid');
    expect(asAddress('')).toBe('');
  });
});

describe('the numbers of a value', () => {
  it.each([
    ['06 12 34 56 78 / 07 11 22 33 44', ['06 12 34 56 78', '07 11 22 33 44']],
    ['0612345678/0711223344', ['0612345678', '0711223344']],
    ['+33612345678 +33711223344', ['+33612345678', '+33711223344']],
    ['Jane 0612345678; Bob 0711223344', ['0612345678', '0711223344']],
    ['06/12/34/56/78', ['06/12/34/56/78']],
    ['ext. 4512', []],
    // Typed in the digits of another script, a number like any other.
    ['Layla ٠٥٠ ١٢٣ ٤٥٦٧ / ٠٥٥ ٧٦٥ ٤٣٢١', ['٠٥٠ ١٢٣ ٤٥٦٧', '٠٥٥ ٧٦٥ ٤٣٢١']],
    ['०९८७६ ५४३२१० / ०९८७६ ०१२३४५', ['०९८७६ ५४३२१०', '०९८७६ ०१२३४५']],
    ['٤٥١٢', []],
    [
      '０９０－１２３４－５６７８、０３ー１２３４ー５６７８',
      ['０９０－１２３４－５６７８', '０３ー１２３４ー５６７８'],
    ],
    ['＋８１　９０−１２３４−５６７８', ['＋８１　９０−１２３４−５６７８']],
  ])('reads those of %j', (value, expected) => {
    expect(numbersOf(value)).toEqual(expected);
  });

  it('writes one for each of several, whole ones, and says of one that it is no list', () => {
    const made = (number: string): string => `+3363998${number.slice(-4)}`;
    expect(eachNumber('0612345678 / 0711223344', made)).toBe('+33639985678; +33639983344');
    expect(eachNumber('0612345678 / 0711223344', made, { maxLength: 20 })).toBe('+33639985678');
    expect(eachNumber('0612345678', made)).toBeUndefined();
    expect(eachNumber('No calls', made)).toBeUndefined();
  });
});

describe('AddressBook', () => {
  it('gives an address the one its record was given, whatever its case and its ending', () => {
    const book = new AddressBook('key');
    expect(book.own('jane@acme.com', '003A', 'alex@example.com')).toBe('alex@example.com');
    for (const met of ['Jane@Acme.com ', 'jane@acme.com.invalid', 'jane@acme.com.test']) {
      expect(book.of(met), met).toBe('alex@example.com');
    }
    expect(book.known('bob@acme.com')).toBeUndefined();
  });

  it('gives the first record that turns out to have it the one drawn before, and no other', () => {
    const book = new AddressBook('key');
    const drawn = book.of('jane@acme.com');
    expect(drawn).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
    expect(book.own('jane@acme.com', '003A', 'alex@example.com')).toBe(drawn);
    expect(book.own('jane@acme.com', '003B', 'kai@example.com')).toBe('kai@example.com');
    // Asked again of the first, as a text that names it ahead of its turn asks.
    expect(book.own('jane@acme.com', '003A', 'alex@example.com')).toBe(drawn);
    expect(book.of('jane@acme.com')).toBe(drawn);
  });

  it('keeps two addresses of domains no mail goes to apart', () => {
    const book = new AddressBook('key');
    expect(book.of('jane@example.invalid')).not.toBe(book.of('jane@example.test'));
  });

  it('draws the same with the same key alone', () => {
    expect(new AddressBook('a').of('x@acme.com')).toBe(new AddressBook('a').of('X@acme.com'));
    expect(new AddressBook('a').of('x@acme.com')).not.toBe(new AddressBook('b').of('x@acme.com'));
  });

  describe('carried on by another part of the run', () => {
    /** A book, and what it told of itself. */
    const told = (key = 'key'): { book: AddressBook; kept: AddressKept[] } => {
      const kept: AddressKept[] = [];
      const book = new AddressBook(key);
      book.tell((one) => kept.push(one));
      return { book, kept };
    };

    it('gives an address what the part before gave it, its own record and any other place alike', () => {
      const { book, kept } = told();
      const met = book.of('jane@acme.com');
      book.own('bob@acme.com', '003B', 'kai@example.com');

      const next = new AddressBook('key');
      next.goOnFrom(kept);
      expect(next.known('Jane@Acme.com')).toBe(met);
      expect(next.own('jane@acme.com', '003A', 'alex@example.com')).toBe(met);
      expect(next.of('bob@acme.com')).toBe('kai@example.com');
      // Another record that shares it keeps its own; the same one takes what it is given now.
      expect(next.own('bob@acme.com', '003C', 'lou@example.com')).toBe('lou@example.com');
      expect(next.own('bob@acme.com', '003B', 'sam@example.com')).toBe('sam@example.com');
      expect(next.of('bob@acme.com')).toBe('sam@example.com');
    });

    it('goes on through a third part, whose first record the second one met', () => {
      const first = told();
      const met = first.book.of('jane@acme.com');
      const second = told();
      second.book.goOnFrom(first.kept);
      second.book.own('jane@acme.com', '003A', 'alex@example.com');

      const third = new AddressBook('key');
      third.goOnFrom([...first.kept, ...second.kept]);
      expect(third.own('jane@acme.com', '003B', 'kai@example.com')).toBe('kai@example.com');
      expect(third.own('jane@acme.com', '003A', 'alex@example.com')).toBe(met);
    });

    it('tells no address of the source and no record, and says nothing to a book of another key', () => {
      const { book, kept } = told();
      book.own('jane@acme.com', '003A', 'alex@example.com');
      expect(JSON.stringify(kept)).not.toMatch(/jane|acme|003A/i);

      const other = new AddressBook('another');
      other.goOnFrom(kept);
      expect(other.known('jane@acme.com')).toBeUndefined();
    });
  });
});
