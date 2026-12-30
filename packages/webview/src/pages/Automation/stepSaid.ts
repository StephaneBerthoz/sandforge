import type { TFunction } from 'i18next';
import {
  stepPieces,
  type EmailSender,
  type SyncNoteValue,
  type SyncNoteWords,
} from '@sandforge/shared';
import { formatNumber, localInstant } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { refusalText } from '../../utils/refusalWords';
import { removalReasonText } from '../../utils/removalReason';
import { syncNoteText } from '../../utils/syncNotes';
import { checkpointRefusalText } from '../Checkpoint/checkpointRefusal';
import { sendersNamed } from '../Checkpoint/RewindDeliverability';
import { dataOpsReasonWords } from '../DataOps/dataOpsRefusal';

/** What holds a figure, written by the language: the rest is a name, or someone's words. */
const FIGURES: ReadonlySet<string> = new Set([
  'number',
  'max',
  'back',
  'done',
  'of',
  'failed',
  'percent',
  'running',
  'seconds',
  'over',
  'asked',
  'mb',
  'left',
  'total',
]);
const A_FIGURE = /^\d+(?:,\d{3})*(?:\.\d+)?$/;
/** How much a checkpoint takes: a figure, and its unit. */
const A_SIZE = /^([\d.]+) (\w+)$/;

/** How serious a reading of a Pre-check is, as the step writes it after it. */
const LEVELS: Readonly<Record<string, string>> = {
  '(critical)': 'stepWords.level.critical',
  '(warning)': 'stepWords.level.warning',
  '(could not be read)': 'stepWords.level.unread',
};

/** What sets two pieces apart, as the step writes it. */
const JOINTS: Readonly<Record<string, string>> = {
  '.': 'stepWords.joint.stop',
  ':': 'stepWords.joint.colon',
  ';': 'stepWords.joint.semicolon',
  ',': 'stepWords.joint.comma',
  '—': 'stepWords.joint.dash',
  '(': 'stepWords.joint.open',
  ')': 'stepWords.joint.close',
};

/** What a run calls each kind of automation that sends an email. */
const SENDERS: Readonly<Record<string, EmailSender['kind']>> = {
  flow: 'flow',
  process: 'process',
  'workflow rule': 'workflowRule',
  'assignment rule': 'assignmentRule',
};
/** `flow "A" (hidden by the package ns)`, each of those an object starts. */
const A_SENDER =
  /(flow|process|workflow rule|assignment rule) "(.+?)"(?: \((?:hidden by the package (\w+)|(its definition was not read)|applied: [^)]+)\))?(?=$|,| and )/g;
/** `Contact: Apex trigger T (as it is masked, after save)`: what fires as a masking writes. */
const FIRES = /^(\w+): (?:Apex trigger (\w+)|(flow|process|workflow rule) "(.+)") \(as [^()]+\)$/;

/** Who sends an email, or what fires, as the pages name them; as the run wrote it where it does not read. */
function automationNamed(name: string, text: string, t: TFunction): string {
  const said = text.split('; ').map((each) => {
    if (name === 'fired') {
      const [, object, trigger, kind, named] = FIRES.exec(each) ?? [];
      if (object === undefined) return undefined;
      if (trigger !== undefined) return t('stepWords.fires.trigger', { name: trigger, object });
      const sender = { kind: SENDERS[kind], name: named, objectApiName: object, why: 'email' };
      return listWords(sendersNamed([sender as EmailSender], false, t), t);
    }
    const [, those, objectApiName] = /^(.+) on (\w+)$/.exec(each) ?? [];
    const senders = [...(those ?? '').matchAll(A_SENDER)].map(
      ([, kind, named, hiddenByPackage, unread]): EmailSender => ({
        kind: SENDERS[kind],
        name: named,
        objectApiName,
        why: unread === undefined ? 'email' : 'notRead',
        ...(hiddenByPackage === undefined ? {} : { hiddenByPackage }),
      }),
    );
    if (senders.length === 0) return undefined;
    const more = Number(/ and (\d+) more$/.exec(those)?.[1] ?? 0);
    return listWords(
      [
        ...sendersNamed(senders, false, t),
        ...(more > 0
          ? [
              t('checkpoint.preview.deliverability.moreSenders', {
                count: more,
                formatted: formatNumber(more),
              }),
            ]
          : []),
      ],
      t,
    );
  });
  return said.every((each) => each !== undefined)
    ? said.join(t('stepWords.joint.semicolon'))
    : text;
}

const figure = (text: string): string => formatNumber(Number(text.replace(/,/g, '')));

/** The fields a masking let keep what they held, how many more there are said in the language. */
const fieldsKept = (text: string, t: TFunction): string[] =>
  text.split(/, | and /).map((field) => {
    const more = /^(\d+) more$/.exec(field)?.[1];
    return more === undefined
      ? field
      : t('common.masking.moreFields', { count: Number(more), formatted: figure(more) });
  });

