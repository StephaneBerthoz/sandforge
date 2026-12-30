import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../../test/cpuTime.js';
import { readOverTags, writtenOverTags } from './contactPointsOverTags.js';

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const NUMBER = /\+?\d(?:[ .()-]{0,2}\d){6,}/g;

const masked = (text: string, pattern: RegExp): string => writtenOverTags(text, pattern, () => '*');

describe('readOverTags', () => {
  it('reads what stands whole between two tags as the text writes it', () => {
    expect(readOverTags('Tel 06 12 34 56 78, 07 11 22 33 44', NUMBER)).toEqual([
      '06 12 34 56 78',
      '07 11 22 33 44',
    ]);
    expect(readOverTags('<p>zq@acme.example</p><p>ada@acme.example</p>', ADDRESS)).toEqual([
      'zq@acme.example',
      'ada@acme.example',
    ]);
    expect(readOverTags('rien', NUMBER)).toEqual([]);
  });

  it.each([
    ['<b>06 12</b> 34 56 78', '06 12 34 56 78'],
    ['06 1<i>2 34 5</i>6 78', '06 12 34 56 78'],
    ['+<b>33</b> 6 12 34 56 78', '+33 6 12 34 56 78'],
    ['06 12<!-- x --> 34 56 78', '06 12 34 56 78'],
  ])('reads one its tags cut without them: %s', (text, expected) => {
    expect(readOverTags(text, NUMBER)).toEqual([expected]);
  });

  it('reads an address its tags cut', () => {
    expect(readOverTags('Écrire à <b>zq</b>@acme.<i>example</i>', ADDRESS)).toEqual([
      'zq@acme.example',
    ]);
  });

  it('goes on over no tag that ends a line', () => {
    expect(readOverTags('<td>12 34</td><td>56 78 90</td>', NUMBER)).toEqual([]);
    expect(readOverTags('12 34<br>56 78 90', NUMBER)).toEqual([]);
  });

  it('keeps apart two that stand whole beside one another, and one from the label before it', () => {
    expect(readOverTags('<b>01 23 45 67 89</b> 06 12 34 56 78', NUMBER)).toEqual([
      '01 23 45 67 89',
      '06 12 34 56 78',
    ]);
    expect(readOverTags('<b>Ref 12</b>0612345678', NUMBER)).toEqual(['0612345678']);
    expect(readOverTags('<b>Contact</b>zq@acme.example', ADDRESS)).toEqual(['zq@acme.example']);
  });
});

describe('writtenOverTags', () => {
  it('writes what takes the place of one in its first part, and nothing in the others', () => {
    expect(masked('au <b>06 12</b> 34 <i>56 78</i>.', NUMBER)).toBe('au <b>*</b><i></i>.');
    expect(masked('<b>zq</b>@acme.<i>example</i>', ADDRESS)).toBe('<b>*</b><i></i>');
    expect(masked('Tel 06 12 34 56 78', NUMBER)).toBe('Tel *');
  });

  it('leaves to the byte what stays as it reads, and a text that holds none', () => {
    const text = 'au <b>06 12</b> 34 56 78 et <i>rien</i>';
    expect(writtenOverTags(text, NUMBER, (reads) => reads)).toBe(text);
    expect(masked('<b>Commande</b> 12 du <i>03</i>', NUMBER)).toBe(
      '<b>Commande</b> 12 du <i>03</i>',
    );
  });

  it('costs no more a number however many a text of a million characters holds', () => {
    const text = 'au <b>06 12</b> 34 56 78, '.repeat(40_000);
    const worked = cpuTimer();
    expect(masked(text, NUMBER)).toBe('au <b>*</b>, '.repeat(40_000));
    expect(worked()).toBeLessThan(6_000);
  });
});
