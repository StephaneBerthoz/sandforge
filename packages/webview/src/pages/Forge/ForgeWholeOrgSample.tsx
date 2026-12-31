import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { cn } from '../../theme';
import type {
  WholeOrgSample,
  WholeOrgSampleBudget,
  WholeOrgSampleDropReason,
  WholeOrgSampleRoots,
} from '@sandforge/shared';
import {
  drawWords,
  mbOf,
  percentOf,
  rootsChosenWords,
  sampleNumber as n,
  wholeReasonWords,
} from './sampleWords';
import { semicolon } from '../../i18n/typography';

/** What makes the bytes the sample may take: the share of what is left, the MB asked, the automation's room. */
function termsWords(t: TFunction, budget: WholeOrgSampleBudget): string {
  const terms: string[] = [];
  if (budget.limitedBy === 'within' && budget.withinMB !== undefined) {
    terms.push(t('forgeRun.wholeOrgDryRun.sample.terms.within', { within: n(budget.withinMB) }));
  } else if (budget.remainingMB !== undefined) {
    terms.push(
      t('forgeRun.wholeOrgDryRun.sample.terms.storage', {
        share: n(Math.round((budget.share ?? 0) * 100)),
        remaining: n(budget.remainingMB),
        rounding: n(budget.roundingMB ?? 0),
      }),
    );
  }
  if (budget.automationMB !== undefined && budget.automationMB > 0) {
    terms.push(
      t('forgeRun.wholeOrgDryRun.sample.terms.automation', { automation: n(budget.automationMB) }),
    );
  }
  return terms.join(', ');
}

/** The first bound that held the sample, as the sentence names it. */
function limitWords(
  t: TFunction,
  limitedBy: WholeOrgSampleBudget['limitedBy'],
  orgs: { source: string; target: string },
): string {
  return t(`forgeRun.wholeOrgDryRun.sample.limitedBy.${limitedBy}`, orgs);
}

/** Why a record the draw reached is left out, as the list says it. */
function dropWords(t: TFunction, reason: WholeOrgSampleDropReason): string {
  return t(`forgeRun.wholeOrgDryRun.sample.dropReason.${reason}`);
}

/**
 * Whether a sample's roots were held to a window or to filters on them: its
 * share is then of the roots in the draw, not of those of the source.
 */
function heldToTheDraw(roots: WholeOrgSampleRoots | undefined): boolean {
  return roots?.window !== undefined || (roots?.where ?? []).length > 0;
}

/** A value of a stratum as the table names it: its label, its value, or none. */
function stratumValueWords(
  t: TFunction,
  value: { value: string | boolean | null; label?: string },
): string {
  if (value.label !== undefined) return value.label;
  if (value.value === null) return t('forgeRun.wholeOrgDryRun.sample.strata.none');
  if (typeof value.value === 'boolean') {
    return value.value
      ? t('forgeRun.wholeOrgDryRun.sample.strata.checked')
      : t('forgeRun.wholeOrgDryRun.sample.strata.unchecked');
  }
  return value.value;
}

/** Props for {@link ForgeWholeOrgSample}. */
export interface ForgeWholeOrgSampleProps {
  sample: WholeOrgSample;
  /** The two orgs, as the user knows them. */
  source: string;
  target: string;
}

/**
 * What a simulation of a sample of the whole org drew, said before the rest
 * of its dry run, whose counts are then the plan's: the records it keeps of
 * the source and from how many objects, the share of each object's roots,
 * the seed and the draw; what it takes of the target against what it may
 * take, what gives that, and the first bound that held it; what it keeps of
 * each object and how each record came in — drawn, under a parent, as a
 * parent, or with the whole object —; the objects copied whole and why, the
 * children the cap left out, the objects none of whose records it keeps,
 * said apart and never as empty, the records set aside by id, those it
 * reached and leaves out by why, the lookups it writes empty, what drawing it
 * sent the source, and where its plan is kept for the run.
 */
