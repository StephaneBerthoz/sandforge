/**
 * What a command line asks before it deletes in a sandbox the editor marks
 * Staging, and past 10,000 records before it writes there: what Production
 * Guard asks in the panel, and nothing below it.
 *
 * Only the rewind and its undo asked it (`stagingQuestion.ts`). A removal, a
 * cleanup or an emptying of the same sandbox deleted there without a word,
 * where the panel stops and asks: a full copy of production lost records to
 * a script written for a scratch org. The mark is the one the editor keeps on
 * this machine (`stagingMarks.ts`); where it never kept one, nothing is asked.
 *
 * At a terminal the question says why it is asked; where nobody is there to
 * answer, and in a preview or a dry run, it is a refusal, `STAGING_UNCONFIRMED`,
 * which `--accept-staging` lifts.
 */

import { guardTierOf, type SalesforceOrg } from '@sandforge/shared';
import type { OrgRegistry } from '../src/core/connection/OrgRegistry.js';
import { orgMarkedStaging } from '../src/modules/checkpoint/stagingMarks.js';
import {
  asksOnStaging,
  stagingRefusal,
  stagingWords,
  type StagingAct,
} from '../src/modules/checkpoint/stagingQuestion.js';
import { typed, type PromptStreams } from './prompt.js';
import type { RunRefusal } from './runRefused.js';

/** The flag that answers the question where none is asked. */
export const ACCEPT_STAGING = '--accept-staging';

/** What a line that takes {@link ACCEPT_STAGING} reads of it. Absent unless given. */
export interface StagingArgs {
  acceptStaging?: true;
}

/** {@link StagingArgs} of a line. */
export function stagingArgsOf(args: readonly string[]): StagingArgs {
  return args.includes(ACCEPT_STAGING) ? { acceptStaging: true } : {};
}

/** What a command is about to do in an org. */
export interface StagingAsk extends StagingArgs {
  act: StagingAct;
  /** The org's alias, as the line gives it. */
  target: string;
  organizationId: string;
  /** How many records it deletes, at most. */
  deletes: number;
  /** How many it writes besides. */
  others?: number;
  /** The command's own checkpoint store, when it is given one: the mark is read there too. */
  store?: string;
}

/** Whether the panel would ask before this in that org. */
async function asks({ organizationId, deletes, others = 0, store }: StagingAsk): Promise<boolean> {
  const writes = { deletes, others, adds: false, deletedObjects: [], objects: [] };
  return asksOnStaging(writes) && (await orgMarkedStaging(organizationId, store));
}

/**
 * The refusal of a line nobody answers for: with `--yes`, and what a preview
 * or a dry run says a run would be refused for. None when the panel would let
 * it through without a word, or once the line accepts it.
 */
export async function stagingUnconfirmed(ask: StagingAsk): Promise<RunRefusal | undefined> {
  if (ask.acceptStaging || !(await asks(ask))) return undefined;
  return stagingRefusal(ask.target, ask.act);
}

/**
 * Ask it, for a command that has no question of its own: at a terminal the
 * alias is typed, as the panel has a delete confirmed; without one the line
 * is refused as {@link stagingUnconfirmed} says.
 *
 * @param toDo - What the alias is typed to do: `remove what the run created`.
 * @param at - The terminal, and what stops the command while it waits: once
 *   stopped nothing more is asked, and the command stops at its next call.
 * @returns Why the command goes no further, or nothing when it may.
 */
export async function stagingStop(
  ask: StagingAsk,
  toDo: string,
  at: { streams?: PromptStreams; stopped?: AbortSignal } = {},
): Promise<RunRefusal | undefined> {
  const refusal = await stagingUnconfirmed(ask);
  if (refusal === undefined || at.stopped?.aborted) return undefined;
  if ((at.streams?.input ?? process.stdin).isTTY !== true) return refusal;
  const answer = await typed(
    `${stagingWords(ask.target)} Type ${ask.target} to ${toDo}:`,
    at.streams,
    at.stopped,
  );
  if (answer === ask.target || at.stopped?.aborted) return undefined;
  return { code: 'DECLINED', message: 'Nothing was deleted.' };
}

