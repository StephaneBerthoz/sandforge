import { describe, expect, it } from 'vitest';
import { refusalWords } from './refusal-words.js';

/** The keys a page words `text` by, in order. */
const keysOf = (text: string): string[] | undefined =>
  refusalWords(text)?.map(({ key }) => key.replace('refusals.draw.', ''));

/** What ends every refusal made before a count. */
const NOTHING =
  'Nothing was written, and no root was counted or read: the requests sent before the draw were discovery’s and the target’s.';

describe('the refusals of a draw', () => {
  it('are told sentence by sentence, as the command line writes their ways out and as the page does', () => {
    const under =
      'Every record of Contact comes under the Account it cannot be written without (AccountId): it has no root, and takes no filter on its roots.';
    for (const way of [
      'Filter the roots of Account instead: --fit-where "Account=Id IN (SELECT AccountId FROM Contact WHERE …)".',
      'Filter the roots of Account instead, under Which roots: Id IN (SELECT AccountId FROM Contact WHERE …).',
    ]) {
      expect(keysOf(`${under} ${way} ${NOTHING}`)).toEqual([
        'under',
        'filterParent',
        'nothingCounted',
      ]);
      expect(refusalWords(way)?.[0].params).toEqual({
        apiName: 'Account',
        filter: 'Id IN (SELECT AccountId FROM Contact WHERE …)',
      });
    }
    for (const where of ['--exclude-object', 'left out on Review']) {
      expect(
        keysOf(
          `Task is left out of the run (${where}), and has no root to draw: take it out of one option or the other. ${NOTHING}`,
        ),
      ).toEqual(['leftOut', 'nothingCounted']);
    }
  });

  it('say the objects drawn, the first dozen of a longer list, or that there is none', () => {
    const said = 'The objects whose roots are drawn are';
    expect(keysOf(`${said} Account, Lead.`)).toEqual(['drawn']);
    expect(refusalWords(`${said} Account, Lead and 3 more.`)).toEqual([
      { key: 'refusals.draw.drawnMore', params: { apiNames: 'Account, Lead', number: '3' } },
    ]);
    expect(keysOf(`${said} none.`)).toEqual(['drawnNone']);
  });

  it('keep the words of an org that refused a count, however many lines they take, and what is said after them', () => {
    const why =
      "INVALID_FIELD: \nSELECT COUNT() FROM Account WHERE Nope__c = 'x'\n^\nERROR at Row:1:Column:35. No such column 'Nope__c' on entity 'Account'.";
    const words = refusalWords(
      `The source refused to count the roots of Account in the draw: ${why} Nothing was written, and the counts sent 3 request(s) of the source. ` +
        'The source reads the condition of its roots (under Which roots) as it is written: its fields are those of the object, and with the filter it holds two semi-joins at most, none in parentheses an OR is part of.',
    );
    expect(words?.map(({ key }) => key)).toEqual([
      'refusals.draw.countRefused',
      'refusals.draw.requests',
      'refusals.draw.wayWhere',
    ]);
    expect(words?.[0].params).toMatchObject({ apiName: 'Account', why, number: '3' });
  });

  it('say what left no root: each bound of the window, each filter, and the roots the source holds outside them', () => {
    const chosen = (text: string) =>
      refusalWords(`No object has a root in the draw: ${text}.`)?.[0].params.chosen;
    const from = '2025-01-01T00:00:00Z';
    const to = '2025-07-01T00:00:00Z';
    expect(chosen(`roots made from ${from} to before ${to}`)).toEqual([
      { key: 'refusals.draw.madeBetween', params: { windowFrom: from, windowTo: to } },
    ]);
    expect(chosen(`roots last modified in the last 7 days, from ${from}`)).toEqual([
      { key: 'refusals.draw.modifiedLastDays', params: { count: 7, windowFrom: from } },
    ]);
    expect(chosen(`roots made from ${from}`)).toEqual([
      { key: 'refusals.draw.madeFrom', params: { windowFrom: from } },
    ]);
    expect(
      chosen(`roots last modified to before ${to}; Account where Rating = 'Hot' and Site != null`),
    ).toEqual([
      { key: 'refusals.draw.modifiedTo', params: { windowTo: to } },
      {
        key: 'refusals.draw.filtered',
        params: { apiName: 'Account', filter: "Rating = 'Hot' and Site != null" },
      },
    ]);
    expect(
      refusalWords('The source holds roots outside them: Account 150, Task at most 2150.')?.[0]
        .params.outside,
    ).toEqual([
      { key: 'refusals.draw.outsideOf', params: { apiName: 'Account', number: '150' } },
      { key: 'refusals.draw.outsideMost', params: { apiName: 'Task', number: '2150' } },
    ]);
  });
});
