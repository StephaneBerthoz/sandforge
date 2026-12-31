import {
  CHECKPOINT_NOTHING_KEYS,
  checkpointRefusalWords,
  type CheckpointRefusalReason,
  type CheckpointRefusalWords,
  type CheckpointRefusedEmails,
} from '@sandforge/shared';
import {
  formatNumber,
  formatStoredDate,
  dateTimeFormat,
  localInstant,
} from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { muteRefusalWords } from '../../utils/muteRefusal';
import { sendersNamed } from './RewindDeliverability';
import type { RunKind } from './RewindResult';
import { sinceRefusalWords } from './sinceRefusalWords';
import { semicolon } from '../../i18n/typography';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** A refusal as the extension answers with it: its code, its English, and what a page words of it. */
interface Refused {
  code?: string | null;
  message: string;
  reasons?: readonly CheckpointRefusalReason[];
  emails?: CheckpointRefusedEmails;
}

/** What the page knows of the act refused, which a refusal may leave unsaid. */
export interface RefusedAct {
  /** The org, as the page names it. */
  orgName: string;
  /** What was refused, where the way past it is a box of its own: a rewind or its undo. */
  kind?: RunKind;
}

/** The names of objects a sentence holds, set apart as English lists them. */
const NAMES = /, | and /;

/** What a sentence holds, as the interface language writes it. */
function written(
  params: CheckpointRefusalWords['params'],
  t: Translate,
): Record<string, string | number> {
  const said: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === 'object') {
      said[name] = value.map((each) => sentence(each, t)).join(semicolon());
    } else if (typeof value === 'number') {
      if (name === 'count') {
        said.count = value;
        said.formatted = formatNumber(value);
      } else {
        said[name] = formatNumber(value);
      }
    } else if (name === 'apiName') {
      said.object = value;
      // As the sentences the other pages say too hold it.
      said.apiName = value;
    } else if (name === 'apiNames') {
      said.objects = listWords(value.split(NAMES), t);
    } else if (name === 'asked') {
      said.asked = listWords(value.split(NAMES), t);
    } else if (name === 'date') {
      // `2026-12-14 22:15 UTC`, as the extension writes it: its day, at this machine's clock.
      const at = value.replace(' ', 'T').replace(' UTC', 'Z');
      said.date = formatStoredDate(at, dateTimeFormat({ dateStyle: 'medium' }).format) ?? value;
    } else if (name === 'until') {
      // To the second: asked again within the minute it names, a wait is not over.
      said.until = localInstant(value, 'medium');
    } else {
      said[name] = value;
    }
  }
  return said;
}

const sentence = ({ key, params }: CheckpointRefusalWords, t: Translate): string =>
  t(key, written(params, t));

/** The emails a rewind or an undo is refused for: whether they go out, who sends them, and the box. */
function emailsWords(
  { reading, senders, sendersUnread, muteNotHeld }: CheckpointRefusedEmails,
  { orgName, kind }: RefusedAct,
  t: Translate,
): string[] {
  const named = listWords(sendersNamed(senders, sendersUnread !== undefined, t), t);
  const said = [
    muteNotHeld === true
      ? t('checkpoint.refused.emailsDelivered.notMuted', { senders: named })
      : reading !== undefined && 'unread' in reading
        ? t('checkpoint.refused.emailsDelivered.unread', {
            org: orgName,
            why: reading.unread,
            senders: named,
          })
        : t('checkpoint.refused.emailsDelivered.all', { org: orgName, senders: named }),
  ];
  if (kind === 'undo') said.push(t('checkpoint.refused.emailsDelivered.liftUndo'));
  else if (muteNotHeld === true) said.push(t('checkpoint.refused.emailsDelivered.liftMute'));
  else {
    const box = t('checkpoint.preview.deliverability.accept', { org: orgName });
    said.push(t('checkpoint.refused.emailsDelivered.liftRewind', { box }));
  }
  return said;
}

/** A refusal in words: its sentences, and what was not done, which its last says itself when `closed`. */
interface Worded {
  said: string[];
  nothing?: string;
  closed?: true;
}

/** One refusal in the interface language, what was not done apart; undefined when nothing words it. */
function wordsOf(refused: Refused, act: RefusedAct, t: Translate): Worded | undefined {
  const { code, message, emails } = refused;
  if (code === 'EMAILS_DELIVERED' && emails !== undefined) {
    return {
      said: emailsWords(emails, act, t),
      nothing: t('checkpoint.refused.nothing.written'),
    };
  }
  const since = act.kind === undefined ? undefined : sinceRefusalWords(act.kind, { ...refused }, t);
  if (since !== undefined) return { said: [since], closed: true };
  const muted = muteRefusalWords(code, message, t);
  if (muted !== undefined) return { said: [muted], closed: true };
  const sentences = checkpointRefusalWords(message);
  if (sentences === undefined) return undefined;
  const [last] = sentences.filter(({ key }) => CHECKPOINT_NOTHING_KEYS.has(key));
  return {
    said: sentences
      .filter(({ key }) => !CHECKPOINT_NOTHING_KEYS.has(key))
      .map(({ key, params }) => sentence({ key, params: { org: act.orgName, ...params } }, t)),
    ...(last !== undefined ? { nothing: sentence(last, t) } : {}),
  };
}

/**
 * Why a checkpoint is not taken, previewed, rewound to or undone, in the
 * interface language: each reason in turn, that nothing was written said
 * once, at the end. The extension's own sentences are English, as the
 * command line prints them; one nothing words is shown as it came, beside
 * the others.
 *
 * @returns Its words, or undefined when nothing of it is worded: the message
 *   is then shown as the page has it.
 */
export function checkpointRefusalText(
  t: Translate,
  refused: Refused & { alone?: string; alsoRefused?: readonly Refused[] },
  act: RefusedAct,
): string | undefined {
  const { alone, alsoRefused = [], ...first } = refused;
  const each = [{ ...first, message: alone ?? first.message }, ...alsoRefused];
  const words = each.map((one) => wordsOf(one, act, t));
  if (words.every((one) => one === undefined)) return undefined;
  const nothing = words.some((one) => one?.closed)
    ? undefined
    : words.find((one) => one?.nothing !== undefined)?.nothing;
  return [
    ...words.flatMap((one, i) => one?.said ?? [each[i].message]),
    ...(nothing !== undefined ? [nothing] : []),
  ].join(' ');
}

/** A failed request's answer as {@link checkpointRefusalText} reads it: what is not one is left out. */
export function refusedOf(
  payload: Record<string, unknown> | null | undefined,
  message: string | null,
  code?: string | null,
): Refused & { alone?: string; alsoRefused?: readonly Refused[] } {
  const said = (payload ?? {}) as Partial<Refused & { alone: string; alsoRefused: Refused[] }>;
  return { ...said, code: said.code ?? code ?? null, message: said.message ?? message ?? '' };
}

/** An error of a checkpoint's request in the interface language, or as the page has it when nothing words it. */
export function checkpointErrorText(
  t: Translate,
  message: string,
  code: string | null | undefined,
  act: RefusedAct,
): string {
  return checkpointRefusalText(t, { code, message }, act) ?? message;
}
