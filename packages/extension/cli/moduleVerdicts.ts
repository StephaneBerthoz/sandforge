/**
 * What the dry runs of `cleanup`, `empty`, `users`, `frozen load` and
 * `checkpoint rewind` end on (`dryRunVerdict.ts`): what a real run would do,
 * then its line, what refuses it, or that it would change nothing.
 *
 * Each ended on its last count or its last refusal. The dry run of a cleanup
 * ended `would delete 12 record(s) in 900ms` in a production org too, where
 * the cleanup deletes nothing.
 */

import type {
  DataOpsEmptyPreview,
  FrozenLoadPlanInfo,
  OrgCheckpoint,
  UsersPlanAnswer,
} from '@sandforge/shared';
import type { PreviewTotals } from '../src/modules/checkpoint/rewindBounds.js';
import { realRunWords, type DryRunVerdict } from './dryRunVerdict.js';
import type { RunRefusal } from './runRefused.js';

const count = (n: number): string => n.toLocaleString('en-US');

const plural = (n: number, word: string): string => `${count(n)} ${word}${n === 1 ? '' : 's'}`;

/** The objects a sentence names one by one; the rest are counted. */
const NAMED_OBJECTS = 5;

/** `Case and Contact`, in the order given: a whole org's are named five at most. */
function named(objects: readonly string[]): string {
  if (objects.length > NAMED_OBJECTS) {
    const more = count(objects.length - NAMED_OBJECTS);
    return `${objects.slice(0, NAMED_OBJECTS).join(', ')} and ${more} more`;
  }
  return objects.join(', ').replace(/, ([^,]+)$/, ' and $1');
}

/** What a real run that would go asks first, unless its line says `--yes`. */
function asks(words: readonly string[], what: string): Pick<DryRunVerdict, 'asksFirst'> {
  if (words.includes('--yes')) return {};
  return { asksFirst: `A real run would go. It ${what} before it writes: in CI, add --yes.` };
}

/** What a cleanup found of one object. */
export interface CleanupFound {
  objectApiName: string;
  found: number;
  /** The object could not be read. */
  error?: string;
  /** The object holds more records than `--max` lets it delete. */
  pastMax?: true;
  /** The records of it the org is sure to refuse, for others that depend on them. */
  heldBack?: number;
  /** The records of it the org is sure to refuse, being activated orders or the products of one. */
  activated?: number;
}

/**
 * What a cleanup's dry run ends on.
 *
 * @param words - The dry run's line after the program and the script.
 * @param refusals - What refuses the cleanup: the org, then what it runs.
 */
export function cleanupVerdict(
  words: readonly string[],
  target: string,
  objects: readonly CleanupFound[],
  refusals: readonly RunRefusal[],
): DryRunVerdict {
  const unread = objects.filter((object) => object.error !== undefined);
  const past = objects.filter((object) => object.pastMax === true);
  const none = objects.every((object) => object.found === 0);
  const held = objects.filter((object) => (object.heldBack ?? 0) > 0);
  const activated = objects.filter((object) => (object.activated ?? 0) > 0);
  const notes = [
    ...(held.length > 0
      ? [
          `${target} would refuse ${held
            .map((each) => `${each.heldBack} of the ${each.objectApiName} records`)
            .join(', ')} while other records depend on them, as said above: a real run deletes ` +
            'the others and exits 3.',
        ]
      : []),
    ...(activated.length > 0
      ? [
          `${target} would refuse ${activated
            .map((each) => `${each.activated} of the ${each.objectApiName} records`)
            .join(', ')} until their order is back to Draft: a real run deletes the others and ` +
            'exits 3.',
        ]
      : []),
    // The cleanup goes on past an object it cannot read, and exits on it.
    ...(unread.length > 0
      ? [
          `${named(unread.map((each) => each.objectApiName))} could not be read, as said above, ` +
            `and ${unread.length === 1 ? 'is' : 'are'} not counted. A real run that cannot read ` +
            `${unread.length === 1 ? 'it' : 'them'} either deletes the others and exits 1.`,
        ]
      : []),
    ...(past.length > 0
      ? [
          `It leaves what is past --max (${past.map((each) => each.objectApiName).join(', ')}): ` +
            'run it again, or give a higher --max.',
        ]
      : []),
  ];
  return {
    target,
    writes: {
      verb: 'delete',
      objects: objects.map(({ objectApiName, found }) => ({ objectApiName, count: found })),
    },
    refusals,
    ...(unread.length > 0 && none ? { fails: true } : {}),
    ...(none
      ? { nothingToDo: ['A real run would delete nothing: none of these records was found.'] }
      : {}),
    ...(notes.length > 0 ? { notes } : {}),
    realRun: { tool: 'cleanup', words: realRunWords(words) },
  };
}

