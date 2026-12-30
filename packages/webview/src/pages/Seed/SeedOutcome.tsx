import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { SeedExecutionResult, SeedObjectResult } from '@sandforge/shared';
import { seedObjectRecords } from '@sandforge/shared';
import { RecordErrorGroups } from '../../components/ui/RecordErrorGroups';
import { formatNumber } from '../../utils/formatters';
import { unansweredSentence } from '../../utils/unansweredRun';
import {
  SeedObjectBadge,
  seedObjectsOf,
  SeedWrittenByThePlatformLine,
  wasSkipped,
} from './SeedObjectBadge';
import { hasNotes, SeedObjectNotes } from './SeedObjectNotes';
import { refusalsOf } from './SeedRunStop';

/** What a seed's result calls a template it refused whole, nothing written, among its objects. */
const REFUSED_TEMPLATE = 'validation';

/** What an entry of a seed's results is of: its object, or the template the run refused. */
function namedOf(t: TFunction, { objectApiName }: SeedObjectResult): string {
  return objectApiName === REFUSED_TEMPLATE ? t('seed.results.theTemplate') : objectApiName;
}

/** What the sentence of a seed's results is told. */
export interface SeedOutcomeSentenceInput {
  /** A cancel stopped the run before its end. */
  stopped: boolean;
  /** The records it created. */
  created: number;
  /** The records the org refused. */
  failed: number;
  /** The records it set out to create ({@link seedPlannedOf}). */
  planned: number;
  /**
   * `planned` counts the records of the objects it read alone, a clone's: one
   * a stop cut knows no more of what it had left to read.
   */
  plannedAsRead?: boolean;
  /** The org never answered a call of the run: it may hold records none of these counts. */
  unanswered?: boolean;
  /** The org it wrote to, as the user knows it; empty when the page does not know it. */
  org: string;
}

/**
 * The seed's results, in one sentence: what it created and where, and how
 * many records failed. "Of" only when it created fewer than it set out to,
 * so a seed that created all it sent does not read short, and one that
 * skipped an object, or that a stop cut, does, though no record failed.
 */
export function seedOutcomeSentence(
  t: TFunction,
  {
    stopped,
    created,
    failed,
    planned,
    plannedAsRead = false,
    unanswered,
    org,
  }: SeedOutcomeSentenceInput,
): string {
  const where = org || t('seed.results.outcome.theOrg');
  const count = { count: created, formatted: formatNumber(created), org: where };
  const ofAll = {
    count: planned,
    created: formatNumber(created),
    total: formatNumber(planned),
    org: where,
  };
  const short = created < planned;
  const counted =
    created === 0
      ? t(stopped ? 'seed.results.outcome.stoppedNothing' : 'seed.results.outcome.nothing', {
          org: where,
        })
      : stopped
        ? !short
          ? t('seed.results.outcome.stopped', count)
          : plannedAsRead
            ? t('seed.results.outcome.stoppedOfRead', { ...count, total: ofAll.total })
            : t('seed.results.outcome.stoppedOf', ofAll)
        : short
          ? t('seed.results.outcome.createdOf', ofAll)
          : t('seed.results.outcome.created', count);
  const said = created === 0 && unanswered ? unansweredSentence(t, stopped, where) : counted;
  return failed > 0
    ? `${said} ${t('seed.results.outcome.failed', { count: failed, formatted: formatNumber(failed) })}`
    : said;
}

/**
 * The records a seed set out to create. Of an object it wrote, those it sent:
 * the count of a relation's children is the most it takes, and a contact role
 * linked to the one the platform wrote is none the seed creates. Of an object
 * it skipped or never reached, and of each of a seed a cancel stopped, its
 * count; nothing of an optional object the org did not take, which leaves the
 * seed a success. The sentence and what a screen reader hears both say it.
 */
export function seedPlannedOf(
  objects: ReadonlyArray<{ objectApiName: string; recordCount: number }>,
  result: Pick<
    SeedExecutionResult,
    'objectResults' | 'totalRecordsCreated' | 'totalRecordsFailed' | 'cancelled'
  >,
): number {
  const results = new Map(result.objectResults.map((object) => [object.objectApiName, object]));
  const planned = seedObjectRecords(objects).reduce((sum, { objectApiName, recordCount }) => {
    const reached = results.get(objectApiName);
    if (reached?.optional === true) return sum;
    return !reached || result.cancelled === true || wasSkipped(reached)
      ? sum + recordCount
      : sum + reached.recordsCreated + reached.recordsFailed;
  }, 0);
  return Math.max(planned, result.totalRecordsCreated + result.totalRecordsFailed);
}

