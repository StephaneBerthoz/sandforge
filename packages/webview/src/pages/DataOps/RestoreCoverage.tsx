import React from 'react';
import { useTranslation } from 'react-i18next';
import { BACKUP_MAX_RECORDS_PER_OBJECT } from '@sandforge/shared';
import type { DataOpsAnonymizeCoverageResponse } from '@sandforge/shared';
import { formatNumber, formatStoredDate, uiLocale } from '../../utils/formatters';
import { SlicePlan, slicedObjects } from './SlicePlan';

type AnonymizeCoverage = DataOpsAnonymizeCoverageResponse['payload'];
type CoverageObject = AnonymizeCoverage['objects'][number];

/**
 * What the run on the page keeps of what it masks: the values, first, as its
 * box asks; each slice of the set it left open; or nothing.
 */
export type CoverageKeeps = 'first' | 'set' | 'nothing';

/**
 * Whether the rows the latest backup holds of an object may not be what the
 * run writes over: under another filter than the run's, of the fields another
 * template masks, or cut before the object's end where the run takes some rows.
 */
const mayHoldOthers = (o: CoverageObject): boolean =>
  o.backedUp > 0 &&
  (o.underFilter?.otherRows === true || o.otherFields === true || o.rowsCut === true);

/**
 * The rows of an object the run masks that one backup holds for certain: the
 * latest, or the one that holds more of them. Counted as held, the eight rows
 * a backup keeps under another condition had the page say twelve of twenty
 * were lost, and none of eight, where all of them may be.
 */
const heldOf = (o: CoverageObject): number =>
  Math.max(mayHoldOthers(o) ? 0 : o.backedUp, o.elsewhere?.backedUp ?? 0);

/** Rows of an object nothing brings back once masked; at most as many with `upTo`. */
interface Unrestorable {
  objectApiName: string;
  rows: number | null;
  upTo?: true;
}

/**
 * Per object, the rows no backup of this machine holds, which nothing brings
 * back once a run has masked them without keeping them: those past what the
 * fullest one holds, all of them without a backup; `upTo` where the latest may
 * hold some of them; `null` where the org did not count them and nothing says
 * they are held.
 */
export function unrestorable(coverage: AnonymizeCoverage): Unrestorable[] {
  return coverage.objects.flatMap((o): Unrestorable[] => {
    const { objectApiName } = o;
    if (o.count === null) {
      return o.truncated || o.filtered || heldOf(o) === 0 ? [{ objectApiName, rows: null }] : [];
    }
    const rows = o.count - heldOf(o);
    if (rows <= 0) return [];
    return [{ objectApiName, rows, ...(mayHoldOthers(o) ? { upTo: true as const } : {}) }];
  });
}

/**
 * What the latest backup holds without saying whether it is what the run
 * writes over, unless another backup holds the object whole: its rows under
 * another filter than the run's, those read before it stopped short of the
 * run's, or the fields another template masks alone.
 */
export const HeldInPart: React.FC<{ coverage: AnonymizeCoverage; testId: string }> = ({
  coverage,
  testId,
}) => {
  const { t } = useTranslation();
  const of = (inPart: (o: CoverageObject) => true | undefined): string =>
    coverage.objects
      .filter((o) => inPart(o) && (o.count === null || (o.elsewhere?.backedUp ?? 0) < o.count))
      .map((o) => o.objectApiName)
      .join(', ');
  const otherRows = of((o) => o.underFilter?.otherRows);
  const otherFields = of((o) => o.otherFields);
  const rowsCut = of((o) => o.rowsCut);
  return (
    <>
      {rowsCut !== '' && (
        <span className="text-xs text-text-primary" data-testid={`${testId}-rows-cut`}>
          {t('dataops.coverage.rowsCut', { objects: rowsCut })}
        </span>
      )}
      {otherRows !== '' && (
        <span className="text-xs text-text-primary" data-testid={`${testId}-other-rows`}>
          {t('dataops.coverage.otherRows', { objects: otherRows })}
        </span>
      )}
      {otherFields !== '' && (
        <span className="text-xs text-text-primary" data-testid={`${testId}-other-fields`}>
          {t('dataops.coverage.otherFields', { objects: otherFields })}
        </span>
      )}
    </>
  );
};

/**
 * What a restore can bring back of what the template masks: per object, its
 * rows in the org against those the latest backup holds. A backup reads each
 * object up to a cap of rows and a masking run masks every row, so the rows
 * past the cap stay masked whatever is restored, unless the run keeps them
 * first; the page said neither. A backup taken under a filter says it beside
 * its rows, without the values it compares with.
 */
