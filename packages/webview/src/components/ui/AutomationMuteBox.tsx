import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, BellOff } from 'lucide-react';
import type {
  MuteLiftsUnread,
  MutedAutomationAlsoLifted,
  MutedAutomationEntry,
  MutedAutomationSilenced,
  MutedAutomationStillRunning,
  MuteStillRunsWhy,
  OrgAssignRightResponse,
} from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { cn } from '../../theme';
import { listWords } from '../../utils/listWords';
import { muteOffered, muteRefusedForRight, type MuteOffer } from '../../utils/muteOffer';
import { colon } from '../../i18n/typography';

/**
 * What fires, by its kind, in the words the automation the pages list says
 * it in: kept in the box's own namespace, as a page that offers the box need
 * load no other.
 */
const KIND_KEYS: Readonly<
  Record<MutedAutomationEntry['kind'] | MutedAutomationAlsoLifted['kind'], string>
> = {
  flow: 'automationMute.kind.flow',
  trigger: 'automationMute.kind.trigger',
  process: 'automationMute.kind.process',
  workflowRule: 'automationMute.kind.workflowRule',
  validationRule: 'automationMute.kind.validationRule',
};

/** Why an automation still runs for a run that mutes. */
const WHY_KEYS: Readonly<Record<MuteStillRunsWhy, string>> = {
  noBypass: 'automationMute.why.noBypass',
  managedPackage: 'automationMute.why.managedPackage',
  notRead: 'automationMute.why.notRead',
  noPermissionSet: 'automationMute.why.noPermissionSet',
};

/** Props for {@link MuteEntryList}. */
export interface MuteEntryListProps {
  /** What the list is of, said above it: what is silenced, still runs, or is lifted beside. */
  title: string;
  entries:
    | ReadonlyArray<
        MutedAutomationSilenced | MutedAutomationStillRunning | MutedAutomationAlsoLifted
      >
    | undefined;
  /** What could not be read of what the sets lift beside, said under the list. */
  unread?: readonly MuteLiftsUnread[] | undefined;
  /** Test id of the list, its lines taking `-<object>`; none for a copy that describes a box. */
  testId?: string;
}

/**
 * The automations a mute silences, leaves running or lifts beside, one a
 * line: the object, the flow, process, rule, trigger or validation rule by
 * its kind and name, then the bypass that silences it, why it still runs, or
 * the permission and the set that lift it — on the trap org, the set
 * assigned for a flow's bypass let through a contact two validation rules
 * refused, unsaid —, and what of that could not be read.
 */
export const MuteEntryList: React.FC<MuteEntryListProps> = ({
  title,
  entries = [],
  unread = [],
  testId,
}) => {
  const { t } = useTranslation();
  if (entries.length === 0 && unread.length === 0) return null;
  return (
    <div data-testid={testId}>
      {entries.length > 0 && <p>{title}</p>}
      <ul className="ml-3 flex list-disc flex-col gap-0.5" hidden={entries.length === 0}>
        {entries.map((entry) => (
          <li
            key={`${entry.objectApiName}-${entry.kind}-${entry.name}`}
            data-testid={testId === undefined ? undefined : `${testId}-${entry.objectApiName}`}
          >
            <span className="font-mono">{entry.objectApiName}</span>
            {colon()}
            {t(KIND_KEYS[entry.kind], { name: entry.name })}
            <span className="text-text-secondary">
              {' · '}
              {'permissionSet' in entry
                ? t('automationMute.liftedBy', {
                    permission: entry.permission,
                    set: entry.permissionSet,
                  })
                : 'permission' in entry
                  ? t('automationMute.bypass', { permission: entry.permission })
                  : t(WHY_KEYS[entry.why])}
            </span>
          </li>
        ))}
      </ul>
      {unread.map((u) => (
        <p key={`${u.part}-${u.permissionSet}`} className="text-status-warning">
          {u.permissionSet
            ? t('automationMute.liftsUnread.grants', { set: u.permissionSet })
            : t('automationMute.liftsUnread.validationRules')}
        </p>
      ))}
    </div>
  );
};

/**
 * Whether the org said the user the run writes as may assign no permission
 * set, asked of `orgId` (`org:assign-right`, the run's lease's own statement)
 * — false for an answer about another org, and where it would not say: the
 * lease then asks again as the run starts —, and whether it is still asked:
 * no answer about `orgId` yet, and none refused or timed out. Nothing is asked
 * without an org.
 */
