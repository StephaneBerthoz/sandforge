import { describe, expect, it } from 'vitest';

import { cpuTimer } from '../../test/cpuTime.js';
import { WordsAsWritten, withoutAccents } from './wordsAsWritten.js';

/** Every stretch of a text a value is found in, as the text writes it. */
const foundIn = (value: string, text: string): string[] =>
  [...new WordsAsWritten(value).in(text)].map(({ index, found }) => {
    expect(text.slice(index, index + found.length)).toBe(found);
    return found;
  });

describe('WordsAsWritten', () => {
  it('finds a name of two words with a space or a hyphen, its accents or none, in any case', () => {
    for (const value of ['Jean-Pierre', 'Jean Pierre', 'JEAN PIERRE', 'jean - pierre']) {
      expect(
        foundIn(value, 'Jean Pierre, Jean-Pierre, JEAN PIERRE, jean-pierre and Jean  -  Pierre'),
        value,
      ).toEqual(['Jean Pierre', 'Jean-Pierre', 'JEAN PIERRE', 'jean-pierre', 'Jean  -  Pierre']);
    }
    expect(foundIn('Zoé-Hélène', 'ZOE HELENE, Zoe-Hélene, zoe helene')).toEqual([
      'ZOE HELENE',
      'Zoe-Hélene',
      'zoe helene',
    ]);
    expect(foundIn('Lefèvre du Plessis', 'Dossier LEFEVRE-DU-PLESSIS')).toEqual([
      'LEFEVRE-DU-PLESSIS',
    ]);
    // Accents apart from their letters, as a Mac's file name or a paste writes them.
    expect(foundIn('Zoé-Hélène', 'Zoé Hélène'.normalize('NFD'))).toEqual([
      'Zoé Hélène'.normalize('NFD'),
    ]);
  });

  it('never finds one of the words alone, nor the name within another', () => {
    for (const text of [
      'Jean called',
      'Pierre called',
      'Jean, Pierre et Paul',
      'Jean et Pierre',
      'Jean/Pierre',
      'Jeanpierre',
      'Jean Pierrette',
      'Grandjean Pierre',
    ]) {
      expect(foundIn('Jean-Pierre', text), text).toEqual([]);
    }
  });

  it('finds a single word without its accent under a capital alone, a word of the language in lower case', () => {
    expect(foundIn('Lefèvre', 'LEFEVRE, Lefevre, lefèvre')).toEqual([
      'LEFEVRE',
      'Lefevre',
      'lefèvre',
    ]);
    expect(foundIn('Côté', 'la cote, à côté, de ce cote')).toEqual(['côté']);
    expect(foundIn('Rosé', 'a rose garden')).toEqual([]);
    expect(foundIn('Rosé', 'ROSE called')).toEqual(['ROSE']);
    expect(foundIn('Martin', 'martin')).toEqual(['martin']);
  });

  it('never finds a single word under accents its field does not hold, another word of the language', () => {
    for (const [value, text] of [
      ['Côté', "Voyage en Côte d'Ivoire"],
      ['Côté', "Livraison Côte d'Azur"],
      ['Côté', '12 rue Côte-des-Neiges'],
      ['CÔTÉ', 'LA CÔTE'],
      ['Rose', 'Rosé 2019, 12 bottles'],
      ['Rose', 'ROSÉ 2019'],
      ['Pate', 'Pâté en croûte'],
      ['Strauss', 'Strauß'],
    ]) {
      expect(foundIn(value, text), text).toEqual([]);
    }
    expect(foundIn('Côté', "COTE, Cote, CÔTÉ, Côté, côté et Côté d'abord")).toEqual([
      'COTE',
      'Cote',
      'CÔTÉ',
      'Côté',
      'côté',
      'Côté',
    ]);
    // Its accents apart from their letters are its own.
    expect(foundIn('Côté', 'Côté'.normalize('NFD'))).toEqual(['Côté'.normalize('NFD')]);
    expect(foundIn('Côté'.normalize('NFD'), 'Côté, Côte')).toEqual(['Côté']);
  });

  it('reads letters written as two, strokes and apostrophes either way', () => {
    expect(foundIn('Œuvrard', 'OEUVRARD')).toEqual(['OEUVRARD']);
    expect(foundIn('Strauß', 'Strauss, STRAUSS')).toEqual(['Strauss', 'STRAUSS']);
    expect(foundIn('Bjørn Łuka', 'BJORN LUKA')).toEqual(['BJORN LUKA']);
    expect(foundIn("O'Brien", 'O’BRIEN')).toEqual(['O’BRIEN']);
    expect(foundIn('José', 'Jose')).toEqual(['Jose']);
  });

  it('keeps digits, their hyphens and their spaces as they are, and every other sign', () => {
    expect(foundIn('1234-567', '1234 567, 1234-567')).toEqual(['1234-567']);
    expect(foundIn('12 rue de l’Église', '12 RUE DE L’EGLISE')).toEqual(['12 RUE DE L’EGLISE']);
    expect(foundIn('12 rue Haute', '12-rue Haute, 12\nrue\nHaute')).toEqual(['12\nrue\nHaute']);
    expect(foundIn('A.B (C)', 'AxB (C), a.b (c)')).toEqual(['a.b (c)']);
    expect(foundIn('東京', '東京 本社')).toEqual(['東京']);
    expect(foundIn('', 'anything')).toEqual([]);
  });

  it('says from its first word whether a text may hold it', () => {
    const name = new WordsAsWritten('Élodie-Anne');
    expect(name.mayStandIn(withoutAccents('ELODIE ANNE'))).toBe(true);
    expect(name.mayStandIn(withoutAccents('Anne'))).toBe(false);
    expect(new WordsAsWritten('').mayStandIn('anything')).toBe(false);
  });

  it('reads a long text in time', () => {
    const text = `${'Élodie appelle le client demain. '.repeat(20_000)}JEAN PIERRE`;
    const worked = cpuTimer();
    expect(foundIn('Jean-Pierre', text)).toEqual(['JEAN PIERRE']);
    expect(withoutAccents(text).endsWith('jean pierre')).toBe(true);
    expect(worked()).toBeLessThan(3_000);
  });
});