/** What a piece holds under a name, as the language writes it. */
function written(name: string, value: SyncNoteValue, t: TFunction): string | number {
  if (typeof value === 'object') return value.map((item) => sentence(item, t, false)).join(', ');
  const text = String(value);
  if (FIGURES.has(name)) return A_FIGURE.test(text) ? figure(text) : text;
  if (name === 'why') return withoutStop(saidElsewhere(t, text) ?? inPieces(t, text, false));
  if (name === 'senders' || name === 'fired') return automationNamed(name, text, t);
  if (name === 'fieldsKept') return listWords(fieldsKept(text, t), t);
  if (name === 'level') return text.trim() in LEVELS ? t(LEVELS[text.trim()]) : text;
  if (name === 'size') {
    const [, size, unit] = A_SIZE.exec(text) ?? [];
    return size === undefined ? text : `${figure(size)} ${unit}`;
  }
  return value;
}

/** One piece in the interface language, with a capital where it `opens` a sentence. */
function sentence({ key, params }: SyncNoteWords, t: TFunction, opens: boolean): string {
  const held: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) held[name] = written(name, value, t);
  if (typeof held.count === 'number') held.formatted = formatNumber(held.count);
  // When something began, or until when it holds, is kept in UTC.
  if (typeof params.until === 'string') held.time = localInstant(params.until, 'medium');
  const said = t(key, held);
  // An org's alias or an object's name keeps the case it has where it comes first.
  const named = Object.values(held).some((name) => name !== '' && said.startsWith(String(name)));
  return opens && !named ? said.charAt(0).toUpperCase() + said.slice(1) : said;
}

/** How a step opens what it was refused for, in the words of what refused it. */
const ITS_STEP = /^[A-Z][a-z-]+ step "(.+?)": (.+)$/s;

const withoutStop = (text: string): string => text.replace(/[.。]$/, '');
const holdsColon = (text: string): boolean => /: |：/.test(text);

/** What sets two pieces apart, as the language writes it. */
function between(t: TFunction, joint: string): string {
  const signs = joint.replace(/\s+/g, '');
  if (signs === '') return joint === '' ? '' : ' ';
  const said = [...signs]
    .map((sign) => t(JOINTS[sign]))
    .join('')
    .replace(/ {2,}/g, ' ')
    .replace(/\)(?=[^\s.,;:。、])/g, ') ');
  // What a bracket closed goes on: "(1 more held nothing to mask) before the stop".
  return signs.endsWith(')') && /\s$/.test(joint) ? `${said} ` : said;
}

/**
 * What another page says it by: what refuses a step is mostly what refuses
 * the act on its own page. Undefined where none knows it: an org's words.
 */
function saidElsewhere(t: TFunction, text: string): string | undefined {
  const known =
    dataOpsReasonWords(text, t) ??
    checkpointRefusalText(t, { code: null, message: text }, { orgName: '', kind: 'rewind' });
  if (known !== undefined) return known;
  return [removalReasonText(text, t), syncNoteText(t, text), refusalText(t, text)].find(
    (said) => said !== text,
  );
}

/** A text piece by piece, what no wording knows as it came. */
function inPieces(t: TFunction, text: string, opening: boolean): string {
  const { pieces, end } = stepPieces(text);
  let said = '';
  let opens = opening;
  let afterItsName = false;
  let last = '';
  for (const { joint, said: piece } of pieces) {
    const known = typeof piece !== 'string';
    const words = (starts: boolean): string =>
      withoutStop(
        known
          ? piece.map((each, index) => sentence(each, t, starts && index === 0)).join(' ')
          : (saidElsewhere(t, `${piece}.`) ?? saidElsewhere(t, piece) ?? piece),
      );
    // Counts are told as "written: 12": a colon before or after them would be the second.
    const doubled =
      joint.trim() === ':' && !afterItsName && (holdsColon(last) || holdsColon(words(false)));
    const sign = doubled ? '.' : joint;
    opens ||= sign.trimEnd().endsWith('.');
    last = words(opens);
    said += between(t, sign) + last;
    opens = false;
    afterItsName = known && piece[0].key === 'stepWords.step';
  }
  return said + between(t, end).trimEnd();
}

/**
 * What a step of a pipeline did, would do or was refused for, in the
 * interface language. The run writes it in English, for its record and the
 * command line: what no wording knows of it is given as it came.
 *
 * @param t - The panel's translator.
 * @param text - The step's summary or its error, or a run's.
 */
export function stepText(t: TFunction, text: string): string {
  // The words of another page begin with what refused it, never with the step.
  const [, name, refusal] = ITS_STEP.exec(text) ?? [];
  const refused = refusal === undefined ? undefined : saidElsewhere(t, refusal);
  if (refused !== undefined) return `${t('stepWords.at', { name })} ${refused}`;
  return saidElsewhere(t, text) ?? inPieces(t, text, true);
}
