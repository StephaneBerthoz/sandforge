/**
 * The maskings of an org that stopped before their end, whatever template,
 * objects and filter each was given: what of them waits for its resume or to
 * be given up.
 *
 * One was kept per template. Masking a lead with the template of a masking of
 * contacts that had stopped made SandForge forget the contacts, and answer that
 * nothing had stopped. Each is kept under its line now (`maskingLine.ts`), and
 * they are read here together: a resume and a giving up are told which others
 * wait, and each surface lists them.
 */

import {
  SLICE_REFUSAL,
  type AnonymizationTemplateRule,
  type ListedAnonymizationTemplate,
  type MaskingUnanswered,
  type MaskingWaiting,
} from '@sandforge/shared';

import { ACCOUNT } from '../../core/common/platformRecords.js';
import { isAutomaticTemplate } from './automaticTemplate.js';
import {
  historyToDeleteOf,
  stoppedInHistory,
  maskingFingerprint,
  rulesKeptWith,
  type MaskingCheckpoint,
  type MaskingCheckpointStore,
} from './MaskingCheckpointStore.js';
import {
  withdrawnSentence,
  type WithdrawnBecause,
  type WithdrawnMasking,
} from './withdrawnMaskings.js';
import type { DataOpsVoice } from './dataOpsAutomation.js';
import { filterOf, sameObject, whereOfObject } from './maskedRows.js';
import { maskingLineOf } from './maskingLine.js';
import type {
  MaskingJournals,
  MaskingJournalsDeps,
  MaskingLeft,
  MaskingStopped,
} from './maskingWriteAhead.js';
import type { OtherNames } from './orgNamesKept.js';
import { sliceDone, type BackupSet, type BackupSetStore } from './slices/backupSet.js';
import { unansweredOf } from './unansweredMasking.js';

/** The code of a giving up that names none of the maskings that stopped, when there are several. */
export const SEVERAL_MASKINGS_STOPPED = 'SEVERAL_MASKINGS_STOPPED';

/** An org kept under the name it is asked by alone, as the registry names it. */
const NO_OTHER_NAME: OtherNames = { names: [], holds: () => false };

/** The most maskings a sentence names, the others counted. */
const NAMED_AT_MOST = 3;

/** A masking that stopped, or goes on, as this machine keeps it. */
export interface KeptMasking extends MaskingLeft {
  orgId: string;
  templateId: string;
  /** Of a run in slices, its set, open. */
  set?: BackupSet;
  /** Of a set another process of this machine masks now, its run there, as it noted itself. */
  elsewhere?: MaskingElsewhere;
}

/** The maskings of an org other processes of this machine write, by what each noted there. */
type WrittenByOthers = MaskingJournalsDeps['writtenByOthers'];

/** One of {@link WrittenByOthers}. */
type MaskingElsewhere = ReturnType<WrittenByOthers>[number];

/** What a run is asked for, as a request names it. */
export interface MaskingScope {
  objects?: readonly string[];
  where?: string;
}

/** What a masking was asked for, and the rules it masks by. */
interface GivenTo {
  asked: MaskingScope;
  rules: readonly AnonymizationTemplateRule[];
}

/** What the maskings that wait are read from. */
export interface MaskingsWaitingDeps {
  checkpoints: () => Pick<MaskingCheckpointStore, 'templatesOf' | 'withdrawn'>;
  journals: Pick<MaskingJournals, 'everyLeft' | 'fileUnder' | 'giveUp' | 'templatesOf'> & {
    calls: Pick<MaskingJournals['calls'], 'ofMasking'>;
  };
  sets: () => Pick<BackupSetStore, 'list' | 'openFor'>;
  /** A template kept, by its id. */
  templateOf: (templateId: string) => ListedAnonymizationTemplate | undefined;
  /** The set of slices a run of this window masks an org with now. */
  slicesOn?: (orgId: string) => string | undefined;
  writtenByOthers: WrittenByOthers;
  /** The other names the store keeps an org under, on a command line, which names it by an alias. */
  alsoNamed?: (orgId: string) => OtherNames | undefined;
  /** The Organization Id a masking ran in, when its name reaches another org now (`orgNamesKept.ts`). */
  ranElsewhere?: (masking: KeptMasking) => string | undefined;
  /** Whether a backup is still kept, by its id. */
  isKept: (backupId: string) => boolean;
}

