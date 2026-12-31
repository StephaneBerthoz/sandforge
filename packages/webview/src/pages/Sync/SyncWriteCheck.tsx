import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  DATA_STORAGE_NOT_TOLD,
  linkedPastCopies,
  orgDisplayName,
  type SyncLinkedToCopies,
  type SyncWriteCheck as WriteCheck,
  type SyncWriteOrder,
} from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { ReadAsNotice } from '../../components/ui/ReadAsNotice';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { formatNumber } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { runTimeText } from '../../utils/runTime';
import { storageCountedWords } from '../../utils/storageCounted';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { moveText } from './syncMoveText';

/** Megabytes as the run says them: rounded up, two decimals under 10 MB. */
function megabytes(value: number): string {
  if (value <= 0) return '0';
  const factor = value < 10 ? 100 : 10;
  return formatNumber(Math.ceil(value * factor - 1e-9) / factor);
}

/** Props for {@link SyncWriteCheckCard}. */
export interface SyncWriteCheckCardProps {
  /** What a run would be held to before its first write, as the simulation measured it. */
  check?: WriteCheck;
  /** Why the records could not be counted, when they could not. */
  unread?: string;
  /** The order the run writes the objects in. */
  order?: SyncWriteOrder;
  /** The two orgs simulated: Compare, opened from here, opens on them. */
  pair?: { sourceOrgId: string; targetOrgId: string };
}

/**
 * What a run would meet before its first write, in a simulation's results:
 * the order it writes the objects in, the records it writes, the data
 * storage they take and the emails the target's automation sends for them,
 * against what the target has left, and whether the run writes, asks first
 * or is refused — the checks Forge, Seed and Autopilot hold their runs to,
 * which Sync had none of.
 */
