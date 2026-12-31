import { describe, expect, it } from 'vitest';

import {
  decliningIn,
  formsOf,
  isAttachedByAHyphen,
  isAWordInThisForm,
  isNamedAfterThem,
  isOfAFather,
  isOfPoland,
  itself,
  mayDecline,
  partsAttached,
  standTogether,
  type Declining,
} from './declinedNames.js';
import { plainLetters, withoutPoints } from './lettersFolded.js';

const fold = (word: string): string =>
  withoutPoints(
    plainLetters(
      word
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]+/g, ''),
      true,
    ),
  );

/** Whether two words are read as the two halves of a name in one role. */
function areRead(language: Declining, first: string, last: string, text: string): boolean {
  const [one = '', other = ''] = text.split(' ').map(fold);
  const formsAs = (word: string, name: string) =>
    [itself(word, language), ...formsOf(word, language)].filter((form) => form.name === fold(name));
  return formsAs(one, first).some((own) =>
    formsAs(other, last).some((theirs) => standTogether(own, theirs)),
  );
}

describe('the forms of a name', () => {
  it.each<[Declining, string, string, string]>([
    [
      'cyrillic',
      'Владимир',
      'Зуев',
      'Владимира Зуева|Владимиру Зуеву|Владимиром Зуевым|Владимире Зуеве',
    ],
    [
      'cyrillic',
      'Сергей',
      'Толстой',
      'Сергея Толстого|Сергею Толстому|Сергеем Толстым|Сергее Толстом',
    ],
    [
      'cyrillic',
      'Дмитрий',
      'Вишневский',
      'Дмитрия Вишневского|Дмитрию Вишневскому|Дмитрием Вишневским',
    ],
    [
      'cyrillic',
      'Игорь',
      'Шевченко',
      'Игоря Шевченко|Игорю Шевченко|Игорем Шевченко|Игоре Шевченко',
    ],
    ['cyrillic', 'Павел', 'Ильин', 'Павла Ильина|Павлу Ильину|Павлом Ильиным|Павле Ильине'],
    ['cyrillic', 'Лев', 'Кац', 'Льва Каца|Льву Кацу|Львом Кацем|Льве Каце'],
    ['cyrillic', 'Никита', 'Черных', 'Никиты Черных|Никите Черных|Никиту Черных|Никитой Черных'],
    ['cyrillic', 'Ольга', 'Зуева', 'Ольги Зуевой|Ольге Зуевой|Ольгу Зуеву|Ольгой Зуевой'],
    ['cyrillic', 'Мария', 'Кац', 'Марии Кац|Марию Кац|Марией Кац'],
    ['cyrillic', 'Любовь', 'Вишневская', 'Любови Вишневской|Любовью Вишневской|Любовь Вишневскую'],
    ['cyrillic', 'Андрій', 'Мельник', 'Андрія Мельника|Андрієві Мельникові|Андрієм Мельником'],
    ['cyrillic', 'Олена', 'Коваль', 'Олени Коваль|Олені Коваль|Олену Коваль|Оленою Коваль'],
    [
      'polish',
      'Łukasz',
      'Wiśniewski',
      'Łukasza Wiśniewskiego|Łukaszowi Wiśniewskiemu|Łukaszem Wiśniewskim',
    ],
    ['polish', 'Marek', 'Nowak', 'Marka Nowaka|Markowi Nowakowi|Markiem Nowakiem'],
    ['polish', 'Paweł', 'Zieliński', 'Pawła Zielińskiego|Pawłowi Zielińskiemu|Pawłem Zielińskim'],
    ['polish', 'Jerzy', 'Kowal', 'Jerzego Kowala|Jerzemu Kowalowi|Jerzym Kowalem'],
    ['polish', 'Robert', 'Sikora', 'Roberta Sikory|Robercie Sikorze'],
    ['polish', 'Anna', 'Kowalska', 'Anny Kowalskiej|Annie Kowalskiej|Annę Kowalską|Anną Kowalską'],
    ['polish', 'Monika', 'Nowak', 'Moniki Nowak|Monice Nowak|Monikę Nowak'],
    ['polish', 'Maria', 'Mazur', 'Marii Mazur|Marię Mazur'],
    ['greek', 'Νίκος', 'Παπαδόπουλος', 'Νίκου Παπαδόπουλου|Νίκο Παπαδόπουλο|Νίκο Παπαδόπουλε'],
    ['greek', 'Γιάννης', 'Παπαδάκης', 'Γιάννη Παπαδάκη'],
    ['greek', 'Μαρία', 'Παπαδοπούλου', 'Μαρίας Παπαδοπούλου'],
  ])('of %s, %s %s, are read in every role', (language, first, last, texts) => {
    for (const text of texts.split('|')) {
      expect(areRead(language, first, last, text), text).toBe(true);
    }
  });

  it.each<[Declining, string, string, string]>([
    ['cyrillic', 'Владимир', 'Зуев', 'Владимир Зуеву'],
    ['cyrillic', 'Владимир', 'Зуев', 'Владимиру Зуевым'],
    ['cyrillic', 'Владимир', 'Кац', 'Владимира Кац'],
    ['polish', 'Marek', 'Nowak', 'Marka Nowakiem'],
    ['polish', 'Robert', 'Nowak', 'Roberta Nowak'],
    ['greek', 'Νίκος', 'Παπαδόπουλος', 'Νίκος Παπαδόπουλου'],
  ])('of %s, %s %s, are not in two roles: %s', (language, first, last, text) => {
    expect(areRead(language, first, last, text)).toBe(false);
  });

  it('are none of a word too short to keep a name once its ending is off', () => {
    expect(formsOf('яна', 'cyrillic')).toEqual([]);
    expect(formsOf('jana', 'polish').map(({ name }) => name)).toEqual(['jan']);
  });

  it('are given again for a word read already', () => {
    expect(formsOf('зуева', 'cyrillic')).toBe(formsOf('зуева', 'cyrillic'));
  });
});