/** A masking to give up, or why none is. */
export type ToGiveUp =
  | { given: KeptMasking }
  /**
   * None of the template is as asked; the others of the org, if any, and when
   * and why the one named went, when it was kept once.
   */
  | { none: true; others: KeptMasking[]; withdrawn?: WithdrawnMasking }
  /** Several are, and the request names none. */
  | { several: KeptMasking[] };

/** The maskings that wait, by how each came to: see {@link byHowTheyEnded}. */
export interface MaskingsByEnd<T> {
  /** Those that stopped before their end. */
  stopped: T[];
  /** Those that read every record, and left some, as the org refused them. */
  ended: T[];
  /** Those a run still writes. */
  on: T[];
}

/**
 * The maskings that wait, each said for what it is: one that read every record
 * and was refused some was listed under those that stopped before their end.
 */
export function byHowTheyEnded<T extends Pick<MaskingWaiting, 'goesOn' | 'wentToEnd'>>(
  waiting: readonly T[],
): MaskingsByEnd<T> {
  return {
    stopped: waiting.filter((one) => !one.goesOn && !one.wentToEnd),
    ended: waiting.filter((one) => !one.goesOn && one.wentToEnd),
    on: waiting.filter((one) => one.goesOn),
  };
}

/**
 * Whether a masking read every record to its end, each of its calls was
 * answered, and no stop came as it deleted the field history it was asked to:
 * as the page's hint of its resume says it (`resumeHint.ts`). One whose place
 * was made again from what is left of it does not say.
 */
export function reachedItsEnd({ goesOn, at, checkpoint, set }: KeptMasking): boolean {
  if (goesOn !== undefined || at === undefined || checkpoint?.rebuilt) return false;
  if (checkpoint && stoppedInHistory(checkpoint)) return false;
  if (checkpoint?.objects.some((o) => (o.unconfirmed ?? []).length > 0)) return false;
  if (set) {
    // Where a run stands in a set is said by its slices.
    return set.objects.every(
      (o) =>
        o.done &&
        !o.tailLeft &&
        o.slices.every((slice) => sliceDone(slice) && !slice.lateLeft && !slice.putBack),
    );
  }
  return !!checkpoint?.objects.length && checkpoint.objects.every((o) => o.done);
}

/** How the maskings that wait are dealt with, for whoever reads it. */
export interface WaitingWays {
  /** How one of them is given up, in a sentence's middle. */
  giveUp: string;
  /** How one is carried on, and given up: a sentence. */
  both: string;
  /** Set when whoever reads this lists them itself, each with its lines. */
  listed?: true;
}

/**
 * {@link WaitingWays}, on the page, in a pipeline's step or on the command line.
 *
 */
export function waitingWays(voice: DataOpsVoice | undefined, onCommandLine: boolean): WaitingWays {
  if (onCommandLine) {
    const step = voice === 'step';
    const flag = `${step ? 'sandforge dataops anonymize --org <alias> ' : ''}--abandon <its id>`;
    return {
      giveUp: flag,
      both: `Its own line with --resume masks what it left, and ${flag} gives it up.`,
      ...(step ? {} : { listed: true as const }),
    };
  }
  const tab = voice === 'page' ? 'this tab' : 'the Masking tab of DataOps';
  return {
    giveUp: `Abandon, beside it on ${tab}`,
    both: `Listed on ${tab}, with Resume and Abandon.`,
  };
}