export const SyncWriteCheckCard: React.FC<SyncWriteCheckCardProps> = ({
  check,
  unread,
  order,
  pair,
}) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const source = useOrgStore((s) => s.orgs.find((org) => org.id === pair?.sourceOrgId));
  if (!check && unread === undefined && !order) return null;
  const limitWords = (limit: 'SingleEmail' | 'DailyWorkflowEmails'): string =>
    limit === 'SingleEmail' ? t('common.emailLimit.single') : t('common.emailLimit.workflow');
  // A simulation that would write none of what it counts says 0 as its
  // total, and what it counted as not written.
  const notWritten = check?.notWritten ?? 0;
  const counted = check && check.total > 0 ? check.total : notWritten;

  const storageLine = (storage: WriteCheck['storage']): string => {
    const estimate = megabytes(storage.estimateMB);
    // A Standard User's limits leave the storage out: said in the page's
    // language, not in the English reason the command line prints.
    if (storage.verdict === 'unread' && storage.unread === DATA_STORAGE_NOT_TOLD) {
      return t('sync.writeCheck.storage.notTold', { estimate });
    }
    if (storage.verdict === 'unread') {
      return t('sync.writeCheck.storage.unread', { estimate, reason: storage.unread ?? '' });
    }
    const figures = {
      estimate,
      remaining: formatNumber(storage.remainingMB ?? 0),
      max: formatNumber(storage.maxMB ?? 0),
    };
    // What the gate took off what the target says before it judged the
    // records: what runs from this machine wrote to it that it has not
    // counted yet, and the half MB of the rounding when it alone decided.
    const counted = storageCountedWords(storage, (key, options) => t(key, options), megabytes);
    if (storage.verdict === 'exceeds') {
      return t('sync.writeCheck.storage.exceeds', figures) + counted;
    }
    if (storage.verdict === 'near') return t('sync.writeCheck.storage.near', figures) + counted;
    return t('sync.writeCheck.storage.fits', figures) + counted;
  };

  return (
    <Card data-testid="sync-write-check">
      <CardHeader title={t('sync.writeCheck.title')} />
      <CardBody>
        <div className="flex flex-col gap-1 text-xs text-text-primary">
          {order && order.objects.length > 1 && (
            <p data-testid="sync-write-check-order">
              {t('sync.writeCheck.order', { objects: listWords(order.objects, (key) => t(key)) })}
            </p>
          )}
          {order?.moved.map((move) => (
            <p key={move.objectApiName} className="text-text-secondary">
              {move.objectApiName}
              {' — '}
              {moveText(t, move)}
            </p>
          ))}
          {order?.cycles.map((cycle) => (
            <p key={cycle.join(',')} className="text-text-secondary">
              {t('sync.reviewObjects.cycle', { objects: listWords(cycle, (key) => t(key)) })}
            </p>
          ))}
          {unread !== undefined && (
            <p className="text-status-warning" data-testid="sync-write-check-unread">
              {t('sync.writeCheck.unread', { reason: unread })}
            </p>
          )}
          {check && (
            <>
              <p data-testid="sync-write-check-records">
                {t('sync.writeCheck.records', { count: counted - notWritten })}
                {check.objects.length > 0 &&
                  ` (${check.objects
                    .map(({ objectApiName, rows }) => `${objectApiName} ${formatNumber(rows)}`)
                    .join(', ')})`}
              </p>
              {/* Read as a user without View All Data: the count is of what that user sees. */}
              <ReadAsNotice
                readAs={check.readAs}
                org={orgDisplayName(source, pair?.sourceOrgId ?? '')}
                testId="sync-write-check-read-as"
              />
              {/* Under the count, as the command line says it: what follows it,
                  the storage, the requests and the emails, is measured on all
                  the run counts. Said below them, it spoke of nothing above. */}
              {notWritten > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-not-written">
                  {t('sync.writeCheck.notWritten', {
                    count: notWritten,
                    total: formatNumber(counted),
                  })}
                </p>
              )}
              {check.alreadyCopied > 0 && (
                <p className="text-text-secondary">
                  {t('sync.writeCheck.alreadyCopied', { count: check.alreadyCopied })}
                </p>
              )}
              {linkedPastCopies(check.alreadyLinked ?? 0, check.alreadyLinkedToCopies) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-linked">
                  {t('sync.writeCheck.alreadyLinked', {
                    count: linkedPastCopies(check.alreadyLinked ?? 0, check.alreadyLinkedToCopies),
                  })}
                </p>
              )}
              {check.alreadyLinkedToCopies?.map(({ records, runAt }) => (
                <p
                  key={runAt}
                  className="text-text-secondary"
                  data-testid="sync-write-check-linked-copies"
                >
                  {t('sync.writeCheck.alreadyLinkedToCopy', {
                    count: records,
                    time: runTimeText(t, runAt),
                  })}
                </p>
              ))}
              {(check.overwrites ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-overwrites">
                  {t('sync.writeCheck.overwrites', { count: check.overwrites ?? 0 })}
                </p>
              )}
              {(check.owedLookups ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-owed-lookups">
                  {t('sync.writeCheck.owedLookups', { count: check.owedLookups ?? 0 })}
                </p>
              )}
              {/* Out of the records to write: the role the platform writes
                  with an opportunity, which the run links and sends not. */}
              {(check.rolesLinked ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-roles-linked">
                  {t('sync.writeCheck.rolesLinked', { count: check.rolesLinked ?? 0 })}
                </p>
              )}
              {/* Counted among them, where the rows could not tell them. */}
              {(check.rolesByThePlatform ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-platform-roles">
                  {t('sync.writeCheck.rolesByThePlatform', {
                    count: check.rolesByThePlatform ?? 0,
                  })}
                </p>
              )}
              {/* The relations the platform makes with the contacts, alike. */}
              {(check.relationsLinked ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-relations-linked">
                  {t('sync.writeCheck.relationsLinked', { count: check.relationsLinked ?? 0 })}
                </p>
              )}
              {/* The prices the org holds already. */}
              {(check.pricesLinked ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-prices-linked">
                  {t('sync.writeCheck.pricesLinked', { count: check.pricesLinked ?? 0 })}
                </p>
              )}
              {(check.relationsByThePlatform ?? 0) > 0 && (
                <p
                  className="text-text-secondary"
                  data-testid="sync-write-check-platform-relations"
                >
                  {t('sync.writeCheck.relationsByThePlatform', {
                    count: check.relationsByThePlatform ?? 0,
                  })}
                </p>
              )}
              {/* The tasks it writes for the emails: counted among them, or
                  found by a simulation and out of them. */}
              {(check.tasksByThePlatform ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-platform-tasks">
                  {t('sync.writeCheck.tasksByThePlatform', {
                    count: check.tasksByThePlatform ?? 0,
                  })}
                </p>
              )}
              {(check.tasksLinked ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-tasks-linked">
                  {t('sync.writeCheck.tasksLinked', { count: check.tasksLinked ?? 0 })}
                </p>
              )}
              {(check.emailsTiedLate ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-emails-tied-late">
                  {t('sync.writeCheck.emailsTiedLate', { count: check.emailsTiedLate ?? 0 })}
                </p>
              )}
              {/* The contacts it writes with person accounts, and the accounts
                  the run gives what they hold. */}
              {(check.personContactsLinked ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-person-contacts">
                  {t('sync.writeCheck.personContactsLinked', {
                    count: check.personContactsLinked ?? 0,
                  })}
                </p>
              )}
              {(check.personAccountsUpdated ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-person-accounts">
                  {t('sync.writeCheck.personAccountsUpdated', {
                    count: check.personAccountsUpdated ?? 0,
                  })}
                </p>
              )}
              {counted > 0 && (
                <p
                  className={check.storage.verdict === 'fits' ? undefined : 'text-status-warning'}
                  data-testid="sync-write-check-storage"
                >
                  {storageLine(check.storage)}
                </p>
              )}
              {check.apiRequests && (
                <p
                  className={
                    check.apiRequests.verdict === 'fits' ? undefined : 'text-status-warning'
                  }
                  data-testid="sync-write-check-api"
                >
                  {check.apiRequests.verdict === 'unread'
                    ? t('sync.writeCheck.apiRequests.unread', {
                        estimate: formatNumber(check.apiRequests.estimate),
                        reason: check.apiRequests.unread ?? '',
                      })
                    : t(`sync.writeCheck.apiRequests.${check.apiRequests.verdict}`, {
                        estimate: formatNumber(check.apiRequests.estimate),
                        remaining: formatNumber(check.apiRequests.remaining ?? 0),
                        max: formatNumber(check.apiRequests.max ?? 0),
                      })}
                </p>
              )}
              {(check.apiRequests?.parts?.duplicates ?? 0) > 0 && (
                <p className="text-text-secondary" data-testid="sync-write-check-api-ruled-rows">
                  {t('sync.writeCheck.apiRequests.ruledRows', {
                    count: check.apiRequests?.parts?.duplicates,
                    requests: formatNumber(check.apiRequests?.parts?.duplicates ?? 0),
                  })}
                </p>
              )}
              {/* What the count cannot know before the write: the rows a
                  lock refuses, sent again on their own past it. */}
              {check.apiRequests && (
                <p className="text-text-secondary" data-testid="sync-write-check-api-lock-resends">
                  {t('sync.writeCheck.apiRequests.lockResends')}
                </p>
              )}
              {/* Nor the whole read of the target, sent again past a passing
                  failure, as the run's retry sends it. */}
              {check.apiRequests?.readsAgain !== undefined && (
                <p className="text-text-secondary" data-testid="sync-write-check-api-reads-again">
                  {t('sync.writeCheck.apiRequests.readsAgain', {
                    count: check.apiRequests.readsAgain,
                  })}
                </p>
              )}
              {/* Nor what a delta deletes, told once the rest is written. */}
              {check.apiRequests?.deletionsNotCounted && (
                <p className="text-text-secondary" data-testid="sync-write-check-api-deletions">
                  {t('sync.writeCheck.apiRequests.deletions')}
                </p>
              )}
              {check.emails.map((email) => (
                <p
                  key={email.limit}
                  className={email.verdict === 'fits' ? undefined : 'text-status-warning'}
                  data-testid={`sync-write-check-emails-${email.limit}`}
                >
                  {email.verdict === 'unread'
                    ? t('sync.writeCheck.emails.unread', {
                        limit: limitWords(email.limit),
                        emails: formatNumber(email.emails),
                        reason: email.unread ?? '',
                      })
                    : t(
                        email.verdict === 'exceeds'
                          ? 'sync.writeCheck.emails.exceeds'
                          : 'sync.writeCheck.emails.fits',
                        {
                          limit: limitWords(email.limit),
                          emails: formatNumber(email.emails),
                          remaining: formatNumber(email.remaining ?? 0),
                          max: formatNumber(email.max ?? 0),
                        },
                      )}
                  {email.alertsCounted && ` ${t('sync.writeCheck.emails.alertsCounted')}`}
                </p>
              ))}
              {check.emailsUnread !== undefined && (
                <p className="text-status-warning" data-testid="sync-write-check-emails-unread">
                  {t('sync.writeCheck.emailsUnread', { reason: check.emailsUnread })}
                </p>
              )}
              {/* The host's sentence: it holds what the org or this machine said. */}
              {check.checkpointUnread !== undefined && (
                <p className="text-status-warning" data-testid="sync-write-check-checkpoint-unread">
                  {withoutItsStatement(check.checkpointUnread)}
                </p>
              )}
              {(check.unwritable ?? []).map(({ objectApiName, rows, why, key }) => (
                <p
                  key={objectApiName}
                  className="text-status-warning"
                  data-testid={`sync-write-check-unwritable-${objectApiName}`}
                >
                  {t(`sync.writeCheck.unwritable.${why}`, {
                    object: objectApiName,
                    rows: formatNumber(rows),
                    key,
                  })}
                </p>
              ))}
              {(check.heldBack ?? []).map(({ objectApiName, rows, parent, field, parents }) => {
                // Held back for a record of an object left out, or for a row
                // held back in turn: counted among the records to write, they
                // said a run would write what it would write none of. Each
                // object and lookup with its own rows: named by the first
                // alone, 13 prices were said held back by Pricebook2Id where
                // 9 were by Product2Id.
                const said = (parents ?? [{ parent, field, rows }]).map((one) => {
                  const words = {
                    object: objectApiName,
                    count: one.rows,
                    parent: one.parent,
                    field: one.field,
                  };
                  return (check.unwritable ?? []).some(
                    (object) => object.objectApiName === one.parent,
                  )
                    ? t('sync.writeCheck.heldBack.leftOut', words)
                    : t('sync.writeCheck.heldBack.heldBack', words);
                });
                return (
                  <p
                    key={`held-${objectApiName}`}
                    className="text-status-warning"
                    data-testid={`sync-write-check-held-back-${objectApiName}`}
                  >
                    {said.join(' ')}
                  </p>
                );
              })}
              {(check.unwritable ?? []).length > 0 && (
                <p className="text-text-secondary">{t('sync.writeCheck.unwritable.hint')}</p>
              )}
              {/* An object the target has not is deployed from the source,
                  which no access gives it: the way there, beside the words,
                  on the two orgs simulated. */}
              {(check.unwritable ?? []).some(({ why }) => why === 'notInTarget') && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="self-start"
                  onClick={() =>
                    navigate(
                      'compare',
                      pair
                        ? {
                            compareSourceOrgId: pair.sourceOrgId,
                            compareTargetOrgId: pair.targetOrgId,
                          }
                        : undefined,
                    )
                  }
                  data-testid="sync-write-check-open-compare"
                >
                  {t('sync.writeCheck.unwritable.openCompare')}
                </Button>
              )}
              {check.aboveRecords !== undefined && (
                <p className="text-text-secondary">
                  {t('sync.writeCheck.aboveRecords', {
                    threshold: formatNumber(check.aboveRecords),
                  })}
                </p>
              )}
              <p
                className={
                  check.verdict === 'refused'
                    ? 'font-medium text-status-error'
                    : check.verdict === 'asks'
                      ? 'font-medium text-status-warning'
                      : 'font-medium'
                }
                data-testid="sync-write-check-verdict"
              >
                {check.verdict === 'refused'
                  ? t('sync.writeCheck.verdict.refused')
                  : check.verdict === 'asks'
                    ? t('sync.writeCheck.verdict.asks')
                    : check.verdict === 'nothing'
                      ? t('sync.writeCheck.verdict.nothing')
                      : t('sync.writeCheck.verdict.writes')}
              </p>
            </>
          )}
        </div>
      </CardBody>
    </Card>
  );
};

