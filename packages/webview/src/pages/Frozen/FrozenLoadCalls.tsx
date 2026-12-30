import React, { useCallback, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { ALIAS_PLACEHOLDER } from '@sandforge/shared';
import type {
  FrozenCallRunning,
  FrozenLoadCallInfo,
  FrozenLoadCallResult,
  FrozenLoadRecordsInfo,
  FrozenReplayRef,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { actStarted, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { Button } from '../../components/ui/Button';
import { CallStaysReason } from '../../components/ui/CallStaysReason';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { frozenErrorWords, type FrozenRun } from './frozenErrorWords';

/** How long the word on a call may take: the call's window read, as the removal's sweep lists it. */
const WORD_TIMEOUT_MS = 150_000;

/** How a call is named, by what the run is to the person: a load of a dataset, or a replay. */
const CALL_NAMES: Readonly<Record<FrozenRun, { stopped: string; broke: string }>> = {
  load: { stopped: 'frozen.removal.callStopped', broke: 'frozen.removal.callBroke' },
  replay: {
    stopped: 'frozen.replay.removal.callStopped',
    broke: 'frozen.replay.removal.callBroke',
  },
};

/** The calls of a load, or of its removal's result, no answer came for: those left open first. */
export function callsOf<T>(of: { inFlightCall?: T; otherCalls?: T[] }): T[] {
  return [...(of.inFlightCall ? [of.inFlightCall] : []), ...(of.otherCalls ?? [])];
}

/** What tells a call of a load from its others. */
export function callKey(call: FrozenLoadCallInfo): string {
  return `${call.jobId ?? call.objectApiName}@${call.at}`;
}

/** The word a person gives on a call of the load a card shows, and what it came to. */
export interface CallWord {
  give: (call: FrozenLoadCallInfo) => void;
  /** The call whose word is out, by {@link callKey}. */
  pending: string | undefined;
  /** What the last word came to: the call settled, or why it stays named. */
  answer: FrozenLoadCallResult | undefined;
  /** The host's refusal of the last word, and its code. */
  error: string | null;
  errorCode: string | null;
  reset: () => void;
}

/**
 * Settle a call of a load at the person's word (`frozen:remove:accept-call`):
 * nothing is deleted. The command line alone took that word, with a
 * configuration file to export first, while every load of the same data stayed
 * refused for the call the card named.
 *
 * @param replay - `{ replay }` for a replay's load, `{}` for one of the dataset.
 */
export function useCallWord(
  load: Pick<FrozenLoadRecordsInfo, 'orgId' | 'loadedAt'> | undefined,
  replay: { replay?: FrozenReplayRef },
): CallWord {
  const { mutate, data, loading, error, errorCode, reset } = useBridgeMutation<{
    call: FrozenLoadCallResult;
  }>('frozen:remove:accept-call', {
    responseType: 'frozen:remove:accept-call:response',
    errorType: 'frozen:remove:accept-call:error',
    timeoutMs: WORD_TIMEOUT_MS,
  });
  /** The call the last word was given on, and the org of its load. */
  const [asked, setAsked] = useState<{ key: string; orgId: string }>();
  const give = (call: FrozenLoadCallInfo): void => {
    if (!load) return;
    setAsked({ key: callKey(call), orgId: load.orgId });
    mutate({
      targetOrgId: load.orgId,
      loadedAt: load.loadedAt,
      objectApiName: call.objectApiName,
      at: call.at,
      ...replay,
    });
  };
  const forget = useCallback(() => {
    setAsked(undefined);
    reset();
  }, [reset]);
  // Of the org shown: what a word came to in another is not said of this one.
  const here = asked !== undefined && asked.orgId === load?.orgId;
  return {
    give,
    pending: loading ? asked?.key : undefined,
    answer: here ? data?.call : undefined,
    error: here ? error : null,
    errorCode: here ? errorCode : null,
    reset: forget,
  };
}

/** What every part of a call's block says it with. */
interface CallWords {
  word: CallWord;
  /** A removal or a load runs: no word is taken until it ends. */
  busy: boolean;
  /** The org the load wrote to, as the user knows it. */
  org: string;
  /** How the command line names the org: its alias, or a placeholder. */
  targetWord: string;
  run: FrozenRun;
}

/** Props for {@link FrozenCalls}. */
export interface FrozenCallsProps extends CallWords {
  /** The calls the status names open, or those the removal's result does. */
  calls: ReadonlyArray<FrozenLoadCallInfo | FrozenLoadCallResult>;
  /** Set for those of a removal's result: each settled by its sweep, or still named. */
  swept?: boolean;
  /** No record of the load is left: the sweep is offered alone. */
  alone: boolean;
}

/**
 * The calls of a load no answer came for, each with what settles it, or what
 * became of it; and what the person's word on one came to, in its place.
 */
export const FrozenCalls: React.FC<FrozenCallsProps> = ({
  calls,
  swept = false,
  alone,
  ...words
}) => {
  const { t } = useTranslation();
  const { answer, error, errorCode } = words.word;
  const answered = answer ? callKey(answer) : undefined;
  return (
    <>
      {answer && <FrozenCallOutcome call={answer} atWord {...words} />}
      {calls
        .filter((call) => callKey(call) !== answered)
        .map((call) =>
          swept && 'settled' in call ? (
            <FrozenCallOutcome key={callKey(call)} call={call} {...words} />
          ) : (
            <FrozenOpenCall key={callKey(call)} call={call} alone={alone} {...words} />
          ),
        )}
      {error !== null && (
        <ErrorBanner
          message={
            frozenErrorWords({ code: errorCode ?? undefined }, t, (id) => id, words.run) ?? error
          }
          // Its hint speaks of a second removal, which nobody asked for here.
          code={errorCode === 'REMOVAL_RUNNING' ? undefined : errorCode}
          data-testid="frozen-removal-call-word-error"
        />
      )}
    </>
  );
};

/** A call of the load no answer came for, named as Seed's and Sync's pages name theirs. */
function useCallNamed(run: FrozenRun): (call: FrozenLoadCallInfo) => string {
  const { t } = useTranslation();
  return (call) =>
    call.jobId !== undefined
      ? t('frozen.removal.callJobName', { job: call.jobId, object: call.objectApiName })
      : t(call.broke ? CALL_NAMES[run].broke : CALL_NAMES[run].stopped, {
          count: call.rows,
          formatted: formatNumber(call.rows),
          object: call.objectApiName,
        });
}

/**
 * The calls the org may still be running as a removal's sweep is listed, said
 * under its list, as Sync's and Seed's questions say theirs: what they write
 * yet is not in it, and from when the removal settles them. The list said
 * that it had found nothing to delete, and the records came twenty seconds
 * later.
 */
export const FrozenCallsRunning: React.FC<{
  calls: readonly FrozenCallRunning[] | undefined;
  org: string;
  run: FrozenRun;
}> = ({ calls, org, run }) => {
  const { t } = useTranslation();
  const named = useCallNamed(run);
  return (
    <>
      {(calls ?? []).map((call) => (
        <p
          key={callKey(call)}
          data-testid="frozen-sweep-call-running"
          className="text-status-warning"
        >
          {t('frozen.removal.callRunning', {
            call: named(call),
            org,
            at: formatStoredDate(call.retryAt, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown'),
          })}
        </p>
      ))}
    </>
  );
};

/**
 * A call of the load no answer came for that nothing settled — the one it was
 * killed during, or one that broke once it was out —, named on the
 * card as Seed's and Sync's pages name theirs, and what settles it: while
 * something dates its window — records of the load, or what it kept of its
 * dates —, the removal with its sweep, which takes what the call wrote there
 * and settles the call once nothing of it is left; when nothing does, or for a
 * call that may have gone as a Bulk API job, which nothing names by its id,
 * the person's word, given here. Until then every load of the same data into
 * the org is refused for it, a reload's included. A Bulk API job the load
 * named by its id is read back by it, by the removal or the next load; the
 * word is for one the org can no longer be asked about.
 */
const FrozenOpenCall: React.FC<CallWords & { call: FrozenLoadCallInfo; alone: boolean }> = ({
  call,
  alone,
  ...words
}) => {
  const { t } = useTranslation();
  const named = useCallNamed(words.run)(call);
  const { org } = words;
  return (
    <div className="flex flex-col gap-0.5" data-testid="frozen-removal-call">
      <p className="text-[11px] text-status-warning">
        {t(call.jobId !== undefined ? 'frozen.removal.callJobNamed' : 'frozen.removal.callNamed', {
          call: named,
          org,
        })}
      </p>
      {call.datable ? (
        <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-call-sweep">
          {t(alone ? 'frozen.removal.callSweepAlone' : 'frozen.removal.callSweep', { org })}
        </p>
      ) : (
        <FrozenCallWord call={call} {...words} />
      )}
    </div>
  );
};

/**
 * What became of a call: settled, by the removal's sweep or at the person's
 * word, or named still, with why and what settles it.
 */
const FrozenCallOutcome: React.FC<CallWords & { call: FrozenLoadCallResult; atWord?: boolean }> = ({
  call,
  atWord = false,
  ...words
}) => {
  const { t } = useTranslation();
  const named = useCallNamed(words.run)(call);
  // The button that gave the word goes with the call's block: this line takes the keyboard after it.
  const outcome = useOutcomeFocus<HTMLParagraphElement>(atWord ? call : null);
  const said = !call.settled
    ? 'frozen.removal.callStillNamed'
    : call.joined !== undefined
      ? 'frozen.removal.callJobEnded'
      : atWord
        ? 'frozen.removal.callSettledAtWord'
        : 'frozen.removal.callSettled';
  return (
    <div className="flex flex-col gap-0.5" data-testid="frozen-removal-call-result">
      <p
        ref={outcome}
        role={atWord ? 'status' : undefined}
        tabIndex={atWord ? -1 : undefined}
        data-testid="frozen-removal-call-said"
        className={`text-[11px] focus:outline-hidden ${call.settled ? 'text-text-secondary' : 'text-status-warning'}`}
      >
        {t(said, {
          call: named,
          org: words.org,
          object: call.objectApiName,
          ...(call.joined !== undefined ? { records: formatNumber(call.joined) } : {}),
        })}
      </p>
      {/* Why it stays named: what is left, and what takes it. */}
      {!call.settled && <FrozenCallStays call={call} {...words} />}
    </div>
  );
};

/**
 * Why a call stays named once the removal is through, or the word was given: a
 * load's own reasons here, a run's by the component Seed's and Sync's cards
 * share.
 */
const FrozenCallStays: React.FC<CallWords & { call: FrozenLoadCallResult }> = ({
  call,
  ...words
}) => {
  const { t } = useTranslation();
  const { org } = words;
  const { why } = call;
  const line = (said: string): React.ReactNode => (
    <p className="text-[10px] text-text-secondary wrap-break-word">{said}</p>
  );
  switch (why?.code) {
    case 'runGone':
    case 'mayBeJob':
    case 'job':
      return <FrozenCallWord call={call} {...words} />;
    case 'jobRunning':
      return line(t('frozen.removal.callJobRunning', { org }));
    case 'jobEarly':
      return (
        <>
          {line(
            why.retryAt === undefined
              ? t('frozen.removal.callJobUntold', { org, said: why.said })
              : t('frozen.removal.callJobEarly', {
                  org,
                  said: why.said,
                  at: formatStoredDate(why.retryAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
                }),
          )}
          <FrozenCallWord call={call} {...words} />
        </>
      );
    case 'recordsUnread':
      return line(t('frozen.removal.callRecordsUnread', { said: why.said }));
    case 'failed':
      return line(why.said);
    default:
      return (
        <>
          <CallStaysReason why={why} said={call.said} call={call} org={org} />
          {call.unchecked && <FrozenCallWord call={call} judged {...words} />}
        </>
      );
  }
};

/**
 * What settles at the person's word a call no sweep settles, taken here once
 * they say they looked, and the command that takes it too: one no sweep can
 * check, or one whose window holds what the call or someone made, to be looked
 * at first (`judged`). Two gestures, and the words between them: the word
 * drops the one line that names what the call may have left.
 */
const FrozenCallWord: React.FC<CallWords & { call: FrozenLoadCallInfo; judged?: boolean }> = ({
  call,
  word,
  busy,
  org,
  targetWord,
  run,
  judged = false,
}) => {
  const { t } = useTranslation();
  const [looked, setLooked] = useState(false);
  const saysId = useId();
  const flag =
    call.jobId !== undefined
      ? `--accept-unread-job ${call.jobId}`
      : `--accept-unread-call ${call.objectApiName}@${call.at}`;
  const out = word.pending !== undefined;
  return (
    <div className="flex flex-col gap-1">
      <p
        id={saysId}
        className="text-[11px] text-text-secondary"
        data-testid="frozen-removal-call-word"
      >
        {t(
          call.jobId !== undefined
            ? 'frozen.removal.callJobWord'
            : call.job
              ? 'frozen.removal.callJob'
              : judged
                ? 'frozen.removal.callJudged'
                : 'frozen.removal.callWord',
          { org, object: call.objectApiName },
        )}
      </p>
      <label className="flex items-center gap-2 cursor-pointer text-[11px] text-text-primary">
        <input
          type="checkbox"
          checked={looked}
          onChange={(e) => setLooked(e.target.checked)}
          aria-describedby={saysId}
          data-testid="frozen-removal-call-looked"
        />
        {t('frozen.removal.callLooked', { org })}
      </label>
      <Button
        variant="secondary"
        size="sm"
        icon={<Check size={11} />}
        loading={word.pending === callKey(call)}
        disabled={!looked || busy || out}
        onClick={() => {
          actStarted();
          word.give(call);
        }}
        data-testid="frozen-removal-call-settle"
        className="self-start text-[11px]"
      >
        {t('frozen.removal.callSettle')}
      </Button>
      <p className="text-[10px] text-text-secondary">
        {t('frozen.removal.callWordLine')}{' '}
        <code className="font-mono text-text-primary wrap-break-word">
          {run === 'replay'
            ? flag
            : `sandforge frozen remove --config <file>.sandforge-frozen.json --target ${targetWord} ${flag}`}
        </code>
      </p>
      {run === 'load' && targetWord === ALIAS_PLACEHOLDER && (
        <p className="text-[10px] text-text-secondary">{t('asCode.noAlias', { org })}</p>
      )}
    </div>
  );
};