/** What is said as nothing is given up: under which code, and why. */
export function notGivenUp(
  found: Exclude<ToGiveUp, { given: KeptMasking }>,
  asked: { abandonRun?: string } & MaskingScope,
  said: { orgName: string; ways: WaitingWays; of: (one: KeptMasking) => MaskingWaiting },
): { code: string; message: string } {
  if ('several' in found) {
    const several = found.several.map(said.of);
    const { stopped, ended, on } = byHowTheyEnded(several);
    const how = [
      ...(stopped.length > 0 ? ['stopped before their end'] : []),
      ...(ended.length > 0 ? ['ended with something left'] : []),
      ...(on.length > 0 ? ['still go on'] : []),
    ];
    return {
      code: SEVERAL_MASKINGS_STOPPED,
      message:
        `${several.length} maskings of this template ${how.join(', or ')}` +
        `${how.length > 1 ? ',' : ''} on ${said.orgName}: ${maskingsInWords(several)}. Say ` +
        `which one to give up: ${said.ways.giveUp}. Nothing was given up.`,
    };
  }
  const what =
    asked.abandonRun !== undefined
      ? `No masking ${asked.abandonRun} is open or stopped on ${said.orgName}`
      : asked.objects !== undefined || asked.where !== undefined
        ? 'No masking run of this template, with these objects and this filter, is open or ' +
          `stopped on ${said.orgName}`
        : `No masking run of this template is open or stopped on ${said.orgName}`;
  return {
    code: SLICE_REFUSAL.nothingToAbandon,
    message:
      (found.withdrawn
        ? withdrawnSentence(found.withdrawn)
        : `${what}: there is nothing to give up.`) +
      othersWaitSentence(found.others.map(said.of), said.ways),
  };
}

/** The last time a masking is known to have run, for their order. */
function knownAt({ at, after }: KeptMasking): number {
  return Date.parse(at ?? after ?? '') || 0;
}

/** Whether two lists name the same objects, whatever their order and their case. */
function sameObjects(a: readonly string[], b: readonly string[]): boolean {
  return maskingLineOf(a) === maskingLineOf(b);
}

/** Records a masking left, as it counted them, or its set; undefined when neither says. */
function leftOf({ checkpoint, set }: KeptMasking): number | undefined {
  if (checkpoint?.left !== undefined) return checkpoint.left;
  if (!set || set.objects.some((o) => o.counted === undefined)) return undefined;
  return set.objects.reduce((sum, o) => {
    const done = o.slices.reduce((rows, s) => rows + s.masked + s.nothingToMask, 0);
    return sum + Math.max(0, (o.counted ?? 0) - done);
  }, 0);
}

/**
 * How many records a masking left, counted in the org: those past where it
 * stopped, those the org refused, and those of the call it stopped during.
 * Undefined when the org would not count them, or nothing says which they are.
 *
 * @param countPast - The records of an object the masking holds to, past a
 *   row; null when the org will not count them, or nothing says which they are.
 */
export async function countedLeft(
  checkpoint: MaskingCheckpoint,
  countPast: (objectApiName: string, afterId: string | undefined) => Promise<number | null>,
): Promise<number | undefined> {
  let left = 0;
  for (const o of checkpoint.objects) {
    left += o.refused.length + (o.unconfirmed?.length ?? 0);
    if (o.done) continue;
    const past = await countPast(o.objectApiName, o.afterId);
    if (past === null) return undefined;
    left += past;
  }
  return left;
}

/** The maskings of the orgs of a store that stopped before their end. */
export class MaskingsWaiting {
  /** @param deps - What they are read from. */
  constructor(private readonly deps: MaskingsWaitingDeps) {}

  /**
   * The maskings of an org that did not end, the last to stop first: a run
   * killed is read from its journal. Those kept under another name of the org
   * are among them, each with the name it is kept under.
   *
   * @param templateId - Those of one template; of every one when absent.
   */
  keptOn(orgId: string, templateId?: string): KeptMasking[] {
    const { names, holds } = this.deps.alsoNamed?.(orgId) ?? NO_OTHER_NAME;
    return [
      ...this.keptUnder(orgId, templateId),
      ...names.flatMap((name) => this.keptUnder(name, templateId).filter(holds)),
    ].sort((a, b) => knownAt(b) - knownAt(a));
  }

