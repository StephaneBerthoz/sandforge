import { describe, expect, it } from 'vitest';
import { firstNamesBeside } from './firstNameBeside.js';

/** The first names beside "Lindqvist" in a text. */
const beside = (text: string): string[] => {
  const start = text.indexOf('Lindqvist');
  return firstNamesBeside(text, start, start + 'Lindqvist'.length).map(([from, to]) =>
    text.slice(from, to),
  );
};

describe('firstNamesBeside', () => {
  it.each([
    ['Tor Lindqvist called', 'Tor'],
    ['vu Karl-Erik Lindqvist', 'Karl-Erik'],
    ['with Torvald Lindqvist', 'Torvald'],
    ['Lindqvist Tor', 'Tor'],
    ['Lindqvist, Tor', 'Tor'],
    ["Lindqvist, Tor's file", 'Tor'],
    ['Rose Lindqvist called', 'Rose'],
    ['Mr Tor Lindqvist', 'Tor'],
    ['vu Tor K. Lindqvist', 'Tor'],
  ])('finds the one of "%s"', (text, first) => {
    expect(beside(text)).toEqual([first]);
  });

  it.each([
    ...['Mme Lindqvist', 'Dossier Lindqvist', 'le Groupe Lindqvist', 'pour Projet Lindqvist'],
    ...['Will Lindqvist call?', 'April Lindqvist report', 'tor Lindqvist', 'with SAV Lindqvist'],
    ...['Unknown Lindqvist', 'mit Vertrag Lindqvist', 'Tor\nLindqvist', 'Tor. Lindqvist'],
    ...['Lindqvist Will call', 'Lindqvist May 5', 'Lindqvist, Nancy', 'Lindqvist, Paul Durand'],
    ...['Lindqvist, Rose and Paul', 'Mme Lindqvist, Tor rappelle', 'Lindqvist called', 'Lindqvist'],
  ])('finds none in "%s"', (text) => {
    expect(beside(text)).toEqual([]);
  });
});
