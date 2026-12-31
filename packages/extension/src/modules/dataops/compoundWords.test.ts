import { describe, expect, it } from 'vitest';
import { saysJoined } from './compoundWords.js';
import { folded } from './firstNameAlone.js';

const says = (text: string) => {
  const [first = '', joined = ''] = text.split(' ');
  const [last = '', end = ''] = joined.split('-');
  return saysJoined(folded(last), [first, last], end);
};

describe('saysJoined', () => {
  it.each([
    'Marie Dupont-Hahn',
    'marie dupont-hahn',
    'MARIE DUPONT-HAHN',
    'will müller-dupont',
    'Grant Long-Smith',
    'Will Short-Hahn',
    'Marc Petit-Jean',
    'Grace Park-Hill',
  ])('reads another name: %s', (text) => expect(says(text)).toBe('name'));

  it.each([
    'grant long-term',
    'bill long-distance',
    'will short-circuit',
    'will best-match',
    'mark short-dated',
    'hope long-term',
    'Will double-check',
    'pierre blanc-cassé',
    'marc petit-déjeuner',
  ])('reads a word of the sentence: %s', (text) => expect(says(text)).toBe('words'));

  it('goes by the last name where it comes first, "petit marc-de-café"', () => {
    expect(saysJoined('petit', ['petit', 'marc'], 'de')).toBe('words');
    expect(saysJoined('dupont', ['dupont', 'marie'], 'claire')).toBe('name');
    expect(saysJoined('de la tour', ['Marc', 'Tour'], 'Hahn')).toBe('name');
  });

  it.each([
    'Grant Long-Term',
    'GRANT LONG-TERM',
    'Will Double-Check',
    'Will Best-Practice',
    'GRANT LONG-SMITH',
    'grant long-smith',
    'Rose Hall-way',
  ])('reads either: %s', (text) => expect(says(text)).toBe('doubt'));
});
