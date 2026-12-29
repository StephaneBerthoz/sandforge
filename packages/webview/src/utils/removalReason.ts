import { removalReasonWords, type RemovalReasonWords } from '@sandforge/shared';
import { localInstant } from './formatters';
import { writtenParams } from './hostNotices';
import { listWords } from './listWords';
import { maskingUntoldText } from './maskingUntold';
import type { Translate } from './refusalSentences';
import { rowNoteText } from './rowNote';

/** What a limit's note names where the org named no trigger, and no limit. */
const UNNAMED: Readonly<Record<string, string>> = {
  "The target's automation": 'removalReasons.someAutomation',
  'a Salesforce limit': 'removalReasons.someLimit',
};

/** `contact 003… to account 001…`, as a person is told to make it again. */
const RELATION = /^contact (?<contact>\w+) to account (?<account>\w+)$/;
/** What a list too long to be named whole ends on. */
const MORE = /^and (?<more>\d+) more$/;

/** The relations to make again, each by its contact and its account, those not named counted. */
function relationsNamed(said: string, t: Translate): string {
  return said
    .split(', ')
    .map((one) => {
      const relation = RELATION.exec(one)?.groups;
      if (relation) return t('removalReasons.relation', { ...relation });
      const more = MORE.exec(one)?.groups?.more;
      return more === undefined
        ? one
        : t('removalReasons.andMore', writtenParams({ number: Number(more) }));
    })
    .join(', ');
}

/** What became of records sent again, by what a reason counts them under, in the order said. */
const BECAME: Readonly<Record<string, string>> = {
  deleted: 'removalReasons.became.deleted',
  gone: 'removalReasons.became.gone',
  held: 'removalReasons.became.held',
  refused: 'removalReasons.became.refused',
};

/** What became of them, each count that is not zero in the plural it takes. */
function outcomesNamed(params: RemovalReasonWords['params'], t: Translate): string {
  const said = Object.entries(BECAME).flatMap(([name, key]) => {
    const count = params[name];
    return typeof count === 'number' && count > 0
      ? [t(key, writtenParams({ count, formatted: count }))]
      : [];
  });
  return listWords(said, t);
}

/** What a reason holds under a name, where it is not written as it came. */
const WRITTEN: Readonly<Record<string, (held: string, t: Translate) => string>> = {
  who: (held, t) => (held in UNNAMED ? t(UNNAMED[held]) : held),
  limit: (held, t) => (held in UNNAMED ? t(UNNAMED[held]) : held),
  fields: (held, t) => listWords(held.split(', '), t),
  names: (held, t) => listWords(held.split(', '), t),
  relations: relationsNamed,
  // To the second: asked again within the minute it names, a wait is not over.
  until: (held) => localInstant(held, 'medium'),
};

/**
 * One reason in words: its counts as the interface language writes them, and
 * the reason it gives in its turn, when it gives one, said by `reasonOf`.
 */
export function reasonInWords(
  { key, params }: RemovalReasonWords,
  t: Translate,
  reasonOf: (said: string, t: Translate) => string,
): string {
  const { why, ...held } = params;
  // The number a sentence turns on: of records, or of the calls a limit cost.
  const count = params.count ?? params.calls;
  const written = Object.entries(held).flatMap(([name, value]) =>
    typeof value === 'string' && name in WRITTEN ? [[name, WRITTEN[name](value, t)]] : [],
  );
  return t(key, {
    ...writtenParams(held),
    ...(Object.fromEntries(written) as Record<string, string>),
    ...('deleted' in held ? { outcomes: outcomesNamed(held, t) } : {}),
    ...(typeof why === 'string' ? { why: reasonOf(why, t) } : {}),
    ...(count === undefined ? {} : writtenParams({ count, formatted: count })),
  });
}

/**
 * Why records of an object stay, or what was done before they went, in the
 * interface language where SandForge wrote it; as it came where the org did.
 *
 * Every card of a removal, a give-back or an undo prints the reasons its
 * result holds. The extension writes its own in English, for the command line
 * too, and they stood so among the words of the page.
 */
export function removalReasonText(said: string, t: Translate): string {
  const known = removalReasonWords(said);
  if (known) return reasonInWords(known, t, removalReasonText);
  return maskingUntoldText(said, t) ?? rowNoteText(t, said);
}