export const ForgeWholeOrgSample: React.FC<ForgeWholeOrgSampleProps> = ({
  sample,
  source,
  target,
}) => {
  const { t } = useTranslation();
  const tableId = useId();
  const sourceRows =
    sample.objects.reduce((sum, object) => sum + object.sourceRows, 0) +
    sample.noRecordDrawn.reduce((sum, object) => sum + object.sourceRows, 0);
  const childrenCut = sample.objects.flatMap((object) =>
    (object.childrenCut ?? []).map(
      ({ field, rows }) => `${object.objectApiName}.${field} (${n(rows)})`,
    ),
  );
  const { budget } = sample;
  const terms = termsWords(t, budget);
  const held = heldToTheDraw(sample.roots);
  const chosen = sample.roots ? rootsChosenWords(t, sample.roots) : '';
  // Of a draw held to a window or filters, each object's roots in the draw
  // against those of the source: the share is of the first.
  const inTheDraw = sample.objects.flatMap((object) =>
    object.rootsInTheDraw === undefined
      ? []
      : [
          object.rootsInTheSource !== undefined
            ? t('forgeRun.wholeOrgDryRun.sample.inTheDrawOf', {
                object: object.objectApiName,
                drawn: n(object.rootsInTheDraw),
                roots: n(object.rootsInTheSource),
              })
            : t('forgeRun.wholeOrgDryRun.sample.inTheDrawOnly', {
                object: object.objectApiName,
                drawn: n(object.rootsInTheDraw),
              }),
        ],
  );
  // An object the window or a filter left no root to draw is said apart:
  // its records are in the source, none of them in the draw.
  const noRoot = sample.noRecordDrawn.filter((object) => object.noRootInTheDraw === true);
  const noRecord = sample.noRecordDrawn.filter((object) => object.noRootInTheDraw !== true);
  const notWindowed = sample.roots?.notWindowed ?? [];
  const facts: Array<{ id: string; text: string }> = [
    ...(chosen
      ? [{ id: 'roots', text: t('forgeRun.wholeOrgDryRun.sample.rootsChosen', { roots: chosen }) }]
      : []),
    ...(inTheDraw.length > 0
      ? [
          {
            id: 'in-the-draw',
            text: t('forgeRun.wholeOrgDryRun.sample.inTheDraw', {
              objects: inTheDraw.join(semicolon()),
            }),
          },
        ]
      : []),
    ...(noRoot.length > 0
      ? [
          {
            id: 'no-root-in-the-draw',
            text: t('forgeRun.wholeOrgDryRun.sample.noRootInTheDraw', {
              source,
              objects: noRoot
                .map(({ objectApiName, sourceRows: rows }) =>
                  t('forgeRun.wholeOrgDryRun.sample.inTheSource', {
                    object: objectApiName,
                    rows: n(rows),
                  }),
                )
                .join(', '),
            }),
          },
        ]
      : []),
    ...(notWindowed.length > 0
      ? [
          {
            id: 'not-windowed',
            text: t('forgeRun.wholeOrgDryRun.sample.notWindowed', {
              field: sample.roots?.window?.field ?? 'CreatedDate',
              objects: notWindowed.join(', '),
            }),
          },
        ]
      : []),
    ...(sample.whole.length > 0
      ? [
          {
            id: 'whole',
            text: t('forgeRun.wholeOrgDryRun.sample.whole', {
              objects: sample.whole
                .map(({ objectApiName, why }) => `${objectApiName} (${wholeReasonWords(t, why)})`)
                .join(', '),
            }),
          },
        ]
      : []),
    ...(childrenCut.length > 0 && sample.children !== 'all'
      ? [
          {
            id: 'children-cut',
            text: t('forgeRun.wholeOrgDryRun.sample.childrenCut', {
              cap: n(sample.children),
              objects: childrenCut.join(', '),
            }),
          },
        ]
      : []),
    ...(noRecord.length > 0
      ? [
          {
            id: 'no-record-drawn',
            text: t('forgeRun.wholeOrgDryRun.sample.noRecordDrawn', {
              source,
              objects: noRecord
                .map(({ objectApiName, sourceRows: rows }) =>
                  t('forgeRun.wholeOrgDryRun.sample.inTheSource', {
                    object: objectApiName,
                    rows: n(rows),
                  }),
                )
                .join(', '),
            }),
          },
        ]
      : []),
    ...(sample.heavyRoots.length > 0
      ? [
          {
            id: 'heavy-roots',
            // Weighed against the target's room, the MB asked aside.
            text: t('forgeRun.wholeOrgDryRun.sample.heavyRoots', {
              target,
              records: sample.heavyRoots
                .map((root) =>
                  t('forgeRun.wholeOrgDryRun.sample.heavyRoot', {
                    object: root.objectApiName,
                    id: root.id,
                    rows: n(root.rows),
                    relation: `${root.relation.objectApiName}.${root.relation.field}`,
                  }),
                )
                .join(', '),
            }),
          },
        ]
      : []),
    ...(sample.dropped.length > 0
      ? [
          {
            id: 'dropped',
            text: t('forgeRun.wholeOrgDryRun.sample.dropped', {
              records: sample.dropped
                .map(({ objectApiName, rows, reason }) =>
                  t('forgeRun.wholeOrgDryRun.sample.droppedOf', {
                    rows: n(rows),
                    object: objectApiName,
                    reason: dropWords(t, reason),
                  }),
                )
                .join(semicolon()),
            }),
          },
        ]
      : []),
    ...(sample.leftEmpty.length > 0
      ? [
          {
            id: 'left-empty',
            text: t('forgeRun.wholeOrgDryRun.sample.leftEmpty', {
              fields: sample.leftEmpty
                .map(({ objectApiName, field, rows }) => `${objectApiName}.${field} (${n(rows)})`)
                .join(', '),
            }),
          },
        ]
      : []),
    // A master copied whole whose details were drawn, or brought in as a
    // parent: a total it keeps of them, where it has one, counts those written. Run
    // for real, opportunities kept 3 of their 4 line items, unsaid.
    ...(sample.partialMasters && sample.partialMasters.length > 0
      ? [
          {
            id: 'partial-masters',
            text: t('forgeRun.wholeOrgDryRun.sample.partialMasters', {
              masters: sample.partialMasters
                .map((master) =>
                  master.asParents !== undefined
                    ? t('forgeRun.wholeOrgDryRun.sample.partialMasterParents', {
                        object: master.objectApiName,
                        details: master.details,
                        field: master.field,
                        rows: n(master.asParents),
                      })
                    : t('forgeRun.wholeOrgDryRun.sample.partialMasterWhole', {
                        object: master.objectApiName,
                        details: master.details,
                        field: master.field,
                        kept: n(master.kept ?? 0),
                        rows: n(master.sourceRows ?? 0),
                      }),
                )
                .join(semicolon()),
            }),
          },
        ]
      : []),
    ...(sample.newestByIds && sample.newestByIds.length > 0
      ? [
          {
            id: 'newest-by-ids',
            text: t('forgeRun.wholeOrgDryRun.sample.newestByIds', {
              objects: sample.newestByIds.join(', '),
            }),
          },
        ]
      : []),
    ...(sample.oldestByIds && sample.oldestByIds.length > 0
      ? [
          {
            id: 'oldest-by-ids',
            text: t('forgeRun.wholeOrgDryRun.sample.oldestByIds', {
              objects: sample.oldestByIds.join(', '),
            }),
          },
        ]
      : []),
    {
      id: 'requests',
      text: t('forgeRun.wholeOrgDryRun.sample.requests', {
        requests: n(sample.planRequests.source),
        source,
      }),
    },
    {
      id: 'plan',
      text: t('forgeRun.wholeOrgDryRun.sample.plan', {
        path: sample.plan.path,
        sha: sample.plan.sha256.slice(0, 12),
      }),
    },
  ];

  return (
    <section
      data-testid="forge-whole-org-sample"
      aria-labelledby={`${tableId}-title`}
      className="flex flex-col gap-2 rounded-md border border-subtle bg-surface-2 px-3 py-2"
    >
      <h4 id={`${tableId}-title`} className="text-xs font-semibold">
        {t('forgeRun.wholeOrgDryRun.sample.title')}
      </h4>
      <p data-testid="forge-whole-org-sample-kept">
        {t(
          held
            ? 'forgeRun.wholeOrgDryRun.sample.keptInTheDraw'
            : 'forgeRun.wholeOrgDryRun.sample.kept',
          {
            kept: n(sample.rows),
            total: n(sourceRows),
            source,
            objects: n(sample.objects.length),
            share: percentOf(sample.share),
            seed: n(sample.seed),
            draw: drawWords(t, sample.draw),
          },
        )}
      </p>
      <p data-testid="forge-whole-org-sample-taken">
        {budget.limitedBy === 'whole'
          ? t('forgeRun.wholeOrgDryRun.sample.takenWhole', {
              taken: mbOf(sample.storageBytes),
              mb: mbOf(budget.bytes),
              terms,
            })
          : t('forgeRun.wholeOrgDryRun.sample.taken', {
              taken: mbOf(sample.storageBytes),
              mb: mbOf(budget.bytes),
              // Held by its records alone, of a target that would not say
              // its storage: what held it says what it may take.
              terms: terms || limitWords(t, budget.limitedBy, { source, target }),
              limit: limitWords(t, budget.limitedBy, { source, target }),
            })}
      </p>
      {sample.objects.length > 0 && (
        // Hundreds of objects scroll within the box, which the keyboard
        // reaches to scroll it: no line of it is a control.
        <div
          role="region"
          aria-labelledby={`${tableId}-caption`}
          // eslint-disable-next-line a11y/no-noninteractive-tabindex -- the list of objects scrolls, and none of its rows is a control to reach it by: the region takes the focus itself, so the keyboard can scroll it.
          tabIndex={0}
          data-testid="forge-whole-org-sample-objects"
          className="max-h-72 overflow-y-auto rounded-md border border-subtle focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-(--sf-accent)"
        >
          <table className="w-full text-left">
            <caption id={`${tableId}-caption`} className="px-2 py-1.5 text-left font-semibold">
              {t('forgeRun.wholeOrgDryRun.sample.byObject')}
            </caption>
            <thead className="sticky top-0 bg-surface-2">
              <tr>
                <th scope="col" className="px-2 py-1 font-medium">
                  {t('forgeRun.wholeOrgDryRun.object')}
                </th>
                {(['inSource', 'kept', 'drawn', 'below', 'asParents'] as const).map((column) => (
                  <th key={column} scope="col" className="px-2 py-1 text-right font-medium">
                    {t(`forgeRun.wholeOrgDryRun.sample.column.${column}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sample.objects.map((object) => (
                <tr key={object.objectApiName} className="border-t border-subtle">
                  <td className="px-2 py-1 font-mono">{object.objectApiName}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{n(object.sourceRows)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{n(object.kept)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {object.whole ? t('forgeRun.wholeOrgDryRun.sample.wholeCell') : n(object.roots)}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {object.whole ? '' : n(object.below)}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {object.whole ? '' : n(object.asParents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(sample.roots?.strata ?? []).length > 0 && (
        // A value a row: an owner stratum has as many as the org has owners,
        // and the box scrolls within, which the keyboard reaches to scroll it.
        <div
          role="region"
          aria-labelledby={`${tableId}-strata`}
          // eslint-disable-next-line a11y/no-noninteractive-tabindex -- the strata scroll, and none of their rows is a control to reach them by: the region takes the focus itself, so the keyboard can scroll it.
          tabIndex={0}
          data-testid="forge-whole-org-sample-strata"
          className="max-h-72 overflow-y-auto rounded-md border border-subtle focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-(--sf-accent)"
        >
          <table className="w-full text-left">
            <caption id={`${tableId}-strata`} className="px-2 py-1.5 text-left font-semibold">
              {t('forgeRun.wholeOrgDryRun.sample.strata.caption')}
            </caption>
            <thead className="sticky top-0 bg-surface-2">
              <tr>
                {(['stratum', 'value', 'roots', 'kept'] as const).map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className={cn(
                      'px-2 py-1 font-medium',
                      (column === 'roots' || column === 'kept') && 'text-right',
                    )}
                  >
                    {t(`forgeRun.wholeOrgDryRun.sample.strata.column.${column}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(sample.roots?.strata ?? []).flatMap((stratum) => {
                const name = `${stratum.objectApiName}.${stratum.field}`;
                return [
                  ...stratum.values.map((value, index) => (
                    <tr key={`${name}:${String(index)}`} className="border-t border-subtle">
                      <th scope="row" className="px-2 py-1 text-left font-mono font-normal">
                        {name}
                      </th>
                      <td className="px-2 py-1">{stratumValueWords(t, value)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{n(value.roots)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{n(value.kept)}</td>
                    </tr>
                  )),
                  ...(stratum.more !== undefined && stratum.more > 0
                    ? [
                        <tr key={`${name}:more`} className="border-t border-subtle">
                          <th scope="row" className="px-2 py-1 text-left font-mono font-normal">
                            {name}
                          </th>
                          <td colSpan={3} className="px-2 py-1">
                            {t('forgeRun.wholeOrgDryRun.sample.strata.more', {
                              count: stratum.more,
                              formatted: n(stratum.more),
                            })}
                          </td>
                        </tr>,
                      ]
                    : []),
                ];
              })}
            </tbody>
          </table>
          <p data-testid="forge-whole-org-sample-strata-under" className="px-2 py-1">
            {t('forgeRun.wholeOrgDryRun.sample.strata.under')}
          </p>
        </div>
      )}
      {facts.map((fact) => (
        <p
          key={fact.id}
          data-testid={`forge-whole-org-sample-${fact.id}`}
          className={fact.id === 'plan' ? 'break-all' : undefined}
        >
          {fact.text}
        </p>
      ))}
    </section>
  );
};