  /**
   * The name the store keeps under the masking a request carries on, or that
   * stands in the way of a run of its template: its own, but where another
   * name of the org keeps the one given the same objects and filter, or the
   * set of slices of the template left open.
   */
  nameFor(asked: { orgId: string; templateId: string } & MaskingScope): string {
    const kept = this.keptOn(asked.orgId, asked.templateId);
    const one = kept.find((each) => isAsked(each, asked)) ?? kept.find(({ set }) => set);
    return one?.orgId ?? asked.orgId;
  }

  /**
   * Keep under the Organization Id they ran in the maskings an alias kept
   * before it reached another org: a run there would take their place, and the
   * org they left in part masked, reached by another alias, is still to finish.
   */
  keepApart(orgId: string, templateId: string): void {
    for (const one of this.keptUnder(orgId, templateId)) {
      const ranIn = this.deps.ranElsewhere?.(one);
      if (ranIn === undefined || ranIn === orgId) continue;
      this.deps.journals.fileUnder(ranIn, orgId, templateId, one.id);
    }
  }

  /** {@link keptOn}, of what is kept under one name. */
  private keptUnder(orgId: string, templateId?: string): KeptMasking[] {
    const open = this.deps
      .sets()
      .list(orgId)
      .filter((set) => set.kind === 'masking' && set.state === 'open');
    const templates =
      templateId !== undefined
        ? [templateId]
        : new Set([
            ...this.deps.checkpoints().templatesOf(orgId),
            ...this.deps.journals.templatesOf(orgId),
            ...open.flatMap((set) => set.templateId ?? []),
          ]);
    return [...templates].flatMap((id) => {
      const kept = this.deps.journals.everyLeft(orgId, id).flatMap((one): KeptMasking[] => {
        const setId = one.checkpoint?.setId;
        if (setId === undefined) return [{ ...one, orgId, templateId: id }];
        // Where a run was in a set that is no longer open serves no resume.
        const set = open.find((each) => each.setId === setId);
        return set ? [this.ofSet(set, id, one)] : [];
      });
      const unplaced = open.filter(
        (set) => set.templateId === id && !kept.some((one) => one.set?.setId === set.setId),
      );
      return [...kept, ...unplaced.map((set) => this.ofSet(set, id))];
    });
  }

  private ofSet(set: BackupSet, templateId: string, kept?: MaskingLeft): KeptMasking {
    const [only, another] = set.objects;
    const here = this.deps.slicesOn?.(set.orgId) === set.setId;
    // Its first run gives the set its id, and each says it is the one that
    // writes it where it keeps its place.
    const elsewhere = this.deps
      .writtenByOthers(set.orgId)
      .find(({ runId }) => runId === set.setId || runId === kept?.checkpoint?.id);
    return {
      id: set.setId,
      named: true,
      ...(kept?.after === undefined ? { at: set.lastActivityAt } : {}),
      objects: set.objects.map((o) => o.objectApiName),
      ...(only && !another
        ? {
            asked: {
              objects: [only.objectApiName],
              ...(only.where !== undefined ? { where: only.where } : {}),
            },
          }
        : {}),
      ...kept,
      orgId: set.orgId,
      templateId,
      set,
      ...(here ? { goesOn: set.setId } : {}),
      ...(!here && elsewhere ? { goesOn: elsewhere.runId, elsewhere } : {}),
    };
  }

  /** One, as a surface says it. */
  said(one: KeptMasking): MaskingWaiting {
    const template = this.deps.templateOf(one.templateId);
    const given = this.givenTo(one, template);
    const way = this.wayOf(one, template, given);
    const where = one.asked?.where ?? given?.asked.where;
    const left = leftOf(one);
    const historyOf = one.checkpoint ? historyToDeleteOf(one.checkpoint) : 0;
    const unanswered = this.unansweredOf(one);
    return {
      id: one.id,
      ...(one.set ? { setId: one.set.setId } : {}),
      templateId: one.templateId,
      ...(template ? { templateName: template.name } : {}),
      objects: [...one.objects],
      ...(where !== undefined ? { where } : {}),
      ...(one.line === undefined && !one.set && !given ? { filterUnknown: true as const } : {}),
      ...(one.at !== undefined ? { stoppedAt: one.at } : {}),
      ...(one.after !== undefined ? { stoppedAfter: one.after } : {}),
      ...(left !== undefined ? { left } : {}),
      ...(historyOf > 0 ? { historyOf } : {}),
      ...(unanswered ? { unanswered } : {}),
      ...(one.goesOn !== undefined ? { goesOn: true as const } : {}),
      ...(reachedItsEnd(one) ? { wentToEnd: true as const } : {}),
      ...way,
    };
  }

