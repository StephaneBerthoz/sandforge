import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import { useForgeRehearsal, type ForgeRehearsalState } from './useForgeRehearsal';
import { heldButton } from '../../hooks/useOutcomeFocus';
import { formatNumber } from '../../utils/formatters';

/** Rows counted by object, as a line lists them: `Task (1), Contact (2)`. */
const listed = (objects: ReadonlyArray<{ objectApiName: string; rows: number }>): string =>
  objects.map(({ objectApiName, rows }) => `${objectApiName} (${formatNumber(rows)})`).join(', ');

/** The line under the action: where the rehearsal stands, or what it came to. */
function statusLine(
  t: ReturnType<typeof useTranslation>['t'],
  { status, progress, result, error }: ForgeRehearsalState,
): string | null {
  if (status === 'running') {
    if (progress?.phase === 'confirming') {
      return t('forgeRun.rehearsal.confirming', { count: progress.calls ?? 0 });
    }
    if (progress?.phase === 'rehearsing') {
      return t('forgeRun.rehearsal.rehearsing', {
        call: progress.call ?? 0,
        calls: progress.calls ?? 0,
      });
    }
    return progress?.objectApiName
      ? t('forgeRun.rehearsal.readingObject', { object: progress.objectApiName })
      : t('forgeRun.rehearsal.reading');
  }
  if (status === 'done' && result) {
    if (result.rows === 0) return t('forgeRun.rehearsal.nothing');
    // A row the target refused for a record it holds, which the run links
    // to: counted apart, never among the refused.
    const linked = result.linked ?? 0;
    const ifMatched = result.linkedIfMatchedAsRead ?? 0;
    const besideALink = result.notJudgedWhy.filter(({ reason }) => reason === 'record_linked');
    const judged = t('forgeRun.rehearsal.done', {
      judged: result.judged,
      passed: result.passed,
      refused: result.judged - result.passed - linked - ifMatched,
      notJudged: result.notJudged,
      calls: result.calls,
    });
    const done = [
      judged,
      ...(linked > 0 ? [t('forgeRun.rehearsal.linked', { linked })] : []),
      ...(ifMatched > 0 ? [t('forgeRun.rehearsal.linkedIfMatched', { ifMatched })] : []),
      ...(result.writtenByThePlatform?.length
        ? [
            t('forgeRun.rehearsal.writtenByThePlatform', {
              objects: listed(result.writtenByThePlatform),
            }),
          ]
        : []),
      // Said with a reason of their own: no call sends them, where a run may.
      ...(besideALink.length > 0
        ? [t('forgeRun.rehearsal.besideALink', { objects: listed(besideALink) })]
        : []),
      // Salesforce takes no relation of a contact without an account: the run
      // holds back one of a contact the target holds so.
      ...(besideALink.some(({ objectApiName }) => objectApiName === 'AccountContactRelation')
        ? [t('forgeRun.rehearsal.contactWithoutAccount')]
        : []),
    ].join(' ');
    // The updates the run makes after its inserts, apart: only the command
    // line said those it could not rehearse, and the panel's line read as
    // the verdict on every write of the run.
    return result.updates > 0
      ? `${done} ${t('forgeRun.rehearsal.updates', {
          judged: result.updatesJudged,
          passed: result.updatesPassed,
          refused: result.updatesJudged - result.updatesPassed,
          notRehearsed: result.updatesNotRehearsed,
          updates: result.updates,
        })}`
      : done;
  }
  if (status === 'declined') return t('forgeRun.rehearsal.declined');
  if (status === 'error') return t('forgeRun.rehearsal.error', { error: error ?? '' });
  return null;
}

/** Props for {@link ForgeRehearseAction}. */
export interface ForgeRehearseActionProps {
  /**
   * The id of the line that says why the run cannot be rehearsed, when it
   * cannot: a clone of the whole org, whose rehearsal would hold its rows in
   * memory. The button is then disabled and described by that line.
   */
  unavailableHintId?: string;
}

/**
 * Review's Rehearse action, beside Simulate: the run as Execute would send it,
 * a sample of its rows created in the target and every write rolled back,
 * for the platform's own verdict on each. The cost is put to the user in VS
 * Code before the first call; the line under the button says where the
 * rehearsal stands, then what it found, and the refusals join the gaps.
 */
export const ForgeRehearseAction: React.FC<ForgeRehearseActionProps> = ({ unavailableHintId }) => {
  const { t } = useTranslation();
  const graph = useForgeStore((s) => s.graph);
  const config = useForgeStore((s) => s.config);
  const rehearsal = useForgeRehearsal();
  const running = rehearsal.status === 'running';
  const line = statusLine(t, rehearsal);
  return (
    // Its two parts are cells of the grid it sits in, beside Simulate's: the
    // line of where it stands goes under both, the wider of what the column has.
    <div className="contents">
      <p
        id="forge-rehearse-status"
        data-testid="forge-rehearse-status"
        role="status"
        aria-live="polite"
        className={`order-last col-span-2 text-xs ${rehearsal.status === 'error' ? 'text-status-error' : 'text-text-secondary'}`}
      >
        {line}
      </p>
      {/* What it does and what it costs, said under it: it sat beside
          Simulate, the same outlined button, with its difference in a hover
          title and an sr-only line, though it creates rows in the target and
          costs API calls. */}
      <div className="flex min-w-0 flex-col items-stretch gap-1">
        <button
          type="button"
          data-testid="rehearse-button"
          {...heldButton(rehearsal.rehearse, {
            busy: running,
            unavailable: !graph || !config || unavailableHintId !== undefined,
          })}
          aria-describedby={
            unavailableHintId
              ? `forge-rehearse-hint forge-rehearse-status ${unavailableHintId}`
              : 'forge-rehearse-hint forge-rehearse-status'
          }
          title={t('forgeRun.rehearsal.hint')}
          className="px-4 py-2 text-sm font-semibold rounded-lg border border-forge text-hue-forge transition-colors hover:bg-forge/10 disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
        >
          {t('forgeRun.rehearsal.action')}
        </button>
        <p
          id="forge-rehearse-hint"
          data-testid="forge-rehearse-caption"
          className="text-center text-[10px] text-text-secondary"
        >
          {t('forgeRun.rehearsal.caption')}
        </p>
      </div>
    </div>
  );
};
