import { describe, expect, it } from 'vitest';
import { isAWordToo, isSomeoneThere, saysThere } from './besideAWordName.js';

/** What the first name says where it stands last in the text. */
function says(text: string, first: string): string {
  const start = text.toLowerCase().lastIndexOf(first.toLowerCase());
  expect(start, `${first} in ${text}`).toBeGreaterThanOrEqual(0);
  return saysThere(text, start, start + first.length);
}

/** First names that are a word as well, one or more of each kind. */
const OF_EACH_KIND = (
  'Hope Mark Will Grant Bill Drew Sue Chase Max Rich Frank Faith Grace Rose Pierre Marine Luz Ernst ' +
  'Claire Clara Clément Aimé Désiré Art Star Penny Olive Victoire Ida Franco Joy Kit Dean Angel'
).split(' ');

describe('saysThere', () => {
  it.each([
    'close the * file',
    'parcel of *',
    'waiting on *',
    '* prefers mail',
    '* is late',
    '* agrees',
    "*'s order",
    'ask * to call',
    'call * 10:30',
    '*: 06 12 34 56 78',
    'colis de *',
    'dossier *',
    '* préfère le mail',
    '* a besoin d’un devis',
    'chez *',
    'puis * rappelle',
    'demandé à *',
    'colis de *, merci',
  ])('says the person where nothing beside it says the word: %s', (frame) => {
    const lost = OF_EACH_KIND.flatMap((first) =>
      [first, first.toLowerCase()].filter(
        (name) => says(frame.replace('*', name), name) !== 'person',
      ),
    );
    expect(lost).toEqual([]);
  });

  it.each([
    ['Will', 'The order will ship Monday'],
    ['Will', 'the heater will power on'],
    ['Will', 'Thanks. Will call back'],
    ['Will', 'we will'],
    ['May', 'it may be late'],
    ['May', 'due in may'],
    ['May', '5 may'],
    ['Hope', 'hope this helps'],
    ['Hope', 'we hope so'],
    ['Hope', 'Hi, hope you are well'],
    ['Hope', 'no hope left'],
    ['Mark', 'please mark it'],
    ['Mark', 'then mark the case'],
    ['Mark', 'call mark as done'],
    ['Mark', 'to mark the anniversary'],
    ['Mark', 'a question mark'],
    ['Grant', 'The grant request is pending'],
    ['Bill', 'the bill is late'],
    ['Drew', 'he drew up the plan'],
    ['Sue', 'we will sue'],
    ['Max', 'max amount 3000'],
    ['Max', '10 users max'],
    ['Max', 'max. 10'],
    ['Rich', 'rich text field'],
    ['Frank', 'frank discussion'],
    ['Frank', 'to be frank'],
    ['Faith', 'in good faith'],
    ['Grace', 'grace period'],
    ['Pierre', 'mur en pierre'],
    ['Pierre', 'la pierre'],
    ['Pierre', 'pierre de taille'],
    ['Marine', 'bleu marine'],
    ['Rose', 'papier rose'],
    ['Rose', 'the rose garden'],
    ['Luz', 'la factura de luz'],
    ['Ernst', 'Das ist ernst gemeint'],
    ['Claire', 'La situation est claire'],
    ['Claire', 'une réponse claire'],
    ['Clara', 'la respuesta es clara'],
    ['Aime', 'il aime le produit'],
    ['Miles', '20 miles away'],
    ['June', 'by june'],
    ['June', 'june 5'],
    ['Avril', 'début avril'],
    ['Summer', 'this summer'],
    ['Page', 'see page 3'],
    ['Case', 'the case'],
    ['Franco', 'franco de port'],
    ['Ida', 'billete de ida'],
  ])('says the word where the sentence plainly does: %s, %s', (first, text) => {
    expect(says(text, first)).toBe('word');
  });

  it.each([
    ['Elle', 'elle rappelle'],
    ['Cash', 'pay by cash'],
    ['Case', 'case is late'],
    ['June', 'close the june file'],
    ['Grant', 'grant access'],
    ['Mark', 'vu mark the 5th'],
    ['Will', 'call will back'],
    ['Max', 'max weight 82 kg'],
    ['Prudence', 'à manipuler avec prudence'],
    ['Aimé', 'elle a aimé le produit'],
    ['Claire', 'simple et claire'],
    ['Pierre', 'la pierre a appelé'],
    ['Hope', 'Hi hope you are well'],
    ['Rose', 'livré a rose'],
  ])('says either where the sentence may say both: %s, %s', (first, text) => {
    expect(says(text, first)).toBe('either');
  });

  it('says the person of a name that is no word', () => {
    expect(says('the rémi file', 'rémi')).toBe('person');
    expect(says('close the ben file', 'ben')).toBe('person');
  });

  it('reads a question, and what presents someone, as theirs', () => {
    expect(says('is max there?', 'max')).toBe('person');
    expect(says('est claire là ?', 'claire')).toBe('person');
    expect(says('c’est claire', 'claire')).toBe('person');
    expect(says('this is frank', 'frank')).toBe('person');
    expect(says('the delay is long', 'long')).toBe('word');
  });
});

describe('isAWordToo', () => {
  it('knows the words of each kind, and no name that is only one', () => {
    expect(['hope', 'claire', 'pierre', 'june', 'elle', 'franco'].every(isAWordToo)).toBe(true);
    expect(['remi', 'ben', 'sam', 'marie', 'dupont'].some(isAWordToo)).toBe(false);
  });
});

describe('isSomeoneThere', () => {
  const there = (text: string, first: string): boolean =>
    isSomeoneThere(text, text.indexOf(first), text.indexOf(first) + first.length);

  it('takes who is called, met, or does something', () => {
    expect(there('rappeler rose demain', 'rose')).toBe(true);
    expect(there('vu avec france', 'france')).toBe(true);
    expect(there('nancy called', 'nancy')).toBe(true);
    expect(there('claire a préféré le bleu', 'claire')).toBe(true);
    expect(there('case prefers mail', 'case')).toBe(true);
  });

  it('takes no place nor thing', () => {
    expect(there('livraison à paris', 'paris')).toBe(false);
    expect(there('livré avec france', 'france')).toBe(false);
    expect(there('close the rose file', 'rose')).toBe(false);
  });
});