  /**
   * The records of the call one stopped during, which got no answer: the org
   * may mask them whatever becomes of it. Undefined when each of its calls was
   * answered, and while it goes on.
   */
  unansweredOf({ orgId, id, goesOn, checkpoint, set }: KeptMasking): MaskingUnanswered | undefined {
    if (goesOn !== undefined) return undefined;
    const runs = [id, set?.setId, checkpoint?.id].filter((run) => run !== undefined);
    const left = unansweredOf(this.deps.journals.calls.ofMasking(orgId, runs, checkpoint));
    // In slices, each is backed up before a record of it is masked.
    const inBackup = set !== undefined || this.deps.isKept(`${id}-snapshot`);
    return left && { ...left, ...(inBackup ? { inBackup: true as const } : {}) };
  }

  /** Those of an org, as a surface says them, the last to stop first. */
  saidOn(orgId: string): MaskingWaiting[] {
    return this.keptOn(orgId).map((one) => this.said(one));
  }

  /**
   * What a run is asked for to carry one on, or why none does. An earlier
   * version kept neither the objects its request named nor its filter: what
   * it was asked for is what gives the run the rules, the objects and the
   * filter it was kept for.
   */
  private wayOf(
    one: KeptMasking,
    template: ListedAnonymizationTemplate | undefined,
    given: GivenTo | undefined,
  ): Pick<MaskingWaiting, 'resume' | 'notResumed'> {
    if (one.goesOn !== undefined) return {};
    if (!one.checkpoint) return { notResumed: 'noPlace' };
    if (!template) return { notResumed: 'templateGone' };
    if (!this.hasItsSnapshot(one.checkpoint)) return { notResumed: 'snapshotGone' };
    if (this.deps.ranElsewhere?.(one)) return { notResumed: 'otherOrg' };
    if (given) {
      const { objects, where } = given.asked;
      return {
        resume: {
          ...(objects ? { objects: [...objects] } : {}),
          ...(where !== undefined ? { where } : {}),
        },
      };
    }
    // With a filter that nothing says, whether the rules changed is not known either.
    return one.line === undefined && !one.set ? {} : { notResumed: 'rulesChanged' };
  }

  /**
   * Whether what a resume reads back is kept: the snapshot of a run of whole
   * objects, unless it said it took none. In slices, each has a backup of its
   * own, which its resume checks.
   */
  private hasItsSnapshot({ id, setId, snapshot }: MaskingCheckpoint): boolean {
    return setId !== undefined || snapshot === false || this.deps.isKept(`${id}-snapshot`);
  }

  /**
   * What one was asked for and the rules it masks by, where the rules its
   * template has now are those it was given; undefined where they are not, or
   * where nothing says which they were.
   */
  private givenTo(
    { checkpoint, asked, set, objects }: KeptMasking,
    template: ListedAnonymizationTemplate | undefined,
  ): GivenTo | undefined {
    if (!checkpoint || !template) return undefined;
    const automatic = isAutomaticTemplate(template);
    const rules = automatic ? (rulesKeptWith(checkpoint) ?? []) : template.rules;
    const ask = asked ?? askedWithoutFilter(objects, rules);
    return maskingFingerprint(rules, objects, ask.where, set?.size) === checkpoint.fingerprint
      ? { asked: ask, rules }
      : undefined;
  }

