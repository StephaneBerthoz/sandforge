import { describe, expect, it } from 'vitest';

import { initialBeside, initialsOf, namesJoinedTo, type PartBeside } from './lastNameParts.js';

/** A text with the parts beside a last name written over, the name itself as it is. */
function written(text: string, parts: readonly PartBeside[]): string {
  let all = text;
  for (const { start, end, replacement } of [...parts].sort((a, b) => b.start - a.start)) {
    all = all.slice(0, start) + replacement + all.slice(end);
  }
  return all;
}

const NAME = 'Lindqvist';
const at = (text: string): [start: number, end: number] => {
  const start = text.toLowerCase().indexOf(NAME.toLowerCase());
  return [start, start + NAME.length];
};

describe('initialsOf', () => {
  it('is the first letter of a first name, and of what is written for it', () => {
    expect(initialsOf('jean', 'Rory')).toBe('jr');
    expect(initialsOf('Élodie', null)).toBe('e ');
    expect(initialsOf('jean', '')).toBe('j ');
    expect(initialsOf(undefined, 'Rory')).toBe('');
    expect(initialsOf('3', 'Rory')).toBe('');
  });
});

describe('initialBeside', () => {
  const read = (text: string, initials = 'jr'): string => {
    const part = initialBeside(text, ...at(text), initials);
    return written(text, part ? [part] : []);
  };

  it.each([
    ['vu J. Lindqvist', 'vu R. Lindqvist'],
    ['vu J.Lindqvist', 'vu R.Lindqvist'],
    ['j. lindqvist', 'r. lindqvist'],
    ['Mr J Lindqvist', 'Mr R Lindqvist'],
    ['J.-P. Lindqvist', 'R. Lindqvist'],
    ['J.P. Lindqvist', 'R. Lindqvist'],
    ['LINDQVIST J.', 'LINDQVIST R.'],
    ['Lindqvist, J.', 'Lindqvist, R.'],
    ['Lindqvist J, Lyon', 'Lindqvist R, Lyon'],
  ])('writes the initial of the name they are given: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it('takes it away where nothing is written for the first name', () => {
    expect(read('vu J. Lindqvist hier', 'j ')).toBe('vu Lindqvist hier');
    expect(read('Lindqvist, J. hier', 'j ')).toBe('Lindqvist hier');
  });

  it('reads each of the first names of one person', () => {
    expect(read('E. Lindqvist', 'jrea')).toBe('A. Lindqvist');
  });

  it.each([
    'K. Lindqvist',
    'vu Lindqvist',
    'Obj. Lindqvist',
    'l’J. Lindqvist',
    'le j lindqvist',
    'Lindqvist Jeudi',
    'Lindqvist J5',
  ])('leaves what is no initial of theirs: %s', (text) => {
    expect(read(text)).toBe(text);
  });

  it('reads "M." as Mr, but after another civility, and "A" as a word', () => {
    expect(read('M. Lindqvist', 'mr')).toBe('M. Lindqvist');
    expect(read('Dr M. Lindqvist', 'mr')).toBe('Dr R. Lindqvist');
    expect(read('A Lindqvist order', 'ar')).toBe('A Lindqvist order');
    expect(read('A. Lindqvist order', 'ar')).toBe('R. Lindqvist order');
    expect(read('J. Lindqvist', '')).toBe('J. Lindqvist');
  });
});

describe('namesJoinedTo', () => {
  const read = (text: string): string => written(text, namesJoinedTo(text, ...at(text)));

  it.each([
    ['Lindqvist-Berg signe', 'Lindqvist-[REDACTED] signe'],
    ['vu Berg-Lindqvist', 'vu [REDACTED]-Lindqvist'],
    ['Projet Orion-Lindqvist', 'Projet [REDACTED]-Lindqvist'],
    ['lindqvist-berg', 'lindqvist-[REDACTED]'],
    ['Lindqvist-dupont', 'Lindqvist-[REDACTED]'],
    ['Lindqvist-de-Berg', 'Lindqvist-[REDACTED]'],
    ['Anne-Berg-Lindqvist-Petit', '[REDACTED]-Lindqvist-[REDACTED]'],
    ['Lindqvist-Berg-Akte', 'Lindqvist-[REDACTED]-Akte'],
    ['LINDQVIST-BERG', 'LINDQVIST-[REDACTED]'],
    ['LINDQVIST-Wu', 'LINDQVIST-[REDACTED]'],
  ])('writes the token for the other half of a name: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each([
    ['Mme Lindqvist-Berg signe', 'Mme Lindqvist signe'],
    ['vu M. Berg-Lindqvist', 'vu M. Lindqvist'],
    ['Mme Lindqvist-BERG', 'Mme Lindqvist'],
    ['Lindqvist-van der Berg signe', 'Lindqvist signe'],
    ['Mme Lindqvist-Berg-Akte', 'Mme Lindqvist-Akte'],
  ])('takes it without a trace where it is surely one: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it('takes it so where its caller knows it for one', () => {
    const text = 'Astrid Lindqvist-Berg';
    expect(written(text, namesJoinedTo(text, ...at(text), true))).toBe('Astrid Lindqvist');
  });

  it.each([
    ...['Lindqvist-Vertrag', 'dossier-lindqvist', 'suivi-Lindqvist', 'Lindqvist-led review'],
    ...['Lindqvist-Team', 'Ex-Lindqvist', 'Lindqvist-san', 'Lindqvist - Berg', 'Lindqvist-'],
    ...['Lindqvist-la suite', 'Lindqvist', 'Mme Lindqvist-Dossier'],
    // A code, a reference, a file by its date.
    ...['SKU-LINDQVIST-4417', 'INC-LINDQVIST-2024', 'Lindqvist-2024', 'Lindqvist-Extension-2'],
    ...['Lindqvist-Berg-2024', 'X9-Berg-Lindqvist', 'Berg_7-Lindqvist'],
    // Letters that stand for a service, a tool, a size.
    ...['SAV-Lindqvist', 'SAV-LINDQVIST', 'Lindqvist-CRM', 'XYZ-Lindqvist', 'Lindqvist-XL'],
    // What a sales or a support team names by its client.
    ...['Lindqvist-Renewal 2026', 'Lindqvist-Upgrade', 'Upsell-Lindqvist', 'LINDQVIST-POC'],
    ...['Lindqvist-Renouvellement', 'Résiliation-Lindqvist', 'Lindqvist-Prolongation'],
    ...[
      'Lindqvist-Verlängerung',
      'Lindqvist-Kündigung',
      'Lindqvist-Renovación',
      'Oferta-Lindqvist',
    ],
    ...[
      'Lindqvist-Renovação',
      'Lindqvist-Proposta',
      'Lindqvist-Integration',
      'Lindqvist-Expansion',
    ],
  ])('leaves what a hyphen joins and is no name: %s', (text) => {
    expect(read(text)).toBe(text);
  });
});
