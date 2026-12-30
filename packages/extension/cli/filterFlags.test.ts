import { describe, expect, it } from 'vitest';
import { valueShown } from './filterFlags.js';

describe('valueShown', () => {
  it('repeats a filter with its object, its field and its operator, and not whom it names', () => {
    expect(valueShown('--where', "LastName = 'Quorvath'")).toBe("LastName = '…'");
    expect(valueShown('--where', "Contact=LastName = 'Quorvath'")).toBe("Contact=LastName = '…'");
    expect(valueShown('--where', "Contact:LastName = 'Quorvath'")).toBe("Contact:LastName = '…'");
    // Typed without its object, the first `=` is the condition's own.
    expect(valueShown('--filter', "LastName='Quorvath'")).toBe("LastName='…'");
    expect(valueShown('--fit-where', 'LastName=Quorvath')).toBe('LastName=…');
    expect(valueShown('--query', "SELECT Id FROM Contact WHERE LastName = 'Quorvath'")).toBe(
      "SELECT Id FROM Contact WHERE LastName = '…'",
    );
  });

  it('repeats a filter that names no one, an object alone, and the value of any other flag, as they were typed', () => {
    expect(valueShown('--where', 'Contact=Email != null')).toBe('Contact=Email != null');
    expect(valueShown('--where', 'Contact')).toBe('Contact');
    expect(valueShown('--fit-where', 'Not-An-Object=Email != null')).toBe(
      'Not-An-Object=Email != null',
    );
    expect(valueShown('--object', "Contact = 'x'")).toBe("Contact = 'x'");
    expect(valueShown('--where', '')).toBe('');
  });
});
