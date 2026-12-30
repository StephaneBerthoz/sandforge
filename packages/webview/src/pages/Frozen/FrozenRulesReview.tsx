import React, { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCheck, Wand2 } from 'lucide-react';
import type { TFunction } from 'i18next';
import type {
  BaseMessage,
  FrozenRuleReviewRow,
  FrozenRulesApproveResult,
  FrozenRulesDraftResult,
  FrozenRulesFileInfo,
} from '@sandforge/shared';

import { Button } from '../../components/ui/Button';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useMessageListener } from '../../hooks/useMessageBus';
import { localInstant } from '../../utils/formatters';
import type { FrozenErrorPayload } from './frozenErrorWords';
import { useFrozenErrorWords } from './useFrozenBridge';

/** Props for {@link FrozenRulesReview}. */
export interface FrozenRulesReviewProps {
  /** The rules file as `frozen:status` read it; nothing is drawn before it is read. */
  rules: FrozenRulesFileInfo | undefined;
  /** The org the selection reads, which a draft and an approval read again. */
  sourceOrgId: string;
  /** Whether a selection was run: a draft is for the objects it reaches. */
  selected: boolean;
  /** Ids of what says why a draft or an approval cannot run now: no source, a configuration not saved. */
  heldBy: string | undefined;
  /** Read the status again once the file is written. */
  onChanged: () => void;
}

/** A draft reads the org's describes and classification, and the graph when it has to discover it. */
const DRAFT_TIMEOUT_MS = 300_000;

const cell = 'py-1 pr-3 text-left align-top';
const headerCell = `${cell} font-medium text-text-secondary`;

/** Why a draft gave a rule, in the interface language; nothing for a rule written by hand. */
function basisText(t: TFunction, rule: FrozenRuleReviewRow): string {
  return rule.basis !== undefined ? t(`frozen.rulesReview.basis.${rule.basis}`) : '';
}

/**
 * The rules file drawn from the org and reviewed field by field: a draft of a
 * rule for each field of the objects the selection reaches — from the org's
 * classification, the personal data detector and the fields' types, nothing
 * of what the records hold —, each object's rules with why each was drafted,
 * and the keeps it proposed, ticked to be approved in one click.
 *
 * The page offered an empty file and a link to its format: amounts, dates and
 * checkboxes were cleared until someone wrote `Object.Field` with `keep` and
 * `approved: true` by hand, field by field, and nothing read how the org
 * classifies its fields. An approval reads the org again first, and approves
 * no field it classifies or the detector names.
 */
