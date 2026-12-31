import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  EmailDeliverability,
  ForgeAutomationFired,
  ForgeFlowPath,
  ForgeMessageAction,
  ForgeRemovalRisk,
  ForgeRunWrite,
  ForgeTargetAutomation,
  ForgeTargetAutomationUnread,
  ForgeTargetObjectAutomation,
  MutePlan,
} from '@sandforge/shared';
import {
  automationByWrite,
  blindedBy,
  bypassAssignmentsOf,
  bypassPermissionsOf,
  emailSendersOf,
  heldBypassPermissionsOf,
  mutePlanOf,
  productionEndpointsToSay,
  removalRisksOf,
  stillRunningOf,
  orgDisplayName,
} from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import { useForgeStore } from '../../stores/useForgeStore';
import { formatNumber, uiLocale } from '../../utils/formatters';
import { BypassAssistant, ReadAgainButton, type BypassTarget } from './BypassAssistant';
import type { MuteOffer } from '../../utils/muteOffer';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { RunDeliverabilityLine } from '../shared/RunDeliverabilityLine';
import { ChangeEventsLine } from '../shared/ChangeEventsLine';
import { ProductionEndpointsLine } from '../shared/ProductionEndpointsLine';

/** The heading of each write of a run, as the tab says it. */
const WRITE_KEYS: Readonly<Record<ForgeRunWrite, string>> = {
  insert: 'forgeRun.review.automation.onInsert',
  update: 'forgeRun.review.automation.onUpdate',
  delete: 'forgeRun.review.automation.onDelete',
};

/** When a flow or a trigger runs, for a save and for a delete. */
const WHEN_KEYS: Readonly<
  Record<'save' | 'delete', Readonly<Record<ForgeAutomationFired['when'], string>>>
> = {
  save: {
    before: 'forgeRun.review.automation.beforeSave',
    after: 'forgeRun.review.automation.afterSave',
    beforeAndAfter: 'forgeRun.review.automation.beforeAndAfterSave',
  },
  delete: {
    before: 'orgAutomation.beforeDelete',
    after: 'orgAutomation.afterDelete',
    beforeAndAfter: 'orgAutomation.beforeAndAfterDelete',
  },
};

/** What fires, by its kind. */
const KIND_KEYS: Readonly<Record<ForgeAutomationFired['kind'], string>> = {
  flow: 'orgAutomation.flow',
  trigger: 'orgAutomation.trigger',
  process: 'orgAutomation.process',
  workflowRule: 'orgAutomation.workflowRule',
};

/** What a message action sends. */
const MESSAGE_KEYS: Readonly<Record<ForgeMessageAction['kind'], string>> = {
  email: 'forgeRun.review.automation.messageEmail',
  notification: 'forgeRun.review.automation.messageNotification',
  outbound: 'forgeRun.review.automation.messageOutbound',
  sms: 'forgeRun.review.automation.messageSms',
};

/** What could not be read, part by part. */
const UNREAD_KEYS: Readonly<Record<ForgeTargetAutomationUnread['part'], string>> = {
  flows: 'orgAutomation.unreadFlows',
  triggers: 'orgAutomation.unreadTriggers',
  conditions: 'forgeRun.review.automation.unreadConditions',
  processes: 'orgAutomation.unreadProcesses',
  workflowRules: 'orgAutomation.unreadWorkflowRules',
  definitions: 'forgeRun.review.automation.unreadDefinitions',
  assignmentRules: 'forgeRun.review.automation.unreadAssignmentRules',
  duplicateRules: 'forgeRun.review.automation.unreadDuplicateRules',
  userPermissions: 'forgeRun.review.automation.unreadUserPermissions',
  permissionSets: 'orgAutomation.unreadPermissionSets',
};

/** The units a scheduled path's offset is set in, as `Intl` names them. */
const OFFSET_UNITS: Readonly<Record<string, string>> = {
  Minutes: 'minute',
  Hours: 'hour',
  Days: 'day',
  Weeks: 'week',
  Months: 'month',
};

/**
 * What a run of the graph would mute of the target's automation, planned from
 * Review's read: what its inserts fire, and its updates — a lookup filled in
 * once its record exists, a status given back —, on the objects it still
 * writes. Which objects a run writes a second time is the extension's to
 * know, and it plans the mute again from its own read as the run starts:
 * every update is counted here, and the run's result says what it muted.
 * Null before the read.
 */