  /**
   * The rows of one of its objects a masking holds to, as its run does: those
   * of its filter, or the person accounts alone, of Account planned for them.
   * Undefined where nothing kept of it says them.
   */
  rowsOf(one: KeptMasking, objectName: string): { where?: string } | undefined {
    const held = (where: string | undefined) => (where !== undefined ? { where } : {});
    const inSet = one.set?.objects.find((o) => sameObject(o.objectApiName, objectName));
    if (inSet) return held(inSet.where);
    const given = this.givenTo(one, this.deps.templateOf(one.templateId));
    if (given) return held(whereOfObject(given.asked, given, objectName));
    // Its rules changed since, or gone, whether they named Account is not known.
    const { asked } = one;
    if (!asked || (!asked.objects && sameObject(objectName, ACCOUNT))) return undefined;
    return held(filterOf(asked));
  }

  /**
   * The masking a request gives up: the one it names; the one that was given
   * its objects and its filter; or, when it names none, the only one of its
   * template.
   */
  toGiveUp(
    asked: { orgId: string; templateId: string; abandonRun?: string } & MaskingScope,
  ): ToGiveUp {
    const { orgId, templateId, abandonRun } = asked;
    if (abandonRun !== undefined) {
      const given = this.named(orgId, abandonRun);
      if (given) return { given };
      const withdrawn = this.withdrawn(orgId, abandonRun);
      return { none: true, others: this.keptOn(orgId), ...(withdrawn ? { withdrawn } : {}) };
    }
    const ofTemplate = this.keptOn(orgId, templateId);
    const scoped = asked.objects !== undefined || (asked.where?.trim() ?? '') !== '';
    const found = scoped ? ofTemplate.filter((one) => isAsked(one, asked)) : ofTemplate;
    const [given, another] = found;
    if (another) return { several: found };
    return given ? { given } : { none: true, others: this.keptOn(orgId) };
  }

  /** When and why a masking kept once went, by its run. */
  withdrawn(orgId: string, id: string): WithdrawnMasking | undefined {
    const { withdrawn } = this.deps.checkpoints();
    for (const name of [orgId, ...(this.deps.alsoNamed?.(orgId)?.names ?? [])]) {
      const went = withdrawn.of(name, id);
      if (went) return went;
    }
    return undefined;
  }

  /** The masking of an org a run's id, or a set's, names. */
  named(orgId: string, id: string): KeptMasking | undefined {
    return this.keptOn(orgId).find((one) => one.id === id || one.set?.setId === id);
  }

  /**
   * The rules a masking with the automatic template, whose rules no store
   * holds, was given: of the one named, or of the one given these objects and
   * this filter; of a run in slices left open otherwise.
   */
  rulesOf(
    orgId: string,
    templateId: string,
    asked: MaskingScope & { resumeFrom?: string },
  ): AnonymizationTemplateRule[] | undefined {
    const kept = this.keptOn(orgId, templateId);
    const one =
      asked.resumeFrom !== undefined
        ? kept.find(({ checkpoint }) => checkpoint?.id === asked.resumeFrom)
        : (kept.find((each) => isAsked(each, asked)) ?? kept.find(({ set }) => set !== undefined));
    return rulesKeptWith(one?.checkpoint);
  }

  /**
   * The maskings of a template a run finds stopped as it begins, for what its
   * end says of them.
   */
  beside(orgId: string, templateId: string): MaskingsBeside {
    const kept = this.keptOn(orgId, templateId).filter((one) => one.goesOn === undefined);
    return new MaskingsBeside(this, { orgId, templateId }, kept);
  }

  /**
   * Give up one of whole objects: what is kept of it goes, unless it goes on.
   *
   * @param why - What is noted of it; that no resume could carry it on, when none could.
   */
  giveUp(
    { orgId, templateId, id, checkpoint }: KeptMasking,
    why: WithdrawnBecause = checkpoint && !this.hasItsSnapshot(checkpoint)
      ? 'snapshotGone'
      : 'givenUp',
  ): MaskingStopped {
    return this.deps.journals.giveUp(orgId, templateId, id, why);
  }
}