export const FrozenRulesReview: React.FC<FrozenRulesReviewProps> = ({
  rules,
  sourceOrgId,
  selected,
  heldBy,
  onChanged,
}) => {
  const { t } = useTranslation();
  const ids = {
    draftHint: useId(),
    approveHint: useId(),
    needsSelection: useId(),
    rows: useId(),
  };
  const draft = useBridgeMutation<FrozenRulesDraftResult>('frozen:rules:draft', {
    errorType: 'frozen:rules:draft:error',
    timeoutMs: DRAFT_TIMEOUT_MS,
  });
  const approve = useBridgeMutation<FrozenRulesApproveResult>('frozen:rules:approve', {
    errorType: 'frozen:rules:approve:error',
    timeoutMs: DRAFT_TIMEOUT_MS,
  });
  /*
   * A refusal of the draft, said in the interface language as the extraction's
   * is, for the request it answers. The mutation holds the host's English,
   * written for the command line: "name A as the source", where the panel's
   * field is Source org.
   */
  const wordError = useFrozenErrorWords();
  const [draftWords, setDraftWords] = useState<{ requestId: string; words: string }>();
  useMessageListener('frozen:rules:draft:error', (msg: BaseMessage) => {
    const { requestId } = draft;
    if (requestId === null || msg.correlationId !== requestId) return;
    const words = wordError((msg as BaseMessage & { payload?: FrozenErrorPayload }).payload);
    setDraftWords(words === undefined ? undefined : { requestId, words });
  });
  const draftError =
    draft.error !== null && draftWords?.requestId === draft.requestId
      ? draftWords.words
      : draft.error;
  /** The proposals left unticked: every one is ticked until someone unticks it. */
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const drafted = draft.data;
  const approved = approve.data;
  useEffect(() => {
    if (drafted !== null || approved !== null) onChanged();
  }, [drafted, approved, onChanged]);

  const review = useMemo(
    () => (rules?.found === true && rules.invalid === undefined ? (rules.review ?? []) : []),
    [rules],
  );
  const proposed = useMemo(
    () =>
      review.flatMap((object) =>
        object.rules
          .filter((rule) => rule.status === 'proposed')
          .map((rule) => `${object.objectApiName}.${rule.field}`),
      ),
    [review],
  );
  const ticked = proposed.filter((key) => !unticked.has(key));

  if (!rules) return null;
  const canRun = sourceOrgId !== '' && selected && heldBy === undefined;
  const held = [heldBy, !selected ? ids.needsSelection : undefined].filter(Boolean).join(' ');
  const toggle = (key: string, tick: boolean): void => {
    setUnticked((previous) => {
      const next = new Set(previous);
      if (tick) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const howMany = (basis: keyof FrozenRulesDraftResult['addedByBasis']): number =>
    drafted?.addedByBasis[basis] ?? 0;

  return (
    <div className="flex flex-col gap-2" data-testid="frozen-rules-review">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={<Wand2 className="w-3 h-3" />}
          loading={draft.loading}
          disabled={!canRun}
          focusableWhenDisabled
          aria-describedby={[ids.draftHint, held].filter(Boolean).join(' ')}
          onClick={() => draft.mutate({ sourceOrgId })}
          data-testid="frozen-rules-draft"
        >
          {t('frozen.rulesReview.draft')}
        </Button>
        <span id={ids.draftHint} className="text-[11px] text-text-secondary">
          {t('frozen.rulesReview.draftHint')}
        </span>
      </div>
      {!selected && (
        <p
          id={ids.needsSelection}
          className="text-[11px] text-text-secondary"
          data-testid="frozen-rules-needs-selection"
        >
          {t('frozen.rulesReview.needsSelection')}
        </p>
      )}
      {drafted && (
        <div role="status" className="flex flex-col gap-0.5 text-[11px]">
          <p className="text-status-success" data-testid="frozen-rules-drafted">
            {t('frozen.rulesReview.drafted', {
              count: Object.values(drafted.addedByBasis).reduce((sum, n) => sum + (n ?? 0), 0),
              path: drafted.rulesPath,
              version: drafted.rulesVersion,
              objects: drafted.objects,
              ruled: drafted.alreadyRuled,
            })}
          </p>
          <p className="text-text-secondary" data-testid="frozen-rules-drafted-counts">
            {t('frozen.rulesReview.draftedCounts', {
              personal: howMany('classification') + howMany('detector') + howMany('address'),
              text: howMany('text'),
              company: howMany('company'),
              value: howMany('value'),
              other: howMany('other'),
            })}
          </p>
          {/* The sentence of `PersonObjectsLine`, written here: that file would be
              one more for this page to fetch before it paints. */}
          {drafted.personObjects && drafted.personObjects.length > 0 && (
            <p className="text-text-secondary" data-testid="frozen-rules-person-objects">
              {t('runResults.personObjects', {
                count: drafted.personObjects.length,
                fields: drafted.personObjects.map((object) => `${object}.Name`).join(', '),
              })}
            </p>
          )}
          {drafted.keptButPersonal.length > 0 && (
            <p className="text-status-warning" data-testid="frozen-rules-kept-but-personal">
              {t('frozen.rulesReview.keptButPersonal', {
                fields: drafted.keptButPersonal.join(', '),
              })}
            </p>
          )}
          {drafted.unread.length > 0 && (
            <p className="text-status-warning" data-testid="frozen-rules-unread">
              {t('frozen.rulesReview.unread', {
                objects: drafted.unread.map((u) => `${u.objectApiName} (${u.message})`).join(', '),
              })}
            </p>
          )}
        </div>
      )}
      {draftError && (
        <p
          role="alert"
          className="text-[11px] text-status-error"
          data-testid="frozen-rules-draft-error"
        >
          {t('frozen.rulesReview.draftFailed', { reason: draftError })}
        </p>
      )}
      {review.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="frozen-rules-objects">
          {proposed.length > 0 && (
            <p className="text-[11px] text-status-warning" data-testid="frozen-rules-pending">
              {t('frozen.rulesReview.pending', { count: proposed.length })}
            </p>
          )}
          {review.map((object) => {
            const waiting = object.rules.filter((rule) => rule.status === 'proposed').length;
            return (
              <details
                key={object.objectApiName}
                className="flex flex-col gap-1"
                data-testid={`frozen-rules-object-${object.objectApiName}`}
              >
                <summary className="cursor-pointer text-xs font-medium text-text-primary">
                  {t('frozen.rulesReview.objectSummary', {
                    object: object.objectApiName,
                    count: object.rules.length,
                  })}
                  {waiting > 0 && ` · ${t('frozen.rulesReview.objectPending', { count: waiting })}`}
                </summary>
                <table className="w-full text-xs mt-1">
                  <thead>
                    <tr className="border-b border-(--sf-border)">
                      <th scope="col" className={headerCell}>
                        {t('frozen.rulesReview.columns.field')}
                      </th>
                      <th scope="col" className={headerCell}>
                        {t('frozen.rulesReview.columns.rule')}
                      </th>
                      <th scope="col" className={headerCell}>
                        {t('frozen.rulesReview.columns.why')}
                      </th>
                      <th scope="col" className={headerCell}>
                        {t('frozen.rulesReview.columns.approval')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {object.rules.map((rule) => {
                      const key = `${object.objectApiName}.${rule.field}`;
                      // Its name the field and what the box says, as both read on the row.
                      const rowId = `${ids.rows}-${key}`;
                      return (
                        <tr
                          key={rule.field}
                          className="border-b border-(--sf-border) last:border-0"
                          data-testid={`frozen-rule-${key}`}
                        >
                          <th
                            scope="row"
                            id={`${rowId}-field`}
                            className={`${cell} font-mono font-normal text-text-primary`}
                          >
                            {rule.field}
                          </th>
                          <td className={`${cell} font-mono text-text-primary`}>
                            {rule.status === 'ruled' ? rule.generator : 'keep'}
                          </td>
                          <td className={`${cell} text-text-secondary`}>{basisText(t, rule)}</td>
                          <td className={`${cell} text-text-secondary`}>
                            {rule.status === 'proposed' ? (
                              <label className="flex items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={!unticked.has(key)}
                                  onChange={(e) => toggle(key, e.target.checked)}
                                  aria-labelledby={`${rowId}-field ${rowId}-status`}
                                  data-testid={`frozen-rule-approve-${key}`}
                                />
                                <span id={`${rowId}-status`}>
                                  {t('frozen.rulesReview.status.proposed')}
                                </span>
                              </label>
                            ) : rule.status === 'approved' ? (
                              rule.approvedBy !== undefined ? (
                                t('frozen.rulesReview.status.approvedBy', {
                                  by: rule.approvedBy,
                                  at: localInstant(rule.approvedAt ?? ''),
                                })
                              ) : (
                                t('frozen.rulesReview.status.approved')
                              )
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </details>
            );
          })}
          {proposed.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<CheckCheck className="w-3 h-3" />}
                loading={approve.loading}
                disabled={!canRun || ticked.length === 0}
                focusableWhenDisabled
                aria-describedby={[ids.approveHint, held].filter(Boolean).join(' ')}
                onClick={() => approve.mutate({ sourceOrgId, fields: ticked })}
                data-testid="frozen-rules-approve"
              >
                {t('frozen.rulesReview.approve', { count: ticked.length })}
              </Button>
              <span id={ids.approveHint} className="text-[11px] text-text-secondary">
                {t('frozen.rulesReview.approveHint')}
              </span>
            </div>
          )}
        </div>
      )}
      {approved && (
        <div role="status" className="flex flex-col gap-0.5 text-[11px]">
          <p
            className={approved.approved.length > 0 ? 'text-status-success' : 'text-text-secondary'}
            data-testid="frozen-rules-approved"
          >
            {approved.approved.length > 0
              ? t('frozen.rulesReview.approved', {
                  count: approved.approved.length,
                  by: approved.approvedBy,
                  path: approved.rulesPath,
                  version: approved.rulesVersion,
                })
              : t('frozen.rulesReview.approvedNone')}
          </p>
          {approved.personal.length > 0 && (
            <p className="text-status-warning" data-testid="frozen-rules-left-personal">
              {t('frozen.rulesReview.leftPersonal', { fields: approved.personal.join(', ') })}
            </p>
          )}
          {approved.unread.length > 0 && (
            <p className="text-status-warning" data-testid="frozen-rules-left-unread">
              {t('frozen.rulesReview.leftUnread', { fields: approved.unread.join(', ') })}
            </p>
          )}
          {approved.notProposed.length > 0 && (
            <p className="text-status-warning" data-testid="frozen-rules-left-not-proposed">
              {t('frozen.rulesReview.leftNotProposed', { fields: approved.notProposed.join(', ') })}
            </p>
          )}
        </div>
      )}
      {approve.error && (
        <p
          role="alert"
          className="text-[11px] text-status-error"
          data-testid="frozen-rules-approve-error"
        >
          {t('frozen.rulesReview.approveFailed', { reason: approve.error })}
        </p>
      )}
    </div>
  );
};