function useAssignRight(orgId: string | undefined): { cannotAssign: boolean; asking: boolean } {
  const asked = orgId !== undefined && orgId !== '';
  const right = useBridgeQuery<OrgAssignRightResponse['payload']>(
    'org:assign-right',
    { orgId: orgId ?? '' },
    { skip: !asked },
  );
  const answered = right.data?.orgId === orgId;
  return {
    cannotAssign: asked && answered && right.data?.cannotAssign === true,
    asking: asked && !answered && right.error === null,
  };
}

/** Props for {@link AutomationMuteBox}. */
export interface AutomationMuteBoxProps {
  /**
   * What the mute would do; null while the page has no read, or when its
   * read found nothing the org's own bypass silences: no box then.
   */
  offer: MuteOffer | null | undefined;
  /**
   * The org the run writes to, by its id in this machine's registry, for an
   * offer read as the run starts: the box asks it whether the user the run
   * writes as may assign permission sets. Pages that read nothing offered
   * the box to a user who could not, and the run they started was refused.
   * Nothing is asked without it, nor of a plan, whose read said it.
   */
  orgId?: string | undefined;
  /** Whether the run is to mute: off unless ticked. */
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The org the run writes to, as the user knows it. */
  org: string;
  /** Test id of the box; its checkbox takes `-toggle`, its lists `-silenced` and `-still-runs`. */
  testId: string;
  className?: string;
  /**
   * Shown and not changed here: a Rewind step's mute is its configuration's,
   * which its confirmation is bound to. Off unless given.
   */
  readOnly?: boolean;
  /**
   * Say in a line what it does, and fold the rest under a disclosure, as
   * Checkpoint first folds its own: in Forge's column of the run, the box
   * took fourteen lines at 320 pixels, and Controls went under the fold of the
   * column at 800 pixels high. What its sets lift beside is named on the line,
   * and what could not be read flagged there. A screen reader hears with the
   * box the line and what the fold holds, from a hidden copy of it: Chromium
   * describes a box by nothing a closed disclosure holds.
   */
  foldDetails?: boolean;
}

/**
 * The option to mute the target's automation for one run, through the org's
 * own bypass, beside the automation the run would fire: off unless ticked,
 * and offered only when the read the page shows found something a bypass
 * silences — the permission sets it would assign to the user the run writes
 * as, for the run alone, what they silence, and what still runs and why. On a
 * page that reads none, the run's gate reads it as the run starts, and the
 * box says so; the org is asked alone whether its user may assign permission
 * sets. To a user the read, or that question, found unable to assign them,
 * no box: a line says why, and who can give the right.
 *
 * A box no longer offered — read again, the org found nothing to silence — is
 * unticked: a run sent from a page that showed no box mutes nothing. A
 * read-only box is not: it shows a setting saved elsewhere, which mutes
 * whatever this read found — a Rewind step's, whose preview it unticked, and
 * whose next read then showed the step as one that does not mute.
 */