/** A run that ended, for what it says of the other maskings of its org. */
export interface EndedMasking {
  /** Its run, or the first of those it carries on, and its set. */
  id: string;
  setId?: string;
  /**
   * Of a run of every record of its objects, held to no filter, that masked
   * them all: its rules, its objects, and whether it deleted the field history
   * of what it masked.
   */
  whole?: {
    rules: readonly AnonymizationTemplateRule[];
    objects: readonly string[];
    purged?: boolean;
    /** Whether it deleted the feed posts people commented on too. */
    commentedPosts?: boolean;
  };
}

/** What the end of a run says of the other maskings of its org. */
export interface OthersAtEnd {
  /** Those it gave up, having masked what they left; absent when there are none. */
  covered?: MaskingWaiting[];
  /** Those that still wait; absent when none does. */
  waiting?: MaskingWaiting[];
}

/** The maskings a run found stopped as it began: see {@link MaskingsWaiting.beside}. */
export class MaskingsBeside {
  /**
   * @param waiting - Where they are read.
   * @param run - The org and the template of the run.
   * @param before - Those of its template that had stopped as it began.
   */
  constructor(
    private readonly waiting: MaskingsWaiting,
    private readonly run: { orgId: string; templateId: string },
    private readonly before: readonly KeptMasking[],
  ) {}

  /**
   * What the end of the run says of the others. Those it covers are given up,
   * and said: a run of every record of the same objects, by the same rules,
   * masked what they left, and their resume would mask it again, another way.
   * Any other stays, and is named.
   */
  atEnd(ended: EndedMasking): OthersAtEnd {
    const own = new Set([ended.id, ...(ended.setId !== undefined ? [ended.setId] : [])]);
    const others = this.before.filter(({ id }) => !own.has(id));
    const { whole } = ended;
    const covered = whole ? others.filter((one) => isCovered(one, whole)) : [];
    const said = covered.map((one) => this.waiting.said(one));
    for (const one of covered) this.waiting.giveUp(one, 'covered');
    const waiting = this.waiting
      .saidOn(this.run.orgId)
      .filter(({ id, setId }) => !own.has(id) && !(setId !== undefined && own.has(setId)));
    return {
      ...(said.length > 0 ? { covered: said } : {}),
      ...(waiting.length > 0 ? { waiting } : {}),
    };
  }
}

/**
 * Whether a run of every record of `objects` masked what a masking that had
 * stopped as it began left: of objects among its own, whatever filter held
 * them, by the same rules. One in slices is ended by its set. One asked to
 * delete the field history of what it masks waits for a run that deleted it
 * too, as the records it left still have theirs; and it keeps the history it
 * had still to delete of those it masked.
 */
function isCovered(
  { checkpoint, asked, objects, set }: KeptMasking,
  run: NonNullable<EndedMasking['whole']>,
): boolean {
  if (!checkpoint || set || objects.length === 0) return false;
  const { history } = checkpoint;
  if (history && !run.purged) return false;
  if (history?.commentedPosts && !run.commentedPosts) return false;
  if (historyToDeleteOf(checkpoint) > 0) return false;
  const masked = new Set(run.objects.map((name) => name.toLowerCase()));
  if (!objects.every((name) => masked.has(name.toLowerCase()))) return false;
  return (
    maskingFingerprint(run.rules, objects, asked?.where) === checkpoint.fingerprint ||
    everyRuleOf(checkpoint, run.rules)
  );
}

/** What a run's end adds of {@link OthersAtEnd}, in words; empty when there are none. */
export function othersAtEndSentence({ covered, waiting }: OthersAtEnd, ways: WaitingWays): string {
  return coveredSentence(covered ?? []) + othersWaitSentence(waiting ?? [], ways);
}

/** Whether a run masks each field a checkpoint keeps the rules of the way it did. */
function everyRuleOf(
  { rules }: MaskingCheckpoint,
  run: readonly AnonymizationTemplateRule[],
): boolean {
  const said = (rule: { fieldPattern: string; ruleType: string; config?: unknown }): string =>
    JSON.stringify([rule.fieldPattern.toLowerCase(), rule.ruleType, rule.config ?? null]);
  const known = new Set(run.map(said));
  return rules !== undefined && rules.length > 0 && rules.every((rule) => known.has(said(rule)));
}

