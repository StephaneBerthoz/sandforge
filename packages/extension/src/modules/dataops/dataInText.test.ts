import { describe, expect, it } from 'vitest';

import {
  asBareNumbers,
  bareNumbersIn,
  isOfADrawing,
  machineNumberAt,
  provesItself,
} from './dataInText.js';
import { cpuTimer } from '../../test/cpuTime.js';

const bare = (text: string): string[] =>
  bareNumbersIn(text).map(([start, end]) => text.slice(start, end));

describe('bareNumbersIn', () => {
  it('finds the values of a JSON body that are numbers with no quotes', () => {
    expect(bare('{"id":7004512345,"rate": 0.5, "at":-1.5E+10}')).toEqual([
      '7004512345',
      '0.5',
      '1.5E+10',
    ]);
    expect(bare('{"ids":[7004512345, 12],\n"n": 3\n}')).toEqual(['7004512345', '12', '3']);
    expect(bare("{'id': 7004512345}")).toEqual(['7004512345']);
    expect(bare(String.raw`{\"id\":7004512345}`)).toEqual(['7004512345']);
  });

  it('finds none in a sentence, in quotes, nor one JSON would not write', () => {
    for (const text of [
      'id: 7004512345',
      '{"id":"7004512345"}',
      '"Tel": 0612345678',
      '"Tel": 06 12 34 56 78',
      '"Order": 4500-123456',
      '"The office": 12 people',
    ]) {
      expect(bare(text), text).toEqual([]);
    }
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['"a":1,', '"a":[1,', '"', '"a', '"a":', '"":[1 ']) {
      const spent = cpuTimer();
      bareNumbersIn(text.repeat(131_072 / text.length));
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});

describe('asBareNumbers', () => {
  const text = '{"ssn":219456789,"tel":612345678} 0612345678';
  const at = (written: string, replacement: string) => ({
    start: text.indexOf(written),
    end: text.indexOf(written) + written.length,
    replacement,
  });

  it('writes a number over a value with no quotes, and any other change as it is', () => {
    const changes = [
      at('219456789', '[SSN]'),
      at('12345678}', '+33639981234'),
      at('0612345678', '+33639981234'),
    ];
    expect(asBareNumbers(text, changes)).toEqual([
      at('219456789', '0'),
      at('612345678', '33639981234'),
      at('0612345678', '+33639981234'),
    ]);
    expect(asBareNumbers('219456789', changes)).toBe(changes);
  });
});

describe('provesItself', () => {
  it('holds of a card and of a social security number with its key alone', () => {
    expect(provesItself('4111111111111111')).toBe(true);
    expect(provesItself('185057800608491')).toBe(true);
    expect(provesItself('1767225600000')).toBe(false);
    expect(provesItself('7004512345')).toBe(false);
  });
});

describe('machineNumberAt', () => {
  const read = (text: string, before = ''): string | undefined => {
    const end = machineNumberAt(before + text, before.length, before);
    return end === undefined ? undefined : (before + text).slice(before.length, end);
  };

  it.each([
    ['1767225600', 'Token issued at '],
    ['1767225600', '{"expires":"'],
    ['1767225600', 'last_seen='],
    ['1767225600000', ''],
    ['1760123456789', 'timestamp '],
    ['1760123456789', '{"createdAt":"'],
    ['1760123456789', 'created_at: '],
    ['1767225600123456', '"ts":"'],
    ['2147024891', 'HRESULT: -'],
    ['2147217900', 'error -'],
    ['2147942405', 'Error code '],
    ['2147024891', 'returned -'],
    ['2147024891', 'failed: 0x80070005 (-'],
    ['2147942405', "Code d'erreur : "],
    ['2147942405', 'errno '],
    ['1234567890', 'SQLCODE = -'],
    ['7004512345', '{"orderId":"'],
    ['7004512345', 'order_id='],
  ])('reads %s after "%s"', (number, before) => {
    expect(read(number, before)).toBe(number);
  });

  it.each([
    ['1850578006084', ''],
    ['1512345678', 'Appeler '],
    ['1512345678', ''],
    ['1512345678', 'R\u00fcckruf angelegt, created '],
    ['1512345678', 'Reach him at '],
    ['2125550147', 'Customer returned '],
    ['33612345678', 'Erreur '],
    ['2125550147', 'Exception: '],
    ['2125550147', 'Contact: -'],
    ['33612345678', 'SMS error: -'],
    ['33612345678', 'errno '],
    ['185057800608491', 'Error code '],
    ['1234567890', '(-'],
    ['0612345678', 'Error '],
    ['7004512345', '{"value":"'],
    ['4111111111111111', '{"orderId":"'],
    ['2125550123', 'Jane - '],
    ['1767-22560000', ''],
  ])('reads none in %s after "%s"', (number, before) => {
    expect(read(number, before)).toBeUndefined();
  });
});

describe('machineNumberAt, of a line of a log', () => {
  it('reads the time it starts with before the level of its message', () => {
    const line = '1767225600 INFO main started';
    expect(machineNumberAt(line, 0, '')).toBe(10);
    expect(machineNumberAt('1512345678 Ingrid', 0, '')).toBeUndefined();
  });
});

describe('isOfADrawing', () => {
  it('holds of the figures of a drawing, and of no word', () => {
    expect(isOfADrawing('viewBox', '0 0 1200 1200')).toBe(true);
    expect(isOfADrawing('d', 'M10 10 L1200.5 1200.5 C 1 2 3 4 5 6z')).toBe(true);
    expect(isOfADrawing('transform', 'translate(12.5 1200) rotate(45)')).toBe(true);
    expect(isOfADrawing('d', 'Astrid 0612345678')).toBe(false);
    expect(isOfADrawing('title', '06 12 34 56 78')).toBe(false);
    expect(isOfADrawing('value', '0612345678')).toBe(false);
  });
});