export function forgeRunMuteOffer(
  automation: ForgeTargetAutomation | null,
  leftOut: ReadonlySet<string>,
): MuteOffer | null {
  if (!automation) return null;
  return mutePlanOf(
    automation,
    (objectApiName, write) =>
      !leftOut.has(objectApiName) && (write === 'insert' || write === 'update'),
  );
}

/**
 * The parts of the target's automation that send emails: one the read was
 * refused whole lists nothing it sends, which is not the same as sending
 * nothing, and the run asks for them all the same.
 */
const SENDING_PARTS: ReadonlySet<ForgeTargetAutomationUnread['part']> = new Set([
  'flows',
  'processes',
  'workflowRules',
]);

/**
 * Whether the target delivers the emails of what still runs, from what Review
 * read, and who sends them: planned on the same writes as the mute's offer, so
 * every update is counted, the mute's plan taken as held once it is ticked,
 * and what the user left out gone. Absent when the read found nothing that
 * sends, and said beside the box when the mute leaves nothing to.
 */
const ReviewEmails: React.FC<{
  reading: EmailDeliverability | undefined;
  automation: ForgeTargetAutomation;
  leftOut: ReadonlySet<string>;
  plan: Pick<MutePlan, 'assign'> | undefined;
  org: string | undefined;
}> = ({ reading, automation, leftOut, plan, org }) => {
  const { t } = useTranslation();
  const applyAssignmentRules = useForgeStore((s) => s.config?.applyAssignmentRules === true);
  if (reading === undefined || org === undefined) return null;
  const writes = (objectApiName: string, write: string): boolean =>
    !leftOut.has(objectApiName) && (write === 'insert' || write === 'update');
  const sendersOf = (held: Pick<MutePlan, 'assign'> | undefined) =>
    emailSendersOf(stillRunningOf(automation, held, writes), { writes, applyAssignmentRules });
  const senders = sendersOf(plan);
  const unlisted = automation.unread.some(({ part }) => SENDING_PARTS.has(part));
  if (senders.length === 0 && !unlisted) {
    return plan !== undefined && sendersOf(undefined).length > 0 ? (
      <p data-testid="automation-deliverability-quiet" className="text-text-secondary">
        {t('runResults.deliverability.quiet')}
      </p>
    ) : null;
  }
  return (
    <RunDeliverabilityLine
      reading={reading}
      senders={senders}
      unlisted={unlisted}
      org={org}
      testId="automation-deliverability"
      className="rounded-sm border border-subtle bg-surface-2 p-2 text-text-primary"
    />
  );
};

/** Props for {@link ReviewAutomationTab}. */
export interface ReviewAutomationTabProps {
  /** What the target runs, once `forge:automation:response` answered; null before. */
  automation: ForgeTargetAutomation | null;
  /** Message from `forge:automation:error`, when the read could not run at all. */
  error?: string | null;
  /**
   * The objects the user has left out of the run since the read: what the
   * target runs on them no longer fires, and is not shown.
   */
  leftOut?: ReadonlySet<string>;
  /**
   * The target org and the user the run writes as, whom the command that
   * assigns a bypass names; without them, the permission set is named and no
   * command is shown.
   */
  target?: BypassTarget;
  /**
   * Read the target's automation again, as it stands now. The tab shows the
   * read Review made as it opened: a permission set assigned since — the
   * command the bypass assistant copied, run once a question about what fires
   * was declined — showed as not held until Review was opened again. Without
   * it, nothing offers to.
   */
  onReadAgain?: () => void;
  /** The read asked for with {@link onReadAgain} is on its way. */
  readingAgain?: boolean;
  /**
   * The mute of the target's automation the run would make, planned from
   * this read (`forgeRunMuteOffer`), and whether it is ticked, in the run's
   * column beside Execute: what it keeps quiet sends no email.
   */
  mute?: {
    offer: MuteOffer | null;
    checked: boolean;
    /** The target org, as the user knows it. */
    org: string;
  };
}

/**
 * Automation tab within the Forge Review phase: what the target org runs on
 * the records the run writes, write by write — its record-triggered flows,
 * Apex triggers, processes and workflow rules, what of them sends messages
 * or runs once the save is committed — its assignment and duplicate rules,
 * and what keeps a flow from starting for the user the run writes as, with
 * the permission set that would give that user a bypass it does not hold.
 *
 * A clone fired the target's flows on every record it created, emails and
 * text messages among them, and nothing said so before the run. The request
 * lives in ForgeReview, sent as Review opens with the metadata diff, and
 * again when the user asks; the props carry its outcome.
 */
