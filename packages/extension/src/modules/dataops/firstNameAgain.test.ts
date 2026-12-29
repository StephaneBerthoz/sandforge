import { describe, expect, it } from 'vitest';
import { mayNameThem, namesNoOther, namesThemAgain } from './firstNameAgain.js';
import { namesThemAlone } from './firstNameAlone.js';

type Reading = (text: string, start: number, end: number) => boolean;

/** What a reading says of the first name where it stands in the text. */
const read =
  (reading: Reading) =>
  (text: string, first: string): boolean => {
    const start = text.toLowerCase().indexOf(first.toLowerCase());
    expect(start, `${first} in ${text}`).toBeGreaterThanOrEqual(0);
    return reading(text, start, start + first.length);
  };
const again = read(namesThemAgain);
const may = read(mayNameThem);
const noOther = read(namesNoOther);

describe('namesThemAgain', () => {
  it.each([
    ['Close the rémi file', 'rémi'],
    ['Close the rose file', 'rose'],
    ['Close the hope file', 'hope'],
    ['Close the Hope file', 'Hope'],
    ['colis de claire', 'claire'],
    ['clément préfère le mail', 'clément'],
    ['rappeler nancy', 'nancy'],
    ['france préfère le mail', 'france'],
    ['Rémi of accounting', 'Rémi'],
  ])('follows them on a record about them: %s', (text, first) => {
    expect(again(text, first)).toBe(true);
  });

  it.each([
    ['Livraison à Nancy', 'Nancy'],
    ['livraison à nancy', 'nancy'],
    ['livré en france demain', 'france'],
    ['elle se marie demain', 'marie'],
    ['il est marié', 'marié'],
    ['anne-marie', 'marie'],
    ['sainte-claire', 'claire'],
    ['rue pierre', 'pierre'],
    ["Don't forget", 'Don'],
  ])('leaves a town, a saint, a street and another word: %s', (text, first) => {
    expect(again(text, first)).toBe(false);
  });
});

describe('namesNoOther', () => {
  it.each([
    ['Close the rémi file', 'rémi'],
    ['rappeler rose demain', 'rose'],
    ['vu avec paris', 'paris'],
    ['mark called', 'mark'],
    ['Rémi agrees', 'Rémi'],
    ['Call Marie Monday', 'Marie'],
  ])('follows them on a record about someone else: %s', (text, first) => {
    expect(noOther(text, first)).toBe(true);
  });

  it.each([
    ['Livraison à paris lundi', 'paris'],
    ['livré en france demain', 'france'],
    ['close the rose file', 'rose'],
    ['colis de claire', 'claire'],
    ['call mark as done', 'mark'],
    ['Marie Laforet lamp', 'Marie'],
  ])('leaves there a word, a town and someone else: %s', (text, first) => {
    expect(noOther(text, first)).toBe(false);
  });
});

describe('mayNameThem', () => {
  it.each([
    ['Livraison à Nancy', 'Nancy'],
    ['livraison à nancy', 'nancy'],
    ['Rose is late', 'Rose'],
    ['Invoice for Max', 'Max'],
    ['saw rémi yesterday', 'rémi'],
    ['the marie file', 'marie'],
    ['the hope file', 'hope'],
    ['the Hope file', 'Hope'],
    ['colis de claire', 'claire'],
    ['clément préfère le mail', 'clément'],
    ['call hope tomorrow', 'hope'],
    ['mark called about the bill', 'mark'],
    ['Mark of accounting', 'Mark'],
  ])('takes what may be someone, where nothing beside it says so: %s', (text, first) => {
    expect(namesThemAlone(text, text.indexOf(first), text.indexOf(first) + first.length)).toBe(
      false,
    );
    expect(may(text, first)).toBe(true);
  });

  it('takes what names its person for sure', () => {
    expect(may('Rappeler Marie demain', 'Marie')).toBe(true);
  });

  it.each([
    ['Dean of Students', 'Dean'],
    ['Will call back', 'Will'],
    ['she will call back', 'will'],
    ['call mark as done', 'mark'],
    ['12 Victoria Street', 'Victoria'],
    ['Place Victor Hugo', 'Victor'],
    ['Thomas Cook trip', 'Thomas'],
    ['Saint-Pierre office', 'Pierre'],
    ['Vu Jean-Marie', 'Marie'],
    ['Due May 5', 'May'],
    ['the rose garden', 'rose'],
    ['the dean called', 'dean'],
    ['Thanks, will call back', 'will'],
    ['we hope to hear from you', 'hope'],
    ['livré en france demain', 'france'],
    ["Don't forget", 'Don'],
  ])('leaves what is no one’s, whoever reads it: %s', (text, first) => {
    expect(may(text, first)).toBe(false);
  });
});