/**
 * What an emptying's dry run ends on: its line takes `--yes`, which stands for
 * the question it asks nowhere.
 *
 * @param leaves - What it would leave of what it sends, and how it would end for it.
 */
export function emptyVerdict(
  words: readonly string[],
  target: string,
  preview: Pick<DataOpsEmptyPreview, 'total' | 'deleteMode'>,
  refusals: readonly RunRefusal[],
  leaves?: string,
): DryRunVerdict {
  const { records, objects, uncounted, atLeast } = preview.total;
  const nothing = records === 0 && uncounted.length === 0 && atLeast !== true;
  return {
    target,
    wouldDo: nothing
      ? 'Would delete no record.'
      : `Would delete ${atLeast ? 'at least ' : ''}${plural(records, 'record')} in ` +
        `${plural(objects, 'object')}` +
        (uncounted.length > 0 ? `, and those of ${uncounted.join(', ')}, not counted` : '') +
        `, ${preview.deleteMode === 'hard' ? 'for good' : 'to the recycle bin'}.`,
    refusals,
    refusalsSaidAbove: true,
    // It holds some, each kept: that is no org with nothing to delete.
    ...(nothing && leaves !== undefined ? { fails: true } : {}),
    ...(nothing && leaves === undefined
      ? {
          nothingToDo: ['A real run would delete nothing: these objects hold no record to delete.'],
        }
      : {}),
    ...(leaves !== undefined ? { leaves } : {}),
    realRun: { tool: 'empty', words: realRunWords(words, { add: ['--yes'] }) },
  };
}

/** What a plan of the users of an org ends on, and the dry run of its apply. */
export function usersVerdict(
  words: readonly string[],
  target: string,
  answer: Pick<UsersPlanAnswer, 'users' | 'emailsToPeople' | 'refusals'>,
): DryRunVerdict {
  const changing = answer.users.filter((user) => user.changes.length > 0).length;
  const refusals = answer.refusals ?? [];
  const mailed = answer.emailsToPeople;
  return {
    ...(words[0] === 'plan' ? { label: 'Plan' } : {}),
    target,
    // Refused, a plan names what it would have changed of nobody.
    ...(refusals.length === 0 && changing > 0
      ? {
          wouldDo:
            `Would set up ${plural(changing, 'user')}` +
            `${mailed > 0 ? `, Salesforce emailing ${count(mailed)} ${mailed === 1 ? 'person' : 'people'}` : ''}.`,
        }
      : {}),
    refusals: refusals.map(({ code, message }) => ({ code, message })),
    refusalsSaidAbove: true,
    ...(changing === 0
      ? { nothingToDo: ['An apply would change nothing: each user is as the lines above say.'] }
      : asks(words, 'asks')),
    realRun: { tool: 'users', words: realRunWords(words, { firstWord: 'apply' }) },
  };
}

/**
 * What the dry run of a Frozen load ends on.
 *
 * @param plan - What it read of the load: none when it could not.
 * @param failed - Whether it stopped on an error, as its lines say.
 */
