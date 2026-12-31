import { describe, expect, it } from 'vitest';

import { machineIdsIn } from './machineIdsInText.js';
import { cpuTimer } from '../../test/cpuTime.js';

const read = (text: string): string[] => [
  ...new Set(machineIdsIn(text).map(([start, end]) => text.slice(start, end))),
];

describe('machineIdsIn', () => {
  it.each([
    ['id 550e8400-e29b-41d4-a716-446655440000.', '550e8400-e29b-41d4-a716-446655440000'],
    ['{550E8400-E29B-41D4-A716-446655440000}', '550E8400-E29B-41D4-A716-446655440000'],
    ['12345678-1234-4123-8123-123456789012', '12345678-1234-4123-8123-123456789012'],
    ['trace 4bf92f35-77b3-0612345678', '4bf92f35-77b3-0612345678'],
    ['Error ID: 1717171717-123456 (-1234567890)', '1717171717-123456 (-1234567890)'],
    ['(1717171717-123456 (-1234567890))', '1717171717-123456 (-1234567890)'],
    ['Error ID: 1717171717-123456 (1234567890)', '1717171717-123456 (1234567890)'],
    ['Erreur 1717171717-123456', '1717171717-123456'],
  ])('reads the one of %s', (text, id) => {
    expect(read(text)).toEqual([id]);
  });

  it('reads none in a phone, whatever its groups', () => {
    for (const text of [
      '0612345678-12 (-0123456)',
      '212-555-0123',
      '1212-555-0123',
      'Call 2125550123-12 (5551234)',
      'Jane-0612-345678',
      '4111-1111-1111-1111',
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['1', '1-', '1234-', 'ab12-', '12345678-1234-', '12345-12 (', 'error ']) {
      const spent = cpuTimer();
      machineIdsIn(text.repeat(131_072 / text.length));
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});