/** A command's own question, after why it is asked when `staged` says it is. */
export function stagedQuestion(
  staged: RunRefusal | undefined,
  target: string,
  question: string,
): string {
  return staged === undefined ? question : `${stagingWords(target)} ${question}`;
}

/** {@link stagingUnconfirmed} of a masking or a restore, which write over records and delete none. */
export function writeOverUnconfirmed(
  act: 'masking' | 'restore',
  line: StagingArgs & { org: string },
  organizationId: string,
  objects: ReadonlyArray<{ records: number }>,
): Promise<RunRefusal | undefined> {
  return stagingUnconfirmed({
    act,
    target: line.org,
    organizationId,
    deletes: 0,
    others: objects.reduce((sum, { records }) => sum + records, 0),
    ...(line.acceptStaging ? { acceptStaging: true } : {}),
  });
}

/**
 * What a command that writes over records says of the flag, on the lines above
 * its next option.
 *
 * @param act - The act, as its line names it: "a run", "a restore".
 * @param elsewhere - What says the refusal besides `--yes`, when something does.
 */
export function writeOverStagingHelp(act: string, elsewhere = ''): string {
  return `  --accept-staging       write over more than 10,000 records in a sandbox marked
                         Staging in the extension on this machine, which may
                         hold real data. Without it the question of ${act}
                         says so, and --yes is refused, exit 1
                         (STAGING_UNCONFIRMED), nothing written${elsewhere}
`;
}

/** What a removal's help says of the flag, on the lines above its next option. */
export const REMOVAL_STAGING_HELP = `  --accept-staging       remove although the target is a sandbox marked Staging
                         in the extension on this machine, which may hold real
                         data. Without it the removal asks for the target's
                         alias at a terminal, and is refused elsewhere, exit 1
                         (STAGING_UNCONFIRMED), nothing written  (default: off)
`;

/** What a removal reads of its line. */
interface RemovalLine extends StagingArgs {
  target: string;
}

/** What it gives back or brings back, per object. */
type GivenBack = ReadonlyArray<{ ids: readonly string[] }>;

/**
 * A removal as the panel's guard is asked of it: a delete as soon as it has
 * records of an object to delete, its sweep's among them, and otherwise what
 * it gives back.
 */
const removalAsk = (
  { target, acceptStaging }: RemovalLine,
  org: { id: string },
  steps: { delete?: readonly string[] },
  gives: GivenBack,
): StagingAsk => ({
  act: 'removal',
  target,
  organizationId: org.id,
  deletes: steps.delete?.length ?? 0,
  others: gives.reduce((sum, { ids }) => sum + ids.length, 0),
  ...(acceptStaging ? { acceptStaging } : {}),
});

/** {@link stagingUnconfirmed} of a removal, for its preview. */
export function removalUnconfirmed(
  line: RemovalLine,
  org: { id: string },
  steps: { delete?: readonly string[] },
  gives: GivenBack = [],
): Promise<RunRefusal | undefined> {
  return stagingUnconfirmed(removalAsk(line, org, steps, gives));
}

/** {@link stagingStop} of a removal: asked once it has read what it deletes, before its first write. */
export function removalStop(
  line: RemovalLine,
  org: { id: string },
  steps: { delete?: readonly string[] },
  gives: GivenBack,
  stop: AbortController,
): Promise<RunRefusal | undefined> {
  return stagingStop(removalAsk(line, org, steps, gives), 'take the run back', {
    stopped: stop.signal,
  });
}

/**
 * The org a host registered afresh, with the mark this machine keeps of it set
 * on it as Org Manager sets it: the guards of the panel's own handlers then
 * read it as they do there.
 */
export async function withKeptMark(
  registry: Pick<OrgRegistry, 'updateOrgMetadata'>,
  org: SalesforceOrg,
  store?: string,
): Promise<SalesforceOrg> {
  const marked = { ...org, staging: true };
  if (org.staging === true || guardTierOf(marked) !== 'staging') return org;
  if (!(await orgMarkedStaging(org.orgId, store))) return org;
  registry.updateOrgMetadata(marked);
  return marked;
}