/** Props for {@link SyncAlreadyCopiedLine}. */
export interface SyncAlreadyCopiedLineProps {
  /** Records an earlier run of the configuration copied, left as they are. */
  count: number;
  /** Whether it is a simulation's: what a run would leave, not what it left. */
  simulated?: boolean;
  /**
   * Whether an earlier run linked them to records the target held rather
   * than copied them: a second run said "already copied" of an account the
   * first had linked.
   */
  linked?: boolean;
  /** Of those linked, the ones linked to a copy an earlier run made, by that run. */
  copies?: readonly SyncLinkedToCopies[];
  /**
   * Whether this run anonymizes what it writes: it reads past those records
   * and replaces nothing in them, as the command line says too
   * (`earlierRunCopies.ts`). Said of the copied ones alone.
   */
  anonymizes?: boolean;
  testId?: string;
}

/**
 * The records of an object an earlier run of a saved configuration copied,
 * which a run leaves as they are rather than inserting them a second time:
 * no refusal, said beside the object's other lines. Of a run that anonymizes,
 * the line says they are not: in the mode everything it named them left as
 * they were, and nobody knew the source's names stayed in them.
 */
export const SyncAlreadyCopiedLine: React.FC<SyncAlreadyCopiedLineProps> = ({
  count,
  simulated = false,
  linked = false,
  copies = [],
  anonymizes = false,
  testId,
}) => {
  const { t } = useTranslation();
  /** What is left to say of the target's own records once the copies are said by their run. */
  const held = linkedPastCopies(count, copies);
  return (
    <>
      {held > 0 && (
        <p className="text-xs text-text-secondary" data-testid={testId}>
          {linked
            ? simulated
              ? t('sync.simulation.alreadyLinked', { count: held })
              : t('sync.alreadyLinked', { count: held })
            : simulated
              ? t('sync.simulation.alreadyCopied', { count: held })
              : t('sync.alreadyCopied', { count: held })}
          {anonymizes && !linked && <> {t('sync.alreadyCopiedNotAnonymized', { count: held })}</>}
        </p>
      )}
      {copies.map(({ records, runAt }) => (
        <p
          key={runAt}
          className="text-xs text-text-secondary"
          data-testid={testId ? `${testId}-copies` : undefined}
        >
          {t(simulated ? 'sync.simulation.alreadyLinkedToCopy' : 'sync.alreadyLinkedToCopy', {
            count: records,
            time: runTimeText(t, runAt),
          })}
        </p>
      ))}
    </>
  );
};
