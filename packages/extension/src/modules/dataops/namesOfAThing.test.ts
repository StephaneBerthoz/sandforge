import { describe, expect, it } from 'vitest';

import { saysAThing } from './namesOfAThing.js';

/** What a name says, its first word before the space and the others after it. */
const says = (name: string): ReturnType<typeof saysAThing> => {
  const [first, ...others] = name.toLowerCase().split(' ');
  return saysAThing([first!], others);
};

describe('a first and a last name that name no one', () => {
  it.each([
    'Help Desk',
    'Purchase Order',
    'Duty Manager',
    'Do Not Use',
    'Meeting Room 2',
    'Bill To',
    'General Manager',
    'Bureau d Etudes',
    'Chef de Chantier',
    'Ne Pas Utiliser',
    'Kunden Service',
    'Nicht Verwenden',
    'Sala Reuniones',
    'Ufficio Acquisti',
    'San Marino',
    'New York',
    'Integration User',
  ])('are a thing: %s', (name) => {
    expect(says(name)).toBe('thing');
  });

  it.each(['Green Field', 'White Fox', 'Virginia Beach', 'Sydney Australia', 'Grand Moulin'])(
    'are two words that may be someone: %s',
    (name) => {
      expect(says(name)).toBe('words');
    },
  );

  it.each([
    'Rose Price',
    'Will Office',
    'Julie Compta',
    'Cruz Torres',
    'Costa Santos',
    'Klein Petit',
    'Wolf Keller',
    'Modeste Petit',
    'London England',
    'Robert Kesselring',
    'J Order',
    'An Le',
    'Van Long',
    'Help Kesselring',
  ])('are read as someone: %s', (name) => {
    expect(says(name)).toBeUndefined();
  });
});