/**
 * What the org refused of a seed, object by object, each grouped by reason
 * with what it means and what to do: right under the sentence, where the
 * cards drew them after every object's. The reason its file stopped the run
 * is none of them (`refusalsOf`).
 */
export const SeedRefusals: React.FC<{
  results: readonly SeedObjectResult[];
  /** The records a stop kept from it, by object. */
  notSent?: SeedExecutionResult['notSent'];
  stoppedByFile?: string;
}> = ({ results, notSent, stoppedByFile }) => {
  const { t } = useTranslation();
  const refused = seedObjectsOf(results, notSent)
    .map((object) => ({ ...object, errors: refusalsOf(object.result, stoppedByFile) }))
    .filter(({ errors }) => errors.length > 0);
  if (refused.length === 0) return null;
  return (
    <div className="flex flex-col gap-3" data-testid="seed-result-refusals">
      {refused.map(({ result, notSent: kept, errors }) => (
        <div
          key={result.objectApiName}
          className="flex flex-col gap-1 rounded-sm border border-status-error/30 px-3 py-2"
        >
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono text-(--sf-text-primary)">{namedOf(t, result)}</span>
            <SeedObjectBadge result={result} notSent={kept} />
          </div>
          <RecordErrorGroups
            objectApiName={result.objectApiName}
            errors={errors}
            skips={result.skipped}
            recordsFailed={result.recordsFailed}
            module="seed"
            testIdPrefix="seed-result"
          />
        </div>
      ))}
    </div>
  );
};

/** The test ids of the lines under an object's row. */
export interface SeedObjectsTableTestIds {
  table: string;
  notes: (objectApiName: string) => string;
  writtenByThePlatform: (objectApiName: string) => string;
}

/** Whether an object's row opens on lines of its own: how it was written, which is no error. */
function hasLines(result: SeedObjectResult): boolean {
  return hasNotes(result) || result.writtenByThePlatform !== undefined || !!result.aiFallback;
}

/**
 * A seed's objects in one compact table: each its name and its count, and
 * under it, for an object that has some, how it was written — the roles the
 * platform wrote, the notes of the run, the fields that got a generated
 * sentence. Its refusals are said above, with the sentence. One card each
 * took seven cards of about 60 pixels to say "25/25" seven times.
 */
export const SeedObjectsTable: React.FC<{
  results: readonly SeedObjectResult[];
  /** The records a stop kept from it, by object: each row counts out of all it was to create. */
  notSent?: SeedExecutionResult['notSent'];
  testIds: SeedObjectsTableTestIds;
}> = ({ results, notSent, testIds }) => {
  const { t } = useTranslation();
  return (
    <div className="overflow-x-auto rounded-sm border border-(--sf-border)">
      <table className="w-full text-xs" data-testid={testIds.table}>
        <thead>
          <tr className="border-b border-(--sf-border) text-left text-(--sf-text-secondary)">
            <th className="px-3 py-1.5 font-medium">{t('common.object')}</th>
            <th className="px-3 py-1.5 font-medium">{t('common.records')}</th>
          </tr>
        </thead>
        <tbody>
          {seedObjectsOf(results, notSent).map(({ result, notSent: kept }) => (
            <React.Fragment key={result.objectApiName}>
              <tr
                className="border-b border-(--sf-border) last:border-b-0"
                data-testid={`${testIds.table}-row`}
              >
                <td className="px-3 py-1.5 font-mono text-(--sf-text-primary)">
                  {namedOf(t, result)}
                </td>
                <td className="px-3 py-1.5">
                  <SeedObjectBadge result={result} notSent={kept} />
                </td>
              </tr>
              {hasLines(result) && (
                <tr className="border-b border-(--sf-border) last:border-b-0">
                  <td colSpan={2} className="px-3 pb-2">
                    <div className="flex flex-col gap-1">
                      {/* The contact roles linked to the one the platform wrote
                          with their opportunity, which the count leaves out. */}
                      <SeedWrittenByThePlatformLine
                        result={result}
                        testId={testIds.writtenByThePlatform(result.objectApiName)}
                      />
                      {result.aiFallback && (
                        <p
                          className="text-[10px] text-status-warning"
                          data-testid="seed-result-ai-fallback"
                        >
                          {result.aiFallback.reason === 'no-answer'
                            ? t('seed.results.aiFallback', {
                                fields: result.aiFallback.fields.join(', '),
                              })
                            : t('seed.results.aiFallbackShort', {
                                fields: result.aiFallback.fields.join(', '),
                              })}
                        </p>
                      )}
                      {/* How a limit made the run cut its calls, and what that
                          cost: no error, said apart from the refusals. */}
                      <SeedObjectNotes
                        result={result}
                        testId={testIds.notes(result.objectApiName)}
                        keepOffered
                      />
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};