export const ReviewAutomationTab: React.FC<ReviewAutomationTabProps> = ({
  automation,
  error = null,
  leftOut = new Set<string>(),
  target,
  onReadAgain,
  readingAgain = false,
  mute,
}) => {
  const { t } = useTranslation();
  const readAgain = onReadAgain ? (
    <ReadAgainButton
      label={t('orgAutomation.readAgain')}
      onReadAgain={onReadAgain}
      reading={readingAgain}
      testId="automation-read-again"
      className="shrink-0"
    />
  ) : null;

  if (error) {
    return (
      <div data-testid="review-automation-tab" className="flex flex-col items-center gap-2 py-4">
        <p data-testid="automation-error" className="text-xs text-status-error text-center">
          {withoutItsStatement(error)}
        </p>
        {readAgain}
      </div>
    );
  }

  if (!automation) {
    return (
      <div data-testid="review-automation-tab" className="py-4">
        <p data-testid="automation-loading" className="text-xs text-text-secondary text-center">
          {t('forgeRun.review.automation.loading')}
        </p>
      </div>
    );
  }

  const objects = automation.objects.filter((object) => !leftOut.has(object.objectApiName));
  const written = automation.objectsRead.filter((name) => !leftOut.has(name)).length;
  const held = heldBypassPermissionsOf({ objects });
  const toAssign = bypassPermissionsOf({ objects }).filter((name) => !held.includes(name));
  // A part that could not be read leaves "nothing runs" unsaid: nothing was
  // seen there, which is not the same.
  const blind = blindedBy(automation.unread);
  // Of a sandbox, its integrations that still name production, when what the
  // run writes fires something that may call them.
  const endpoints = productionEndpointsToSay({ ...automation, objects });
  const definitionsNotRead = automation.definitionsNotRead ?? 0;
  // Where the bound left start conditions unread: how many alone did not say
  // which objects' flows went unjudged.
  const notReadOn = (automation.conditionsNotReadOn ?? []).filter(
    (object) => !leftOut.has(object.objectApiName),
  );

  return (
    <div data-testid="review-automation-tab" className="flex flex-col gap-2 text-xs">
      <p data-testid="automation-summary" className="text-text-secondary">
        {objects.length > 0
          ? t('forgeRun.review.automation.intro')
          : blind
            ? t('forgeRun.review.automation.nothingSeen')
            : t('forgeRun.review.automation.none', { count: written })}
      </p>
      <ReviewEmails
        reading={automation.deliverability}
        automation={automation}
        leftOut={leftOut}
        plan={mute?.checked && mute.offer && mute.offer !== 'atStart' ? mute.offer : undefined}
        org={mute?.org || (target ? orgDisplayName(target) : undefined)}
      />
      {toAssign.length > 0 && (
        <div
          data-testid="automation-bypass"
          className="rounded-sm border border-subtle bg-surface-2 p-2 text-text-primary"
        >
          <p>
            {t('orgAutomation.bypassHint', {
              count: toAssign.length,
              names: toAssign.join(', '),
            })}
          </p>
          <BypassAssistant
            assignments={bypassAssignmentsOf(automation, toAssign)}
            {...(target ? { target } : {})}
            {...(onReadAgain ? { onReadAgain, readingAgain } : {})}
          />
        </div>
      )}
      {held.length > 0 && (
        <p
          data-testid="automation-bypass-held"
          className="rounded-sm border border-subtle bg-surface-2 p-2 text-text-primary"
        >
          {t('forgeRun.review.automation.bypassHeld', {
            count: held.length,
            names: held.join(', '),
          })}
        </p>
      )}
      {objects.map((object) => (
        <section
          key={object.objectApiName}
          data-testid={`automation-object-${object.objectApiName}`}
          aria-labelledby={`automation-object-${object.objectApiName}-name`}
          className="rounded-sm border border-subtle p-2"
        >
          <h3
            id={`automation-object-${object.objectApiName}-name`}
            className="mb-1 font-medium text-text-primary"
          >
            {object.objectApiName}
          </h3>
          {automationByWrite(object).map(({ write, fired }) => (
            <div
              key={write}
              data-testid={`automation-${object.objectApiName}-${write}`}
              className="mt-1"
            >
              <p className="font-medium text-text-secondary">{t(WRITE_KEYS[write])}</p>
              <ul className="ml-3 flex list-disc flex-col gap-0.5">
                {fired.map((entry) => (
                  <FiredEntry
                    key={`${entry.kind}-${entry.flow?.apiName ?? entry.name}`}
                    entry={entry}
                    write={write}
                  />
                ))}
              </ul>
            </div>
          ))}
          <ObjectRules object={object} />
        </section>
      ))}
      <ChangeEventsLine
        changeEvents={automation.changeEvents}
        org={mute?.org || (target ? orgDisplayName(target) : '')}
        leftOut={leftOut}
        testId="automation-change-events"
        className="rounded-sm border border-subtle p-2 text-text-primary"
      />
      <RemovalRisks automation={automation} leftOut={leftOut} blind={blind} />
      {automation.conditionsNotRead > 0 && (
        <p data-testid="automation-not-read" className="text-text-secondary">
          {t('forgeRun.review.automation.notRead', {
            count: automation.conditionsNotRead,
            bound: automation.conditionsBound,
          })}
          {notReadOn.length > 0 && (
            <>
              {' '}
              {t('forgeRun.review.automation.notReadOn', {
                objects: notReadOn
                  .map(({ objectApiName, flows }) => `${objectApiName} (${formatNumber(flows)})`)
                  .join(', '),
              })}
            </>
          )}
        </p>
      )}
      {definitionsNotRead > 0 && (
        <p data-testid="automation-definitions-not-read" className="text-text-secondary">
          {t('forgeRun.review.automation.notReadDefinitions', {
            count: definitionsNotRead,
            bound: automation.definitionsBound ?? 0,
          })}
        </p>
      )}
      {automation.unread.map((unread) => (
        <p
          key={unread.part}
          data-testid={`automation-unread-${unread.part}`}
          className="text-status-warning"
        >
          {t(UNREAD_KEYS[unread.part], { reason: unread.reason })}
        </p>
      ))}
      {/* What of a sandbox still names production, which what runs may call. */}
      {endpoints !== undefined && (
        <ProductionEndpointsLine
          endpoints={endpoints}
          org={mute?.org || (target ? orgDisplayName(target) : '')}
          testId="automation-endpoints"
          className="rounded-sm border border-subtle bg-surface-2 p-2 text-text-primary"
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p data-testid="automation-cost" className="text-text-secondary">
          {t('forgeRun.review.automation.cost', { count: automation.requests })}
        </p>
        {readAgain}
      </div>
    </div>
  );
};

/** What may refuse a removal of the run's records, by its kind. */
const REMOVAL_RISK_KEYS: Readonly<Record<ForgeRemovalRisk['kind'], string>> = {
  flow: 'forgeRun.review.automation.removalFlow',
  trigger: 'forgeRun.review.automation.removalTrigger',
  packageTrigger: 'forgeRun.review.automation.removalPackageTrigger',
  lock: 'forgeRun.review.automation.removalLock',
};

/**
 * What may refuse a removal of the records the run creates, said before the
 * run, where no confirmation may come to say it: the flows before a delete,
 * the Apex triggers on one — a managed package's apart — and the objects
 * whose records lock past Draft. Once everything was read and none was found,
 * it says so; a part that could not be read leaves that unsaid.
 */
const RemovalRisks: React.FC<{
  automation: ForgeTargetAutomation;
  leftOut: ReadonlySet<string>;
  blind: boolean;
}> = ({ automation, leftOut, blind }) => {
  const { t } = useTranslation();
  const risks = removalRisksOf(automation, leftOut);
  if (risks.length === 0) {
    return blind ? null : (
      <p data-testid="automation-removal-none" className="text-text-secondary">
        {t('forgeRun.review.automation.removalNone')}
      </p>
    );
  }
  return (
    <div
      data-testid="automation-removal"
      className="rounded-sm border border-subtle bg-surface-2 p-2 text-text-primary"
    >
      <p className="font-medium">{t('forgeRun.review.automation.removalRisks')}</p>
      <ul className="ml-3 flex list-disc flex-col gap-0.5">
        {risks.map((risk) => (
          <li key={`${risk.objectApiName}-${risk.kind}-${risk.name ?? ''}`}>
            {t(REMOVAL_RISK_KEYS[risk.kind], { object: risk.objectApiName, name: risk.name })}
          </li>
        ))}
      </ul>
    </div>
  );
};

/**
 * The assignment rule and the duplicate rules of an object: whether the run
 * lets the first apply, and what the second still refuse.
 *
 * Whether the rules apply is the run's choice (`ForgeConfig.applyAssignmentRules`),
 * made here, beside the rule it lets through: the panel had no control for it,
 * and a run started from it could only keep the owners it set. Off unless
 * turned on, and for every object the run writes at once.
 */
const ObjectRules: React.FC<{ object: ForgeTargetObjectAutomation }> = ({ object }) => {
  const { t } = useTranslation();
  const hasConfig = useForgeStore((s) => s.config !== null);
  const applyAssignmentRules = useForgeStore((s) => s.config?.applyAssignmentRules === true);
  const updateConfig = useForgeStore((s) => s.updateConfig);
  const assignment = object.assignmentRules ?? [];
  const duplicates = object.duplicateRules ?? [];
  if (assignment.length === 0 && duplicates.length === 0) return null;
  const setApply = (apply: boolean): void =>
    updateConfig((config) => {
      const next = { ...config };
      if (apply) next.applyAssignmentRules = true;
      else delete next.applyAssignmentRules;
      return next;
    });
  // Under a heading of their own: listed straight after the writes, they read
  // as one more thing the last write fires.
  return (
    <div data-testid={`automation-${object.objectApiName}-rules`} className="mt-1">
      <p className="font-medium text-text-secondary">{t('forgeRun.review.automation.rules')}</p>
      <ul className="ml-3 flex list-disc flex-col gap-0.5">
        {assignment.map((rule) => (
          <li key={`assignment-${rule.name}`} className="text-text-primary">
            {t('forgeRun.review.automation.assignmentRule', { name: rule.name })}
            <span className="block text-text-secondary">
              {applyAssignmentRules
                ? t('forgeRun.review.automation.assignmentApplied')
                : t('forgeRun.review.automation.assignmentNotApplied')}
            </span>
            {hasConfig && (
              <label className="mt-0.5 flex items-start gap-2">
                <input
                  type="checkbox"
                  data-testid={`automation-${object.objectApiName}-apply-assignment`}
                  checked={applyAssignmentRules}
                  onChange={(e) => setApply(e.target.checked)}
                  className="mt-0.5"
                />
                <span>{t('forgeRun.review.automation.assignmentApply')}</span>
              </label>
            )}
          </li>
        ))}
        {duplicates.length > 0 && (
          <li className="text-text-primary">
            {t('forgeRun.review.automation.duplicateRules', {
              count: duplicates.length,
              names: duplicates.map((rule) => rule.name).join(', '),
            })}
            <span className="block text-text-secondary">
              {t('forgeRun.review.automation.duplicateNote')}
            </span>
          </li>
        )}
      </ul>
    </div>
  );
};

/** A duration in the panel's language: "2 days", "2 jours", "2 日". */
function durationOf(offset: number, unit: string): string {
  const size = Math.abs(offset);
  const intlUnit = OFFSET_UNITS[unit];
  return intlUnit
    ? new Intl.NumberFormat(uiLocale(), {
        style: 'unit',
        unit: intlUnit,
        unitDisplay: 'long',
      }).format(size)
    : `${size} ${unit}`;
}

/** What runs of a flow once the save is committed, one path a line. */
const PathLine: React.FC<{ path: ForgeFlowPath }> = ({ path }) => {
  const { t } = useTranslation();
  let text: string;
  if (path.kind === 'async') {
    text = t('forgeRun.review.automation.pathAsync');
  } else if (path.offset === undefined || path.unit === undefined) {
    text = t('forgeRun.review.automation.pathScheduled');
  } else {
    const duration = durationOf(path.offset, path.unit);
    text =
      path.field === undefined
        ? t('forgeRun.review.automation.pathScheduledAfterSave', { duration })
        : path.offset < 0
          ? t('forgeRun.review.automation.pathScheduledBeforeField', {
              duration,
              field: path.field,
            })
          : t('forgeRun.review.automation.pathScheduledAfterField', {
              duration,
              field: path.field,
            });
  }
  return <span className="block text-text-secondary">{text}</span>;
};

/** One flow, trigger, process or rule a write fires, with when it runs and what keeps it quiet. */
const FiredEntry: React.FC<{ entry: ForgeAutomationFired; write: ForgeRunWrite }> = ({
  entry,
  write,
}) => {
  const { t } = useTranslation();
  const flow = entry.flow;
  const permissions = flow?.permissions ?? [];
  const switches = flow?.switches ?? [];
  const messages = flow?.messages ?? [];
  const paths = flow?.paths ?? [];
  const startBypass = permissions.filter((p) => p.bypass && p.where !== 'decision');
  const decisionBypass = permissions.filter((p) => p.bypass && p.where === 'decision');
  const named = permissions.filter((p) => !p.bypass && p.where !== 'decision').map((p) => p.name);
  const tested = [
    ...permissions.filter((p) => !p.bypass && p.where === 'decision').map((p) => p.name),
    ...switches.filter((s) => !s.bypass).map((s) => s.reference),
  ];
  const bypassing = [...startBypass, ...decisionBypass];
  const heldNames = bypassing.filter((p) => p.held === true).map((p) => p.name);
  const notHeldNames = bypassing.filter((p) => p.held === false).map((p) => p.name);
  const when = WHEN_KEYS[write === 'delete' ? 'delete' : 'save'][entry.when];
  const isFlow = entry.kind === 'flow';
  return (
    <li className="text-text-primary">
      {t(KIND_KEYS[entry.kind], { name: entry.name })}
      <span className="text-text-secondary"> · {t(when)}</span>
      {messages.length > 0 && (
        <>
          {' '}
          <Badge variant="warning" data-testid="automation-sends-messages">
            {t('forgeRun.review.automation.sendsMessages')}
          </Badge>
        </>
      )}
      {messages.map((message, index) => (
        <span key={`message-${index}`} className="block text-text-secondary">
          {message.production !== undefined
            ? t('forgeRun.review.automation.messageOutboundProduction', {
                name: message.name,
                url: message.production.url,
              })
            : t(MESSAGE_KEYS[message.kind], { name: message.name })}
        </span>
      ))}
      {paths.map((path, index) => (
        <PathLine key={`path-${index}`} path={path} />
      ))}
      {startBypass.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.notFor', {
            count: startBypass.length,
            names: startBypass.map((p) => p.name).join(', '),
          })}
        </span>
      )}
      {decisionBypass.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.notForDecision', {
            count: decisionBypass.length,
            names: decisionBypass.map((p) => p.name).join(', '),
          })}
        </span>
      )}
      {switches
        .filter((s) => s.bypass)
        .map((s) => (
          <span
            key={`switch-${s.where}-${s.reference}-${s.value ?? ''}`}
            className="block text-text-secondary"
          >
            {t(
              s.where === 'decision'
                ? s.value === undefined
                  ? 'forgeRun.review.automation.switchDecisionTrue'
                  : 'forgeRun.review.automation.switchDecisionValue'
                : s.value === undefined
                  ? 'forgeRun.review.automation.switchStartTrue'
                  : 'forgeRun.review.automation.switchStartValue',
              { reference: s.reference, value: s.value },
            )}
          </span>
        ))}
      {heldNames.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.heldBy', {
            count: heldNames.length,
            names: heldNames.join(', '),
          })}
        </span>
      )}
      {notHeldNames.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.notHeldBy', {
            count: notHeldNames.length,
            names: notHeldNames.join(', '),
          })}
        </span>
      )}
      {entry.keptQuiet && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.keptQuiet')}
        </span>
      )}
      {named.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.named', { count: named.length, names: named.join(', ') })}
        </span>
      )}
      {tested.length > 0 && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.decisionsTest', {
            count: tested.length,
            names: tested.join(', '),
          })}
        </span>
      )}
      {flow?.condition === 'notRead' && (
        <span className="block text-text-secondary">
          {t(
            isFlow
              ? 'forgeRun.review.automation.conditionNotRead'
              : 'forgeRun.review.automation.definitionNotRead',
          )}
        </span>
      )}
      {flow?.condition === 'unreadable' && (
        <span className="block text-text-secondary">
          {flow.hiddenByPackage !== undefined
            ? t('forgeRun.review.automation.hiddenByPackage', { package: flow.hiddenByPackage })
            : t(
                isFlow
                  ? 'forgeRun.review.automation.conditionUnreadable'
                  : 'forgeRun.review.automation.definitionUnreadable',
              )}
        </span>
      )}
      {flow?.callsUnread !== undefined && (
        <span className="block text-text-secondary">
          {t('forgeRun.review.automation.callsUnread', {
            count: flow.callsUnread.length,
            names: flow.callsUnread
              .map(({ name, hiddenByPackage }) =>
                hiddenByPackage === undefined
                  ? name
                  : t('forgeRun.review.automation.callHiddenByPackage', {
                      name,
                      package: hiddenByPackage,
                    }),
              )
              .join(', '),
          })}
        </span>
      )}
    </li>
  );
};