export function frozenLoadVerdict(
  words: readonly string[],
  target: string,
  plan: Pick<FrozenLoadPlanInfo, 'perObject'> | undefined,
  refusals: readonly RunRefusal[],
  failed: boolean,
): DryRunVerdict {
  const objects = (plan?.perObject ?? []).map(({ objectApiName, toInsert }) => ({
    objectApiName,
    count: toInsert,
  }));
  // With --pilot, a reload purges nothing.
  const reload = words.includes('--reload') && !words.includes('--pilot');
  return {
    target,
    ...(plan !== undefined ? { writes: { verb: 'create', objects } } : {}),
    refusals,
    refusalsSaidAbove: true,
    ...(failed || plan === undefined ? { fails: true } : {}),
    // A reload that creates nothing still purges what the loads before it created.
    ...(!reload && objects.every((object) => object.count === 0)
      ? { nothingToDo: ['A load would create nothing, as the lines above say.'] }
      : asks(words, 'asks')),
    ...(reload
      ? { notes: ['--reload deletes what the loads before it created, then loads again.'] }
      : {}),
    realRun: { tool: 'frozen', words: realRunWords(words) },
  };
}

/**
 * What the dry run of a rewind ends on.
 *
 * @param totals - What the rewind would do, as its preview leads with.
 * @param writes - Whether it writes anything, a link between a file and a
 *   record among them, which no total counts.
 * @param unread - The objects the preview could not read, which are in neither:
 *   the rewind reads them again, and may write to them.
 * @param remakesRefused - Of the records to make again, those Salesforce
 *   refuses for a required field the rewind leaves out: left deleted.
 */
export function rewindVerdict(
  words: readonly string[],
  target: string,
  checkpoint: Pick<OrgCheckpoint, 'name'>,
  totals: PreviewTotals,
  writes: boolean,
  unread: readonly string[],
  refusals: readonly RunRefusal[],
  remakesRefused = 0,
): DryRunVerdict {
  const them = unread.length === 1 ? 'it' : 'them';
  const again = `Run the dry run again once ${unread.length === 1 ? 'it' : 'they'} can be read.`;
  const does = [
    ...(totals.toDelete > 0 ? [`delete ${plural(totals.toDelete, 'record')}`] : []),
    ...(totals.toGiveBack > 0
      ? [`give ${plural(totals.toGiveBack, 'record')} their values back`]
      : []),
    ...(totals.toBringBack > 0
      ? [`bring ${plural(totals.toBringBack, 'record')} back from the recycle bin`]
      : []),
    ...(totals.toRecreate > remakesRefused
      ? [`make ${plural(totals.toRecreate - remakesRefused, 'record')} again, with new Ids`]
      : []),
    ...(remakesRefused > 0
      ? [`leave deleted ${plural(remakesRefused, 'record')} Salesforce refuses, as said above`]
      : []),
  ];
  return {
    target,
    ...(does.length > 0 ? { wouldDo: `Would ${does.join(', ')}.` } : {}),
    refusals: refusals.map(({ code, message }) => ({ code, message })),
    refusalsSaidAbove: true,
    ...(writes ? asks(words, `asks you to type ${target}`) : {}),
    ...(!writes && unread.length === 0
      ? {
          nothingToDo: [
            `A rewind to '${checkpoint.name}' would change nothing, as the lines above say.`,
          ],
        }
      : {}),
    ...(!writes && unread.length > 0
      ? {
          notKnown:
            `What a rewind to '${checkpoint.name}' would do is not known: ${named(unread)} could ` +
            `not be read, as said above. Nothing else would change. ${again}`,
        }
      : {}),
    ...(writes && unread.length > 0
      ? {
          notes: [
            `${named(unread)} could not be read, and ${unread.length === 1 ? 'is' : 'are'} not ` +
              `counted: a rewind that reads ${them} may write there too. ${again}`,
          ],
        }
      : {}),
    realRun: { tool: 'checkpoint', words: realRunWords(words) },
  };
}