export const RestoreCoverage: React.FC<{ coverage: AnonymizeCoverage; keeps: CoverageKeeps }> = ({
  coverage,
  keeps,
}) => {
  const { t } = useTranslation();
  const dated = (timestamp: string): string =>
    formatStoredDate(timestamp, (d) => d.toLocaleString(uiLocale())) ?? t('common.dateUnknown');
  const short = coverage.objects
    .filter((o) =>
      o.count === null
        ? !o.elsewhere && (o.truncated || mayHoldOthers(o))
        : (o.truncated && !o.elsewhere) || o.count > heldOf(o),
    )
    .map((o) => o.objectApiName);
  /** The rows of the latest backup as its cell says them. */
  const inBackup = (o: CoverageObject): string => {
    const formatted = formatNumber(o.backedUp);
    const rows =
      o.stoppedAt === 'cap'
        ? t('dataops.coverage.stoppedAtCap', { rows: formatted })
        : o.stoppedAt === 'failure'
          ? t('dataops.coverage.readFailed', { rows: formatted })
          : formatted;
    return o.underFilter
      ? t('dataops.coverage.underFilter', { rows, condition: o.underFilter.condition })
      : rows;
  };
  // The backups that hold more of an object than the latest, by their date;
  // apart, those that hold for certain no more than the table gives a latest
  // that may hold other rows.
  const elsewhere = new Map<string, { more: string[]; forCertain: string[] }>();
  for (const { objectApiName, backedUp, elsewhere: other } of coverage.objects) {
    if (!other) continue;
    const said = elsewhere.get(other.timestamp) ?? { more: [], forCertain: [] };
    said[other.backedUp > backedUp ? 'more' : 'forCertain'].push(
      `${objectApiName} (${formatNumber(other.backedUp)})`,
    );
    elsewhere.set(other.timestamp, said);
  }
  const someOf = (figure: 'archived' | 'copies'): string[] =>
    coverage.objects.flatMap(({ objectApiName, [figure]: some }) => {
      if (some === null) return [`${objectApiName} (${t('dataops.coverage.notCounted')})`];
      return (some ?? 0) > 0 ? [`${objectApiName} ${formatNumber(some ?? 0)}`] : [];
    });
  // The tasks and events Salesforce archived, which a list of the org leaves
  // out: the run masks them, and says so before it does. Nor are the copies of
  // an event in its invitees' calendars written: they are counted, and said.
  const archived = someOf('archived');
  const copies = someOf('copies');
  // What the backup keeps and no restore sends back: said before the run
  // masks, as the restore says it once it ends.
  const notWritable = coverage.objects.flatMap((o) =>
    (o.notWritable ?? []).map((field) => `${o.objectApiName}.${field}`),
  );
  // The backup reached the cap the user sets: raising it is what brings the
  // rest into the next backup, up to what any backup holds of one object.
  // Past that, nothing raises it, and the page said to all the same.
  const pastMax = (o: { count: number | null }): boolean =>
    o.count !== null && o.count > BACKUP_MAX_RECORDS_PER_OBJECT;
  const atCap = coverage.objects.filter((o) => o.stoppedAt === 'cap');
  const capped = atCap.filter((o) => !pastMax(o)).map((o) => o.objectApiName);
  const beyond = atCap.filter(pastMax).map((o) => o.objectApiName);
  // Past what one backup holds, a run keeping the values first masks the
  // object in slices, each backed up just before it is masked: what it would
  // cost is said here, as the command line's dry run says it. The page
  // offered only to mask from the command line, a slice a run.
  const sliced = slicedObjects(coverage.objects);
  const latest = coverage.backup
    ? t('dataops.coverage.latestBackup', { date: dated(coverage.backup.timestamp) })
    : elsewhere.size > 0 || keeps === 'set'
      ? undefined
      : t(keeps === 'first' ? 'dataops.coverage.noBackupKept' : 'dataops.coverage.noBackup');
  return (
    <div
      className="flex flex-col gap-1 rounded border border-subtle p-2 mt-1"
      data-testid="restore-coverage"
    >
      <span className="text-xs font-medium text-text-primary">{t('dataops.coverage.title')}</span>
      {latest !== undefined && (
        <span className="text-xs text-text-secondary" data-testid="restore-coverage-backup">
          {latest}
        </span>
      )}
      {coverage.objects.length > 0 && (
        <table className="text-xs text-text-primary w-full">
          <thead>
            <tr className="text-text-secondary">
              <th scope="col" className="text-left font-normal">
                {t('dataops.coverage.object')}
              </th>
              <th scope="col" className="text-right font-normal">
                {t('dataops.coverage.inOrg')}
              </th>
              <th scope="col" className="text-right font-normal">
                {t('dataops.coverage.inBackup')}
              </th>
              {sliced.length > 0 && (
                <th scope="col" className="text-right font-normal">
                  {t('dataops.slices.column')}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {coverage.objects.map((o) => (
              <tr key={o.objectApiName} data-testid={`restore-coverage-${o.objectApiName}`}>
                <th scope="row" className="text-left font-normal">
                  {o.objectApiName}
                </th>
                <td className="text-right tabular-nums">
                  {o.count === null ? t('dataops.coverage.notCounted') : formatNumber(o.count)}
                </td>
                <td className="text-right tabular-nums">{inBackup(o)}</td>
                {sliced.length > 0 && (
                  <td
                    className="text-right tabular-nums"
                    data-testid={`restore-coverage-slices-${o.objectApiName}`}
                  >
                    {/* In slices, every object of the run is: one under a
                        backup's rows makes a single slice. */}
                    {o.slicePlan
                      ? t('dataops.slices.columnValue', {
                          count: o.slicePlan.slices,
                          formatted: formatNumber(o.slicePlan.slices),
                        })
                      : t('dataops.coverage.notCounted')}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archived.length > 0 && (
        <span className="text-xs text-text-primary" data-testid="restore-coverage-archived">
          {t('dataops.coverage.archived', { objects: archived.join(', ') })}
        </span>
      )}
      {copies.length > 0 && (
        <span className="text-xs text-text-primary" data-testid="restore-coverage-copies">
          {t('eventCopies.counted', { objects: copies.join(', ') })}
          {coverage.objects.some((o) => o.copiesUnderFilter) && ` ${t('eventCopies.underFilter')}`}
        </span>
      )}
      {[...elsewhere].map(([timestamp, { more, forCertain }]) => (
        <span
          key={timestamp}
          className="text-xs text-text-primary"
          data-testid="restore-coverage-elsewhere"
        >
          {[
            { key: 'dataops.coverage.elsewhere', objects: more },
            { key: 'dataops.coverage.elsewhereForCertain', objects: forCertain },
          ]
            .filter(({ objects }) => objects.length > 0)
            .map(({ key, objects }) =>
              t(key, { date: dated(timestamp), objects: objects.join(', ') }),
            )
            .join(' ')}
        </span>
      ))}
      <HeldInPart coverage={coverage} testId="restore-coverage" />
      {/* Without a backup, the line above says it of every object; of a run
          in slices left open, each slice left is backed up as it goes. */}
      {short.length > 0 && keeps !== 'set' && (coverage.backup || elsewhere.size > 0) && (
        <span className="text-xs text-text-primary" data-testid="restore-coverage-shortfall">
          {t(keeps === 'first' ? 'dataops.coverage.shortfallKept' : 'dataops.coverage.shortfall', {
            objects: short.join(', '),
          })}
        </span>
      )}
      {notWritable.length > 0 && (
        <span className="text-xs text-text-secondary" data-testid="restore-coverage-not-writable">
          {t('dataops.coverage.notWritable', { fields: notWritable.join(', ') })}
        </span>
      )}
      {(capped.length > 0 || beyond.length > 0) && (
        <span className="text-xs text-text-secondary" data-testid="restore-coverage-cap">
          {[
            ...(capped.length > 0
              ? [t('dataops.coverage.capHint', { objects: capped.join(', ') })]
              : []),
            ...(beyond.length > 0
              ? [
                  t('dataops.slices.capBeyond', {
                    count: beyond.length,
                    objects: beyond.join(', '),
                  }),
                ]
              : []),
          ].join(' ')}
        </span>
      )}
      {sliced.length > 0 && coverage.plan && (
        <div className="flex flex-col gap-1" data-testid="restore-coverage-plan">
          <span className="text-xs text-text-primary">
            {t('dataops.slices.plan.lead', {
              count: sliced.length,
              objects: sliced.map((o) => o.objectApiName).join(', '),
            })}
          </span>
          <SlicePlan plan={coverage.plan} objects={sliced} testId="coverage-slice-plan" />
        </div>
      )}
    </div>
  );
};