describe('the language of a text', () => {
  it('is told by its letters, and Polish without its accents by its words', () => {
    expect(decliningIn('Письмо')).toBe('cyrillic');
    expect(decliningIn('Κύριε')).toBe('greek');
    expect(decliningIn('zadzwonić')).toBe('polish');
    expect(decliningIn('Umowa dla Marka Nowaka')).toBe('polish');
    expect(decliningIn('Umowa dla Marka Nowaka', false)).toBeUndefined();
    expect(decliningIn('Rozmowa z klientem')).toBe('polish');
    for (const text of [
      'Das war nie da',
      'A pan and a lid',
      'Call Paula Martina',
      'Rappeler Zoé à midi',
      'Señora Peña',
      '田中',
    ]) {
      expect(decliningIn(text), text).toBeUndefined();
      expect(mayDecline(text), text).toBe(false);
    }
  });

  it('is asked of a run that holds someone of Poland', () => {
    for (const last of [
      'Wiśniewski',
      'Kowalska',
      'Sienkiewicz',
      'Zając',
      'Nowak',
      'MAZUR',
      'Wojcik',
    ]) {
      expect(isOfPoland(last), last).toBe(true);
    }
    for (const last of ['Martin', 'Lindqvist', 'Franck', 'Hahn', '']) {
      expect(isOfPoland(last), last).toBe(false);
    }
    expect(isOfPoland('Hahn', 'Grzegorz')).toBe(true);
    expect(isOfPoland('Hahn', 'Robert')).toBe(false);
  });
});

describe('what says no one, or their father', () => {
  it('is a street, a word in that form, a patronymic', () => {
    expect(isNamedAfterThem('Адрес: ул. ')).toBe(true);
    expect(isNamedAfterThem('przy ul. A. ')).toBe(true);
    expect(isNamedAfterThem('Письмо от ')).toBe(false);
    expect(['надежды', 'marka'].every(isAWordInThisForm)).toBe(true);
    expect(isAWordInThisForm('владимира')).toBe(false);
    expect(['ивановича', 'ильичу', 'ивановной', 'сергеевны'].map(fold).every(isOfAFather)).toBe(
      true,
    );
    expect(['зуева', 'завтра'].some(isOfAFather)).toBe(false);
  });
});

describe('partsAttached', () => {
  const isOfAName = (word: string): boolean =>
    ['יעל', 'כהן', 'محمد', 'الخطيب', 'رن'].includes(word);
  const read = (piece: string) => partsAttached(piece, fold, isOfAName);

  it.each([
    ['ליעל', 'ל', 'יעל', true],
    ['וליעל', 'ול', 'יעל', true],
    ['הכהן', 'ה', 'כהן', false],
    ['שיעל', 'ש', 'יעל', false],
    ['לְיָעֵל', 'לְ', 'יעל', true],
    ['لمحمد', 'ل', 'محمد', true],
    ['ولمحمد', 'ول', 'محمد', true],
    ['للخطيب', 'ل', 'الخطيب', true],
    ['والخطيب', 'و', 'الخطيب', true],
    ['كمحمد', 'ك', 'محمد', false],
  ])('reads %s as what is joined to a name, and the name', (piece, prefix, name, isSure) => {
    expect(read(piece)).toEqual({ prefix, name, isSure });
  });

  it('reads no other word, nor one of another script', () => {
    for (const piece of ['לכתוב', 'למה', 'לי', 'لماذا', 'Lyael', 'Зуеву']) {
      expect(read(piece), piece).toBeUndefined();
    }
    expect(['ל', 'וה'].every(isAttachedByAHyphen)).toBe(true);
    expect(['בן', 'x'].some(isAttachedByAHyphen)).toBe(false);
  });
});
