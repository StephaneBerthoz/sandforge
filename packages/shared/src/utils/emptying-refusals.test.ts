import { describe, expect, it } from 'vitest';
import { emptyingRefusalWordings, emptyingRefusalWords } from './emptying-refusals.js';

describe('emptyingRefusalWords', () => {
  it('tells a refusal by its key, with what it names, and what was not done', () => {
    expect(
      emptyingRefusalWords(
        "The emptying's Bulk API jobs take about 1,200 batches, and Acme UAT has 300 left today. " +
          'Empty fewer records, or tomorrow. Nothing was deleted.',
      ),
    ).toEqual([
      {
        key: 'dataopsEmpty.refused.bulkBatches',
        params: { number: '1,200', name: 'Acme UAT', max: '300' },
      },
      { key: 'dataopsEmpty.refused.nothingDeleted', params: {} },
    ]);
  });

  it('tells the people at work, how many and when, with the way that is left', () => {
    expect(
      emptyingRefusalWords(
        'At least 3 people the simulation did not name other than the user SandForge deletes as ' +
          'changed records of these objects in Acme UAT in the last hour, the last at ' +
          '2026-10-05T10:20:30.000Z: their work would be lost with the emptying. Empty once they ' +
          'have stopped, or tick the box that lets their work be lost, to empty all the same. ' +
          'Nothing was deleted.',
      )?.map(({ key }) => key),
    ).toEqual([
      'dataopsEmpty.refused.peopleAtLeast',
      'dataopsEmpty.refused.peopleUnnamed',
      'dataopsEmpty.refused.peopleLast',
      'dataopsEmpty.refused.peopleWay',
      'dataopsEmpty.refused.nothingDeleted',
    ]);
  });

  it('tells each change since the simulation, a reason in the words of the org', () => {
    expect(
      emptyingRefusalWords(
        'Acme UAT changed since the simulation, beyond what was confirmed: the emptying would ' +
          'now empty Case too; Lead could not be counted again (QUERY_TIMEOUT: too long; try later). Simulate ' +
          'the emptying again. Nothing was deleted.',
      )?.[0],
    ).toEqual({
      key: 'dataopsEmpty.refused.changed',
      params: {
        name: 'Acme UAT',
        changes: [
          { key: 'dataopsEmpty.refused.changedAdded', params: { apiName: 'Case' } },
          {
            key: 'dataopsEmpty.refused.changedUncounted',
            params: { apiName: 'Lead', why: 'QUERY_TIMEOUT: too long; try later' },
          },
        ],
      },
    });
  });

  it('says nothing of a refusal it does not know, whole or in part', () => {
    expect(emptyingRefusalWords('The org said no.')).toBe(undefined);
    expect(emptyingRefusalWords('e-1 was undone already. Something else was said.')).toBe(
      undefined,
    );
  });

  it('holds each sentence once', () => {
    const said = emptyingRefusalWordings().map((each) => each.said);
    expect(new Set(said).size).toBe(said.length);
  });
});
