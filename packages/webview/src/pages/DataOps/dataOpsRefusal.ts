import i18n from 'i18next';
import { backupShortWords, dataOpsRefusalWords } from '@sandforge/shared';
import { saidByPage } from '../../utils/channelWords';
import { maskingStoppedWords, readMaskingStopped } from '../../utils/maskingStopped';
import { muteRefusalWords } from '../../utils/muteRefusal';
import { quotesAStatement, withoutItsStatement } from '../../utils/quotedStatement';
import { refusalSentences, type Translate } from '../../utils/refusalSentences';
import { readRefusedWords } from './readRefused';
import { restoreErasedWords } from './restoreErased';
import { templateFileWords } from './templateFile';
import { semicolon } from '../../i18n/typography';

/** What stops an act before its first write, said by its code: the question it was asked in lists the rest. */
const GATE_KEYS: Readonly<Record<string, string>> = {
  AUTOMATION_NOT_ACCEPTED: 'dataops.refused.automation',
  EMAILS_NOT_ACCEPTED: 'dataops.refused.emails',
  EMAILS_EXCEEDED: 'dataops.refused.emailsExceeded',
};

/** The boxes and the buttons a refusal names, in the words this page gives them. */
const labels = (t: Translate): Record<string, string> => ({
  resume: t('common.resumeRun'),
  abandon: t('dataops.slices.open.abandon'),
  inSlices: t('dataops.slices.confirm.toggle'),
  keepValues: t('dataops.snapshot.keep'),
  backupsTab: t('dataops.backup'),
  apply: t('dataops.applyAnonymization'),
});

/**
 * A sentence the extension refuses something of this page with, in the
 * interface language; undefined of one it does not know.
 */
export function dataOpsReasonWords(said: string, t: Translate): string | undefined {
  const words = dataOpsRefusalWords(said)?.map(({ key, params }) => {
    if (typeof params.why !== 'string') return { key, params };
    const why = whyWords(params.why, t, ENDS_ON_ITS_REASON.has(key));
    // The guard's reason is under `reason` in the words every page has of it.
    return { key, params: { ...params, why, reason: why } };
  });
  return words && refusalSentences(words, t, labels(t));
}

/** The sentences that end on their reason, and say nothing of what to do. */
const ENDS_ON_ITS_REASON: ReadonlySet<string> = new Set([
  'dataops.history.notRead',
  'dataops.history.linesNotCounted',
  'dataops.history.postsNotCounted',
]);

/**
 * What a refusal gives as its reason, when SandForge wrote that one too: what
 * a backup holds, or another refusal. What the org said is told whole at the
 * end of a sentence, and in passing within one, never with its statement.
 */
function whyWords(why: string, t: Translate, atTheEnd: boolean): string {
  const short = backupShortWords(why)?.map((object) => refusalSentences([object], t));
  return (
    short?.join(semicolon()) ??
    dataOpsReasonWords(why, t) ??
    (atTheEnd ? readRefusedWords(why, t) : undefined) ??
    withoutItsStatement(why)
  );
}

/**
 * Why a part of an answer, one object of it mostly, was not read or done: in
 * the interface language where SandForge wrote it, or where the org refused a
 * reading ({@link readRefusedWords}); else in the org's words.
 */
export const objectReasonWords = (said: string, t: Translate): string =>
  dataOpsReasonWords(said, t) ?? readRefusedWords(said, t) ?? said;

/** {@link objectReasonWords}, for a sentence that gives the reason in passing: between brackets, mostly. */
export const reasonInPassing = (said: string, t: Translate): string =>
  dataOpsReasonWords(said, t) ?? withoutItsStatement(said);

/**
 * What of a field history, or of the posts of a feed, was not read or done,
 * and why: in the interface language where SandForge wrote it or the org
 * refused a reading, else as what the org said.
 */
export const historyUnreadWords = (said: string, t: Translate): string =>
  dataOpsReasonWords(said, t) ??
  readRefusedWords(said, t) ??
  t('dataops.history.unread', { reason: said });

/** One refusal among those an act met: by its sentence, or by its code. */
export function dataOpsRefusedWords(
  refusal: { code?: unknown; message?: unknown },
  t: Translate,
): string | undefined {
  const code = typeof refusal.code === 'string' ? refusal.code : '';
  const said = typeof refusal.message === 'string' ? refusal.message : '';
  return (
    dataOpsReasonWords(said, t) ??
    (code in GATE_KEYS ? t(GATE_KEYS[code]) : muteRefusalWords(code, said, t)) ??
    // One that quotes no statement is said as on every page, by its code.
    (quotesAStatement(said) ? readRefusedWords(said, t) : undefined)
  );
}

/** A masking an error stopped, what stopped it said in the interface language where it is known. */
function stoppedWords(payload: Record<string, unknown>, t: Translate): string | undefined {
  const stopped = readMaskingStopped(payload);
  if (stopped?.said === undefined) return undefined;
  const said = dataOpsReasonWords(stopped.said, t);
  return said === undefined
    ? undefined
    : maskingStoppedWords({ maskingStopped: { ...stopped, said } }, t);
}

/** The channel the page's requests are refused on. */
export const DATAOPS_ERRORS = 'dataops:error';

/** What else refused the act, each in the interface language where it is known. */
export function alsoRefusedWords(payload: Record<string, unknown>): string[] {
  const also = Array.isArray(payload.alsoRefused)
    ? (payload.alsoRefused as Array<{ code?: unknown; message?: unknown }>)
    : [];
  return also.map(({ code, message }) => {
    const said = typeof message === 'string' ? message : '';
    const words = saidByPage(DATAOPS_ERRORS, typeof code === 'string' ? code : null, {
      message: said,
      beside: true,
    });
    return words ?? said;
  });
}

/**
 * An error of the DataOps page in the interface language: a restore, a
 * masking, a verification, an erasure or a delete refused, with every reason
 * it was. The extension writes them in English, for the command line too, and
 * the page showed them so, naming boxes by labels it does not have. Undefined
 * of one it does not know: `useMessageResponse.ts` then says it by what every
 * page may be refused.
 *
 * Undefined too of one whose words are not in: they load with the tabs, and a
 * list the page asks for as it opens may be refused before its tab came. The
 * extension's own sentence is then shown, never the keys of these.
 */
export function dataOpsErrorWords(
  code: string | null,
  payload: Record<string, unknown>,
): string | undefined {
  if (!i18n.isInitialized) return undefined;
  let wordless = false;
  const t: Translate = (key, options) => {
    wordless ||= !i18n.exists(key, options);
    return i18n.t(key, options);
  };
  const own =
    restoreErasedWords(code, payload, t) ??
    templateFileWords(payload, t) ??
    stoppedWords(payload, t) ??
    dataOpsRefusedWords({ code, message: payload.message }, t);
  if (own === undefined || wordless) return undefined;
  const said = [own, ...alsoRefusedWords(payload)].join(' ');
  // Said once, by the act's own error, where no sentence of it says so already.
  const nothingDone = t('dataops.refused.nothingDone');
  return code !== null &&
    code in GATE_KEYS &&
    payload.beside !== true &&
    !said.includes(nothingDone)
    ? `${said} ${nothingDone}`
    : said;
}