/** Whether a masking was given these objects and this filter. */
function isAsked(one: KeptMasking, scope: MaskingScope): boolean {
  const { asked } = one;
  if (!asked) {
    // An earlier version's: its filter is not known, nor whether its objects were named.
    return scope.objects === undefined || sameObjects(one.objects, scope.objects);
  }
  if ((asked.where ?? '') !== (scope.where?.trim() ?? '')) return false;
  if (scope.objects === undefined) return asked.objects === undefined;
  return sameObjects(asked.objects ?? one.objects, scope.objects);
}

/**
 * What a masking an earlier version kept was asked for, had it no filter: its
 * template, when its rules name its objects, Account beside them for its
 * person accounts; the objects otherwise.
 */
function askedWithoutFilter(
  objects: readonly string[],
  rules: readonly AnonymizationTemplateRule[],
): { objects?: string[]; where?: string } {
  const named = [...new Set(rules.map((rule) => rule.fieldPattern.split('.')[0] ?? ''))];
  const others = objects.filter((name) => name.toLowerCase() !== ACCOUNT.toLowerCase());
  return sameObjects(named, objects) || sameObjects(named, others) ? {} : { objects: [...objects] };
}

/** What one left, after its name: the records not masked, and those masked whose history and posts it had still to delete. */
export function leftInWords({ left, historyOf }: MaskingWaiting): string {
  return (
    (left !== undefined ? `, ${left} record(s) left` : '') +
    (historyOf !== undefined
      ? `, the field history and the feed of ${historyOf} it masked to delete`
      : '')
  );
}

/** One, in a sentence: its run, its objects, whether it has a filter, what it left, and that it goes on. */
function namedInWords(one: MaskingWaiting): string {
  const of = one.setId !== undefined ? `set ${one.setId}` : `run ${one.id}`;
  const held =
    one.where !== undefined
      ? ', held to a filter'
      : one.filterUnknown
        ? ', whose filter was not kept'
        : '';
  const left = leftInWords(one) + (one.goesOn ? ', still going on' : '');
  return (
    `${of} (${one.objects.join(', ') || 'objects not kept'}${held}, with ` +
    `${one.templateName ?? 'a template deleted since'}${left})`
  );
}

/** Several, in a sentence. */
export function maskingsInWords(maskings: readonly MaskingWaiting[]): string {
  const named = maskings.slice(0, NAMED_AT_MOST).map(namedInWords);
  const more = maskings.length - named.length;
  return named.join(', ') + (more > 0 ? `, and ${more} more` : '');
}

/** What a run's end says of the other maskings of the org that wait; empty when none does. */
export function othersWaitSentence(
  others: readonly MaskingWaiting[],
  { both, listed }: WaitingWays,
): string {
  const { stopped, ended } = byHowTheyEnded(others);
  if (stopped.length + ended.length === 0 || listed) return '';
  const said = (waits: readonly MaskingWaiting[], how: string): string => {
    if (waits.length === 0) return '';
    const one = waits.length === 1;
    return (
      ` ${one ? 'Another masking' : `${waits.length} other maskings`} of the org ${how} and ` +
      `still ${one ? 'waits' : 'wait'}: ${maskingsInWords(waits)}.`
    );
  };
  return (
    said(stopped, `stopped before ${stopped.length === 1 ? 'its' : 'their'} end`) +
    said(ended, 'ended with something left') +
    ` ${both}`
  );
}

/** What a run says of those it gave up, whose records it masked; empty when there are none. */
function coveredSentence(covered: readonly MaskingWaiting[]): string {
  if (covered.length === 0) return '';
  const one = covered.length === 1;
  return (
    ` It masked every record ${maskingsInWords(covered)} had left, with the same rules: ` +
    `${one ? 'that one is' : 'those are'} given up, with nothing left to resume.`
  );
}
