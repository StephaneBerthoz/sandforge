import { describe, it, expect } from 'vitest';
import { resumeRefusalKeys, resumeRefusalWords } from './resume-refusals.js';

const HEAD = 'No resume carries on the last masking run of tpl-1 on UAT';

describe('resumeRefusalWords', () => {
  it('tells the reason and the way that is left, with what the reason names', () => {
    expect(
      resumeRefusalWords(
        `${HEAD}: its journal, /home/me/journals/a b.jsonl, does not read (line 12 is not JSON), ` +
          'so where it stopped is not known. The resume masked nothing; Apply masks every ' +
          'record of its objects again.',
      ),
    ).toEqual([
      {
        key: 'dataops.noResume.journalLine',
        params: { name: '/home/me/journals/a b.jsonl', at: 12 },
      },
      { key: 'dataops.noResume.applyAgain', params: {} },
    ]);
  });

  it('leaves out that a resume nobody asked for masked nothing', () => {
    expect(
      resumeRefusalWords(
        `${HEAD} while it goes on here: its end says where it stopped. The resume masked nothing.`,
      ),
    ).toEqual([{ key: 'dataops.noResume.writtenHere', params: {} }]);
  });

  it('tells the counts of a snapshot cut short apart from an error of its file', () => {
    const lost = (why: string): string =>
      `${HEAD}: its snapshot m1-snapshot no longer gives back the values of the records left to ` +
      `mask (${why}), and nothing could give them back once written over.`;
    expect(
      resumeRefusalWords(lost('its file holds 2 of the 1200 Contact record(s) it kept')),
    ).toEqual([
      {
        key: 'dataops.noResume.snapshotShort',
        params: { snapshotId: 'm1-snapshot', done: 2, of: 1200, apiName: 'Contact' },
      },
    ]);
    expect(resumeRefusalWords(lost('bad decrypt (code 1)'))).toEqual([
      {
        key: 'dataops.noResume.snapshotDamaged',
        params: { snapshotId: 'm1-snapshot', why: 'bad decrypt (code 1)' },
      },
    ]);
  });

  it('names the org a run or a set masked, and the one that answers now', () => {
    const now =
      'masked org 00D000000000001AAA, and UAT is org 00D000000000002AAA, a sandbox refreshed ' +
      'since, or another org under the same name. A resume would go on past records that hold ' +
      'their values here.';
    const orgs = { was: '00D000000000001AAA', now: '00D000000000002AAA' };
    expect(
      resumeRefusalWords(
        `${HEAD}: run m1 ${now} The resume masked nothing; Apply masks every record of its ` +
          'objects again.',
      ),
    ).toEqual([
      { key: 'dataops.noResume.otherOrg', params: { runId: 'm1', ...orgs } },
      { key: 'dataops.noResume.applyAgain', params: {} },
    ]);
    expect(
      resumeRefusalWords(
        `${HEAD}: set m1 ${now} The resume masked nothing: give the set up (Abandon), then ` +
          'Apply masks every record of its objects.',
      ),
    ).toEqual([{ key: 'dataops.noResume.otherOrgSet', params: { setId: 'm1', ...orgs } }]);
  });

  it('says nothing of a reason it does not know, whole or in part', () => {
    expect(resumeRefusalWords('Its slice 2 is gone.')).toBeUndefined();
    expect(
      resumeRefusalWords(
        `${HEAD} while it goes on here: its end says where it stopped. Something else was said.`,
      ),
    ).toBeUndefined();
  });

  it('names each of its keys once', () => {
    const keys = resumeRefusalKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('dataops.noResume.over');
    expect(keys.every((key) => key.startsWith('dataops.noResume.'))).toBe(true);
  });
});
