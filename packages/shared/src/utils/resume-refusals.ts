/**
 * Why no resume carries on the last masking run of a template, told by what
 * the extension says of it, for the panel to say it in its own language.
 *
 * The extension writes the reason in English, for the command line too. Each
 * is recognized here word for word, so one changed where it is written is
 * changed here with it: `resumeRefusalWords.test.ts`, in the extension, reads both.
 */

import { countOf, NUMBERS, wording, wordsIn, type Wording } from './wordings.js';

/** What a refusal of a run of whole objects begins with: the panel names neither its template nor its org. */
const HEAD = 'No resume carries on the last masking run of {{_}} on {{_}}';

const REFUSALS: readonly Wording[] = [
  wording(
    'dataops.noResume.journalOther',
    `${HEAD}: its journal, {{name}}, does not read (it is the journal of another org or ` +
      'template), so where it stopped is not known.',
  ),
  wording(
    'dataops.noResume.journalFirstLine',
    `${HEAD}: its journal, {{name}}, does not read (its first line is no head), so where it ` +
      'stopped is not known.',
  ),
  wording(
    'dataops.noResume.journalLine',
    `${HEAD}: its journal, {{name}}, does not read (line {{at}} is [not JSON|no call of a ` +
      'masking run]), so where it stopped is not known.',
  ),
  wording(
    'dataops.noResume.journalUnopened',
    `${HEAD} yet: its journal, {{name}}, could not be opened ({{why}}), and says where it ` +
      'stopped. It is left as it is: close what holds it, or give yourself the right to read ' +
      'it, and resume again.',
  ),
  wording(
    'dataops.noResume.journalNotRead',
    `${HEAD}: its journal was not read ({{why}}), so where it stopped is not known.`,
  ),
  wording(
    'dataops.noResume.journalCut',
    `${HEAD}: run {{runId}} gave its journal up on an error as it went, and {{name}} stops ` +
      'short of where it got, so where it stopped is not known.',
  ),
  wording(
    'dataops.noResume.settledUnread',
    `${HEAD}: what this machine kept of the last run that said where it got does not read, so ` +
      'its journal, {{name}}, cannot be told for where the org stands, and is left as it is.',
  ),
  wording(
    'dataops.noResume.journalOverlapped',
    `${HEAD}: its journal, {{name}}, is of run {{runId}}, which began before run {{spoke}} said ` +
      'where it got and whose place run {{_}} did not take, so neither says where the org ' +
      'stands; the journal is left as it is.',
  ),
  wording(
    'dataops.noResume.writtenHere',
    `${HEAD} while it goes on here: its end says where it stopped.`,
  ),
  wording(
    'dataops.noResume.writtenElsewhere',
    `${HEAD} while it goes on: run {{runId}} is still written by process {{pid}}, alive. Its ` +
      'end says where it stopped, or its journal once that process is gone.',
  ),
  wording(
    'dataops.noResume.notKept',
    `${HEAD} yet: where run {{runId}} stopped, read from its journal, could not be kept ` +
      '({{why}}). Its journal stays, and the next resume reads it again.',
  ),
  wording(
    'dataops.noResume.markUnread',
    `${HEAD}: what this machine noted as a run of it began writing does not read, so where it ` +
      'stopped is not known.',
  ),
  wording(
    'dataops.noResume.markUnreadWhy',
    `${HEAD}: what this machine noted as a run of it began writing does not read ({{why}}), so ` +
      'where it stopped is not known.',
  ),
  wording(
    'dataops.noResume.markAlive',
    `${HEAD} while it goes on: run {{runId}} began writing at {{startedAt}}, in process ` +
      '{{pid}}, alive. Its end says where it stopped.',
  ),
  wording(
    'dataops.noResume.markStoppedNoJournal',
    `${HEAD}: run {{runId}} began writing at {{startedAt}} and stopped without saying where it ` +
      'got, keeping no journal, and a resume of where a run before it stopped would mask ' +
      'again what it masked.',
  ),
  wording(
    'dataops.noResume.markStopped',
    `${HEAD}: run {{runId}} began writing at {{startedAt}} and stopped without saying where it ` +
      'got, and no journal of it says where, and a resume of where a run before it stopped ' +
      'would mask again what it masked.',
  ),
  wording(
    'dataops.noResume.snapshotGone',
    `${HEAD}: its snapshot {{snapshotId}}, which held the values of the records left to mask, ` +
      'is no longer kept, and nothing could give them back once written over.',
  ),
  wording(
    'dataops.noResume.snapshotUnsaid',
    `${HEAD}: the version that ran it did not say whether it kept the values first, and no ` +
      'snapshot {{snapshotId}} is kept here. If one was taken and deleted since, nothing could ' +
      'give back the values of the records left to mask once written over.',
  ),
  wording(
    'dataops.noResume.snapshotEmpty',
    `${HEAD}: its snapshot {{snapshotId}} no longer gives back the values of the records left ` +
      'to mask (its file holds none of the {{of}} {{apiName}} record(s) it kept), and nothing ' +
      'could give them back once written over.',
  ),
  wording(
    'dataops.noResume.snapshotShort',
    `${HEAD}: its snapshot {{snapshotId}} no longer gives back the values of the records left ` +
      'to mask (its file holds {{done}} of the {{of}} {{apiName}} record(s) it kept), and ' +
      'nothing could give them back once written over.',
  ),
  wording(
    'dataops.noResume.snapshotDamaged',
    `${HEAD}: its snapshot {{snapshotId}} no longer gives back the values of the records left ` +
      'to mask ({{why}}), and nothing could give them back once written over.',
  ),
  wording(
    'dataops.noResume.personAccountsUnseen',
    `${HEAD}: it masks the person accounts of Account too, which the org does not show this ` +
      'user now. Give the user access to Account back, then resume again.',
  ),
  // Of a sandbox refreshed since, or a name another org took.
  wording(
    'dataops.noResume.otherOrgSet',
    `${HEAD}: set {{setId}} masked org {{was}}, and {{_}} is org {{now}}, a sandbox refreshed ` +
      'since, or another org under the same name. A resume would go on past records that hold ' +
      'their values here. The resume masked nothing: give the set up (Abandon), then Apply ' +
      'masks every record of its objects.',
  ),
  wording(
    'dataops.noResume.otherOrg',
    `${HEAD}: run {{runId}} masked org {{was}}, and {{_}} is org {{now}}, a sandbox refreshed ` +
      'since, or another org under the same name. A resume would go on past records that hold ' +
      'their values here.',
  ),
  // Of a run in slices: the key its slices were masked with, or one's backup.
  wording(
    'dataops.noResume.sliceKeyLost',
    'The key set {{_}} was masked with is not kept where this run reads it: masked with ' +
      'another, the same address would get another digest and the same record another person. ' +
      'Give the set up (Abandon); Restore lists the set and puts its values back if its values ' +
      'are wanted back, and a new run masks again. Nothing was masked.',
  ),
  ...(
    [
      ['dataops.noResume.sliceEmpty', 'its file holds none of the {{of}} {{_}} record(s) it kept'],
      [
        'dataops.noResume.sliceShort',
        'its file holds {{done}} of the {{of}} {{_}} record(s) it kept',
      ],
      ['dataops.noResume.sliceDamaged', '{{why}}'],
    ] as const
  ).map(([key, why]) =>
    wording(
      key,
      `Snapshot {{snapshotId}} no longer gives back what it kept of slice {{at}} of {{apiName}} ` +
        `(${why}), and nothing could give those values back once written over: the run stopped ` +
        'before it wrote more of that slice, and a resume would stop there too. Give the set up ' +
        '(Abandon), which masks nothing more and keeps its slices to restore, then run it ' +
        'again: a new run goes over every record, each slice backed up first.',
    ),
  ),
  wording(
    'dataops.noResume.over',
    'There is nothing to resume: the run has finished since, another run of this template has ' +
      'stopped since, its rules have changed, or the slices it masked expired. {{_}} masks ' +
      'every record of its objects.',
  ),
  // What the reasons end on: the way that is left, or that nothing was done, which the panel does not say.
  wording(
    'dataops.noResume.applyAgain',
    'The resume masked nothing; {{_}} masks every record of its objects again.',
  ),
  wording([], 'The resume masked nothing.'),
];

/** One sentence of a refusal: the key of its words, and what they hold, its counts as numbers. */
export interface ResumeRefusalWords {
  key: string;
  params: Record<string, string | number>;
}

/**
 * Why no resume carries a run on, for a panel to say it in its own language.
 *
 * @param text - The refusal as the extension wrote it.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function resumeRefusalWords(text: string): ResumeRefusalWords[] | undefined {
  return wordsIn(text, REFUSALS)?.map(({ key, params }) => ({
    key,
    params: Object.fromEntries(
      Object.entries(params).map(([name, value]) => [
        name,
        NUMBERS.has(name) ? countOf(String(value)) : String(value),
      ]),
    ),
  }));
}

/** The keys the panel must hold words under: what a refusal of a resume may be said by. */
export function resumeRefusalKeys(): string[] {
  return [...new Set(REFUSALS.flatMap(({ keys }) => keys))].sort();
}