export const AutomationMuteBox: React.FC<AutomationMuteBoxProps> = ({
  offer,
  orgId,
  checked,
  onChange,
  org,
  testId,
  className,
  readOnly = false,
  foldDetails = false,
}) => {
  const { t } = useTranslation();
  const detailsId = useId();
  const foldedId = useId();
  const [open, setOpen] = useState(false);
  const right = useAssignRight(offer === 'atStart' ? orgId : undefined);
  const refusedAtStart = right.cannotAssign;
  const offered = muteOffered(offer) && !refusedAtStart;
  useEffect(() => {
    if (!readOnly && !offered && checked) onChange(false);
  }, [readOnly, offered, checked, onChange]);
  // No box for a user the read found unable to assign the sets: the run it
  // started was refused, nothing written. Said in its place, with the way on.
  // Read as the run starts, what it would assign is not known: the line says
  // what muting does that the user cannot, not that the run would be refused,
  // which a user already holding every set it needs is not.
  if (muteRefusedForRight(offer) || refusedAtStart) {
    return (
      <p
        data-testid={`${testId}-no-right`}
        className={`text-[11px] text-text-secondary ${className ?? ''}`}
      >
        {refusedAtStart
          ? t('automationMute.box.noRightAtStart', { org })
          : t('automationMute.box.noRight', { org })}
      </p>
    );
  }
  if (!offered || offer == null) return null;
  const list = (items: readonly string[]): string => listWords(items, (key) => t(key));
  const sets = offer === 'atStart' ? [] : offer.assign.map((set) => set.permissionSet);
  /** What the mute does, with the test ids of its parts, or without for the copy that describes the box. */
  const detailOf = (ids: boolean): React.ReactNode => {
    const idOf = (part: string): string | undefined => (ids ? `${testId}-${part}` : undefined);
    return (
      <>
        {offer === 'atStart' ? (
          <p data-testid={idOf('at-start')}>{t('automationMute.box.atStart', { org })}</p>
        ) : (
          <>
            <p data-testid={idOf('assigns')}>
              {t('automationMute.box.assigns', { count: sets.length, sets: list(sets), org })}
            </p>
            <MuteEntryList
              title={t('automationMute.box.silences')}
              entries={offer.silenced}
              testId={idOf('silenced')}
            />
            <MuteEntryList
              title={t('automationMute.box.stillRuns')}
              entries={offer.stillRuns}
              testId={idOf('still-runs')}
            />
            <MuteEntryList
              title={t('automationMute.box.alsoLifts')}
              entries={offer.alsoLifts}
              unread={offer.liftsUnread}
              testId={idOf('also-lifts')}
            />
          </>
        )}
        <p className="text-text-secondary">{t('automationMute.box.never')}</p>
      </>
    );
  };
  const detail = detailOf(true);
  /**
   * Folded, the box is also described by a hidden copy of what the fold
   * holds: Chromium describes a box by nothing a closed disclosure holds, and
   * the box was described by its line alone — what it silences, the sets it
   * assigns and what still runs unsaid until opened. A hidden element a box
   * names is read whole. Opened, the fold describes it, and the copy goes.
   */
  const describedByFold = foldDetails && !open;
  /** Something its sets grant was not read: folded, the line says so. */
  const unreadFolded = offer !== 'atStart' && (offer.liftsUnread?.length ?? 0) > 0;
  /**
   * What its sets lift beside what they are assigned for, each by its kind
   * and name: folded, the line names them, and the fold their objects and the
   * sets that lift them. On the trap org, the set assigned for a flow's bypass
   * lifted two validation rules beside it: under a line that said only what
   * it silences, nothing before the write said so. With their objects, two
   * rules took a third line, which put Controls under the column's fold at
   * 800 pixels.
   */
  const lifted =
    offer === 'atStart'
      ? []
      : (offer.alsoLifts ?? []).map((entry) => t(KIND_KEYS[entry.kind], { name: entry.name }));
  const flagged = unreadFolded || lifted.length > 0;
  const summary =
    lifted.length > 0
      ? t(unreadFolded ? 'automationMute.box.moreLiftsUnread' : 'automationMute.box.moreLifts', {
          lifts: list(lifted),
        })
      : t(unreadFolded ? 'automationMute.box.moreUnread' : 'automationMute.box.more');
  return (
    <div
      data-testid={testId}
      className={`flex flex-col gap-1 rounded-sm border border-subtle bg-surface-1 p-2 text-[11px] text-text-primary ${className ?? ''}`}
    >
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="checkbox"
          checked={checked}
          disabled={readOnly || right.asking}
          onChange={(event) => onChange(event.target.checked)}
          aria-describedby={describedByFold ? `${detailsId} ${foldedId}` : detailsId}
          data-testid={`${testId}-toggle`}
          className="mt-0.5"
        />
        <span className="flex items-start gap-1 font-medium">
          <BellOff size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
          {t(foldDetails ? 'automationMute.box.labelShort' : 'automationMute.box.label')}
        </span>
      </label>
      {describedByFold && (
        <div id={foldedId} hidden>
          {detailOf(false)}
        </div>
      )}
      <div id={detailsId} className="ml-5 flex flex-col gap-1">
        {/* Asked of the org as the page opens: ticked meanwhile, the box went
            away under the user's hand once the org said the user may not. */}
        {right.asking && (
          <p data-testid={`${testId}-asking`} className="text-text-secondary">
            {t('automationMute.box.askingRight', { org })}
          </p>
        )}
        {foldDetails ? (
          <details
            data-testid={`${testId}-more`}
            onToggle={(event) => setOpen(event.currentTarget.open)}
          >
            <summary
              data-testid={`${testId}-more-summary`}
              className={cn(
                'cursor-pointer',
                flagged ? 'text-status-warning' : 'text-text-secondary',
              )}
            >
              {flagged && (
                <AlertTriangle
                  size={11}
                  aria-hidden="true"
                  className="mr-1 inline-block align-[-1px]"
                />
              )}
              {summary}
            </summary>
            <div className="mt-1 flex flex-col gap-1">{detail}</div>
          </details>
        ) : (
          detail
        )}
      </div>
    </div>
  );
};
