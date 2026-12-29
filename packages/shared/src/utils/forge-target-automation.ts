import type {
  EmailSender,
  ForgeEmailLimit,
  ForgePermissionSetGrant,
  ForgeRemovalRisk,
  ForgeSweepListing,
  ForgeTargetAutomation,
  ForgeTargetAutomationUnread,
  ForgeTargetFlow,
  ForgeTargetObjectAutomation,
  ForgeTriggerEvent,
} from '../types/forge.types.js';
import { LOCKED_PAST_DRAFT } from '../constants/status-children.js';
import type { StillRunning } from './automation-mute.js';

/**
 * A write a run or its removal makes of a record: the insert of every record
 * a run creates, the update of those it writes a second time — a lookup
 * filled in once its record exists, an order given back its status — or that
 * a removal gives back their values from before the run, the delete of a
 * removal, and the undelete of a removal that brings back from the recycle
 * bin what its run deleted, as a Sync run's removal does.
 */
export type ForgeAutomationWrite = 'insert' | 'update' | 'delete' | 'undelete';

/**
 * The writes a Forge run and its removal make: neither takes a record back
 * from the recycle bin.
 */
export type ForgeRunWrite = Exclude<ForgeAutomationWrite, 'undelete'>;

/** What one write of a record fires of the target's automation. */
export interface ForgeAutomationFired {
  /** A record-triggered flow, an Apex trigger, a Process Builder process, or a workflow rule. */
  kind: 'flow' | 'trigger' | 'process' | 'workflowRule';
  /** The flow's, process's or rule's label, or the trigger's name. */
  name: string;
  /** Before the record is saved — or deleted — after it, or both: a trigger can run on both. */
  when: 'before' | 'after' | 'beforeAndAfter';
  /** The flow, process or rule as it was read; absent for a trigger. */
  flow?: ForgeTargetFlow;
  /**
   * True when the user the run writes as holds a custom permission that keeps
   * it from doing anything: it fires for other users, not for this run.
   */
  keptQuiet?: boolean;
}

/** What one write of a Forge run fires on an object, the writes that fire nothing left out. */
export interface ForgeAutomationOfWrite {
  write: ForgeRunWrite;
  fired: ForgeAutomationFired[];
}

/**
 * The writes that start a flow, by what `RecordTriggerType` says. None of
 * them is an undelete: a record-triggered flow has no undelete event, and
 * the read takes a process or a workflow rule to start on a save.
 */
const FLOW_WRITES: Readonly<Record<ForgeTargetFlow['startsOn'], readonly ForgeAutomationWrite[]>> =
  {
    create: ['insert'],
    update: ['update'],
    createAndUpdate: ['insert', 'update'],
    delete: ['delete'],
  };

/**
 * The trigger events of each write, before then after. An undelete has no
 * before: Apex runs a trigger after one, `afterUndelete`, and only then.
 */
const TRIGGER_EVENTS: Readonly<
  Record<ForgeAutomationWrite, readonly [ForgeTriggerEvent | undefined, ForgeTriggerEvent]>
> = {
  insert: ['beforeInsert', 'afterInsert'],
  update: ['beforeUpdate', 'afterUpdate'],
  delete: ['beforeDelete', 'afterDelete'],
  undelete: [undefined, 'afterUndelete'],
};

/** The writes of a Forge run, in the order {@link automationByWrite} lists them. */
const RUN_WRITES: readonly ForgeRunWrite[] = ['insert', 'update', 'delete'];

/** Every write, a removal's undelete last. */
const WRITES: readonly ForgeAutomationWrite[] = [...RUN_WRITES, 'undelete'];

/**
 * Whether the user the run writes as holds a permission that keeps `flow`
 * from doing anything: a bypass is only read as one when it ends the whole of
 * it, start condition or the Decision every path of it starts with.
 */
function keptQuiet(flow: ForgeTargetFlow): boolean {
  return flow.permissions.some((permission) => permission.bypass && permission.held === true);
}

/**
 * What one write of a record of `object` fires in the target, in the order
 * the platform runs it: the flows before the save, the triggers, the workflow
 * rules, the processes, then the flows after it. An undelete fires the
 * triggers that run after one, and nothing else.
 */
function firedOn(
  object: ForgeTargetObjectAutomation,
  write: ForgeAutomationWrite,
): ForgeAutomationFired[] {
  const starting = (list: readonly ForgeTargetFlow[] | undefined): ForgeTargetFlow[] =>
    (list ?? []).filter((flow) => FLOW_WRITES[flow.startsOn].includes(write));
  const entry =
    (kind: ForgeAutomationFired['kind']) =>
    (f: ForgeTargetFlow): ForgeAutomationFired => ({
      kind,
      name: f.label,
      when: f.timing === 'afterSave' ? 'after' : 'before',
      flow: f,
      ...(keptQuiet(f) ? { keptQuiet: true } : {}),
    });
  const flows = starting(object.flows);
  const [before, after] = TRIGGER_EVENTS[write];
  const triggers = object.triggers.flatMap((trigger): ForgeAutomationFired[] => {
    const runsBefore = before !== undefined && trigger.events.includes(before);
    const runsAfter = trigger.events.includes(after);
    if (!runsBefore && !runsAfter) return [];
    const when = runsBefore && runsAfter ? 'beforeAndAfter' : runsBefore ? 'before' : 'after';
    return [{ kind: 'trigger', name: trigger.name, when }];
  });
  return [
    ...flows.filter((f) => f.timing !== 'afterSave').map(entry('flow')),
    ...triggers,
    ...starting(object.workflowRules).map(entry('workflowRule')),
    ...starting(object.processes).map(entry('process')),
    ...flows.filter((f) => f.timing === 'afterSave').map(entry('flow')),
  ];
}

/**
 * What one write of a record of `object` fires in the target, in the order
 * the platform runs it, an undelete included: what a run that mutes the
 * target's automation plans from, write by write.
 */
export function automationFiredOn(
  object: ForgeTargetObjectAutomation,
  write: ForgeAutomationWrite,
): ForgeAutomationFired[] {
  return firedOn(object, write);
}

/**
 * What each write a Forge run makes of a record of `object` fires in the
 * target ({@link firedOn}). A flow that starts on a record created or
 * updated fires on both writes, and is listed under each. A trigger that
 * runs on an undelete alone is under none: a Forge run never takes a record
 * back from the recycle bin.
 */
export function automationByWrite(object: ForgeTargetObjectAutomation): ForgeAutomationOfWrite[] {
  return RUN_WRITES.map((write) => ({ write, fired: firedOn(object, write) })).filter(
    (entry) => entry.fired.length > 0,
  );
}

/** Every flow, process and workflow rule the target runs on the objects of `automation`. */
function flowsOf(automation: Pick<ForgeTargetAutomation, 'objects'>): ForgeTargetFlow[] {
  return automation.objects.flatMap((object) => [
    ...object.flows,
    ...(object.processes ?? []),
    ...(object.workflowRules ?? []),
  ]);
}

/**
 * The custom permissions that keep a flow, a process or a workflow rule of
 * the target from doing anything for the user who holds them, each once, in
 * name order: assigned to the user a run writes as, they keep those quiet. A
 * permission a condition names any other way is not among them.
 */
export function bypassPermissionsOf(automation: Pick<ForgeTargetAutomation, 'objects'>): string[] {
  const names = flowsOf(automation).flatMap((flow) =>
    flow.permissions.filter((permission) => permission.bypass).map(({ name }) => name),
  );
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/**
 * Those of {@link bypassPermissionsOf} the user the run writes as already
 * holds, as the read found them: what they keep quiet stays quiet for the run.
 */
export function heldBypassPermissionsOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
): string[] {
  const names = flowsOf(automation).flatMap((flow) =>
    flow.permissions
      .filter((permission) => permission.bypass && permission.held === true)
      .map(({ name }) => name),
  );
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/**
 * The parts the read takes one item at a time — start conditions,
 * definitions, the permissions of the user — where one refused leaves what
 * the rest found standing.
 */
const PARTS_READ_IN_PIECES: ReadonlySet<ForgeTargetAutomationUnread['part']> = new Set([
  'conditions',
  'definitions',
  'userPermissions',
]);

/**
 * Whether what could not be read leaves "nothing runs on these objects"
 * unsaid: a part read whole that the target refused — its flows, its
 * triggers, its rules — was never seen, which is not the same as empty.
 */
export function blindedBy(unread: readonly ForgeTargetAutomationUnread[]): boolean {
  return unread.some(({ part }) => !PARTS_READ_IN_PIECES.has(part));
}

/**
 * How many flows, triggers, processes and workflow rules of the target fire
 * as a run inserts its records: those a permission of the user the run writes
 * as keeps quiet do not.
 */
export function firedOnInsert(automation: Pick<ForgeTargetAutomation, 'objects'>): number {
  return automation.objects.reduce(
    (sum, object) =>
      sum +
      (automationByWrite(object)
        .find((entry) => entry.write === 'insert')
        ?.fired.filter((fired) => fired.keptQuiet !== true).length ?? 0),
    0,
  );
}

/** One flow, trigger, process or rule that fires as a write writes a record of its object. */
export interface ForgeFiredOnWrite {
  objectApiName: string;
  write: ForgeAutomationWrite;
  kind: ForgeAutomationFired['kind'];
  /** The flow's, process's or rule's label, or the trigger's name. */
  name: string;
  when: ForgeAutomationFired['when'];
}

/**
 * What fires in the target as `write` writes the records of the objects `on`
 * keeps — every object unless told — per object. What a bypass the user the
 * run writes as holds keeps quiet does not fire for its records, and is left
 * out, as the Automation tab counts it.
 */
export function firedOnWriteOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  write: ForgeAutomationWrite,
  on: (objectApiName: string) => boolean = () => true,
): ForgeFiredOnWrite[] {
  return automation.objects
    .filter((object) => on(object.objectApiName))
    .flatMap((object) =>
      firedOn(object, write)
        .filter((fired) => fired.keptQuiet !== true)
        .map((fired) => ({
          objectApiName: object.objectApiName,
          write,
          kind: fired.kind,
          name: fired.name,
          when: fired.when,
        })),
    );
}

/** The emails each record a run inserts into one object makes the target send, against one daily limit. */
export interface ForgeEmailsPerInsert {
  objectApiName: string;
  limit: ForgeEmailLimit;
  /** The emails sent per record inserted. */
  perRecord: number;
  /** The flows, processes and rules that send them, by label. */
  sentBy: string[];
  /**
   * Set on the single emails of an object whose records fire email alerts,
   * where the org counts its alerts against its single emails too, as a
   * Developer Edition does: the alerts are among `perRecord`. What tells it,
   * once the single emails a flow sends are counted against the workflow
   * emails as well.
   */
  alertsAmong?: true;
}

/**
 * The emails the target sends as a run inserts its records, per object and
 * daily limit: those of the flows, processes and workflow rules that fire on
 * insert and that no bypass the run's user holds keeps quiet. Each email
 * action counts once a record, whatever path of the flow it is on — the
 * asynchronous one sends too — and whatever condition its Decisions test,
 * which is not read: an estimate that errs says too much.
 */
export function emailsPerInsertOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
): ForgeEmailsPerInsert[] {
  return emailsPerWriteOf(automation, 'insert');
}

/**
 * The emails the target sends as `write` writes records, per object and daily
 * limit, counted as {@link emailsPerInsertOf} counts an insert's: what a
 * rewind's updates, deletes and undeletes make an org send. A flow starts on
 * no undelete, and an Apex trigger's emails are not read: an undelete counts
 * none of either.
 *
 * A flow, a process or a rule whose definition was not read — refused, past
 * the read's bound, or hidden by the package that installed it — has no
 * actions here, and counts as sending none: what says it was not counted is
 * the extension's `emailsUncountedOf` (`ForgeRunGate`), which a count of
 * these goes with.
 */
export function emailsPerWriteOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  write: ForgeAutomationWrite,
): ForgeEmailsPerInsert[] {
  return automation.objects.flatMap((object) => {
    const fired = firedOn(object, write).filter((entry) => entry.keptQuiet !== true);
    const byLimit = new Map<ForgeEmailLimit, ForgeEmailsPerInsert>();
    for (const entry of fired) {
      for (const message of entry.flow?.messages ?? []) {
        if (message.kind !== 'email' || !message.limit) continue;
        const sum = byLimit.get(message.limit) ?? {
          objectApiName: object.objectApiName,
          limit: message.limit,
          perRecord: 0,
          sentBy: [],
        };
        sum.perRecord++;
        if (!sum.sentBy.includes(entry.name)) sum.sentBy.push(entry.name);
        byLimit.set(message.limit, sum);
      }
    }
    return [...byLimit.values()];
  });
}

/**
 * Whether something of what a flow, a process or a rule does is not known: its
 * definition was not read, or that of a flow it calls was not.
 */
export function notAllRead(flow: Pick<ForgeTargetFlow, 'condition' | 'callsUnread'>): boolean {
  return flow.condition !== 'read' || (flow.callsUnread?.length ?? 0) > 0;
}

/**
 * The package that installed a flow or a process the read could not take, by
 * its namespace: the one the read found hides it (`hiddenByPackage`), or what
 * its API name holds before two underscores, which a flow's own name never
 * does. Two orgs answered for a flow a package runs after the save of its
 * object: one named its active version `<its name>-1`, in no form an id takes;
 * the other gave a version by its id with a definition emptied of all it does.
 * No user reads either, and what it sends is never counted. Undefined for any
 * other.
 */
export function hidingPackageOf(
  flow: Pick<ForgeTargetFlow, 'apiName' | 'condition' | 'hiddenByPackage'>,
): string | undefined {
  if (flow.condition !== 'unreadable') return undefined;
  if (flow.hiddenByPackage !== undefined) return flow.hiddenByPackage;
  const at = flow.apiName.indexOf('__');
  return at > 0 ? flow.apiName.slice(0, at) : undefined;
}

/** `hiddenByPackage` of what a package hides, as each list of a run's automation says it: nothing for any other. */
export function hiddenBy(namespace: string | undefined): { hiddenByPackage?: string } {
  return namespace === undefined ? {} : { hiddenByPackage: namespace };
}

/**
 * What of the target's automation may send an email as a run writes, from
 * what still runs once its mute's plan holds (`stillRunningOf`): the one list
 * the run reads the org's deliverability for, and asks about when the org
 * delivers them. Each once on its object, though it fires on two writes, in
 * the order the run's objects were given:
 *
 * - a flow, a process or a workflow rule with an email action — a Send Email,
 *   an email alert — on whichever path of it (`email`);
 * - one whose definition was not read — refused, past the read's bound, or
 *   hidden by the package that installed it, which it names
 *   (`hiddenByPackage`) — which may send one (`notRead`);
 *   and a flow it calls whose definition was not, under that flow's name.
 *   One that runs before the save sends nothing, and is not among them; one
 *   that runs before a delete may, and is;
 * - the assignment rules of the objects the run inserts or writes again, when
 *   it applies them (`--apply-assignment-rules`): they can mail the owner
 *   they assign (`assignment`).
 *
 * An Apex trigger is never among them: what its code sends is not read
 * anywhere, and a trigger on every Developer Edition would ask on an email
 * nothing reads. An undelete fires triggers alone, so it adds none. What a
 * bypass the user holds, or the mute's plan, keeps quiet is not in `running`.
 *
 * @param running - What still runs for the run ({@link StillRunning}).
 * @param options.writes - The writes the run makes, as `stillRunningOf` was
 *   given them: which objects' assignment rules it applies. Every write of
 *   every object when not told.
 */
export function emailSendersOf(
  running: Pick<StillRunning<Pick<ForgeTargetAutomation, 'objects'>>, 'automation' | 'firing'>,
  options: {
    applyAssignmentRules?: boolean;
    writes?: (objectApiName: string, write: ForgeAutomationWrite) => boolean;
  } = {},
): EmailSender[] {
  const writes = options.writes ?? (() => true);
  const senders: EmailSender[] = [];
  const seen = new Set<string>();
  const add = (sender: EmailSender): void => {
    const key = `${sender.objectApiName}\u0000${sender.kind}\u0000${sender.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    senders.push(sender);
  };
  for (const object of running.automation.objects) {
    for (const entry of running.firing) {
      if (entry.objectApiName !== object.objectApiName) continue;
      const { flow } = entry;
      if (entry.kind === 'trigger' || flow === undefined) continue;
      const sends = (flow.messages ?? []).some((message) => message.kind === 'email');
      const { objectApiName } = entry;
      const mayHaveSent = flow.condition !== 'read' && flow.timing !== 'beforeSave';
      if (sends || mayHaveSent) {
        add({
          objectApiName,
          kind: entry.kind,
          name: entry.name,
          why: sends ? 'email' : 'notRead',
          ...(sends ? {} : hiddenBy(hidingPackageOf(flow))),
        });
      }
      for (const { name, hiddenByPackage } of flow.callsUnread ?? []) {
        add({ objectApiName, kind: 'flow', name, why: 'notRead', ...hiddenBy(hiddenByPackage) });
      }
    }
    const written =
      writes(object.objectApiName, 'insert') || writes(object.objectApiName, 'update');
    if (options.applyAssignmentRules !== true || !written) continue;
    for (const rule of object.assignmentRules ?? []) {
      add({
        objectApiName: object.objectApiName,
        kind: 'assignmentRule',
        name: rule.name,
        why: 'assignment',
      });
    }
  }
  return senders;
}

/**
 * The custom permissions that keep quiet, for the user who holds them, a
 * flow, a process or a rule firing on the writes `writes` keeps, each once,
 * in name order.
 */
export function bypassesOfWrites(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): string[] {
  const names = automation.objects.flatMap((object) =>
    WRITES.filter((write) => writes(object.objectApiName, write))
      .flatMap((write) => firedOn(object, write))
      .flatMap((fired) =>
        (fired.flow?.permissions ?? []).filter((p) => p.bypass).map((p) => p.name),
      ),
  );
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/**
 * What fires in the target as a removal takes a run's records back: as it
 * sets the records of the objects `drafted` back to Draft before deleting
 * them — an activated order, which the platform deletes no other way — then
 * as it deletes the records of every object, in that order.
 */
export function firedOnRemovalOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  drafted: readonly string[],
): ForgeFiredOnWrite[] {
  const drafting = new Set(drafted);
  return [
    ...firedOnWriteOf(automation, 'update', (name) => drafting.has(name)),
    ...firedOnWriteOf(automation, 'delete'),
  ];
}

/**
 * The custom permissions that keep quiet, for the user who holds them, what a
 * removal fires ({@link firedOnRemovalOf}), each once, in name order.
 */
export function removalBypassesOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  drafted: readonly string[],
): string[] {
  const drafting = new Set(drafted);
  return bypassesOfWrites(
    automation,
    (objectApiName, write) =>
      write === 'delete' || (write === 'update' && drafting.has(objectApiName)),
  );
}

/**
 * The objects whose records each step of a removal that takes a whole run
 * back writes: those it brings back from the recycle bin, those it makes
 * again with new Ids, those it gives back their values from before the run,
 * those past Draft it sets back to Draft before deleting them, and those it
 * deletes. A Sync run's removal makes four, never the second, which only a
 * rewind to a checkpoint makes, of records the recycle bin no longer gives
 * back; a step it does not make is absent or empty.
 */
export interface ForgeRemovalSteps {
  /** Undeleted: what the run deleted. */
  bringBack?: readonly string[];
  /** Inserted: what was deleted and the recycle bin no longer gives back, made again with new Ids. */
  recreate?: readonly string[];
  /** Updated: what the run wrote over. */
  giveBack?: readonly string[];
  /** Updated: what the run created past Draft, an activated order, which the platform deletes no other way. */
  setToDraft?: readonly string[];
  /** Deleted: what the run created. */
  delete?: readonly string[];
}

/** One step of {@link ForgeRemovalSteps}. */
export type ForgeRemovalStep = keyof ForgeRemovalSteps;

/** One flow, trigger, process or rule that fires as a step of a removal writes a record of its object. */
export interface ForgeFiredOnRemovalStep extends ForgeFiredOnWrite {
  step: ForgeRemovalStep;
}

/** The write each step makes, in the order the removal makes them. */
const REMOVAL_STEPS: ReadonlyArray<readonly [ForgeRemovalStep, ForgeAutomationWrite]> = [
  ['bringBack', 'undelete'],
  ['recreate', 'insert'],
  ['giveBack', 'update'],
  ['setToDraft', 'update'],
  ['delete', 'delete'],
];

/**
 * What fires in the target as a removal takes a whole run back, step by step
 * in the order it writes — it brings back, makes again, gives back, sets back
 * to Draft, then deletes — on the objects each step writes, per object as the read
 * lists them. The undelete fires the Apex triggers that run after one: a Sync
 * run's removal brought records back from the recycle bin, and what its
 * `after undelete` triggers would run was never said.
 */
export function firedOnRemovalStepsOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  steps: ForgeRemovalSteps,
): ForgeFiredOnRemovalStep[] {
  return REMOVAL_STEPS.flatMap(([step, write]) => {
    const objects = new Set(steps[step] ?? []);
    return firedOnWriteOf(automation, write, (name) => objects.has(name)).map((fired) => ({
      ...fired,
      step,
    }));
  });
}

/**
 * A removal's steps with what its sweep deletes among its deletes: what the
 * target runs as those records go fires as it does on the run's own. On a real
 * org, a Flow on an object the sweep alone touched refused the delete of its
 * record, and neither the removal's list of what fires nor its mute had read
 * that object. The sweep sets nothing back to Draft: its objects join that one
 * step.
 *
 * @param swept - The objects it deletes records of ({@link sweepTakenObjects}).
 */
export function removalStepsWithSweep(
  steps: ForgeRemovalSteps,
  swept: readonly string[],
): ForgeRemovalSteps {
  if (swept.length === 0) return steps;
  return { ...steps, delete: [...new Set([...(steps.delete ?? []), ...swept])] };
}

/**
 * The objects a sweep deletes records of, from what it found and what it is
 * asked to take beside what is tied to the run: none for a sweep refused, none
 * of an object past the bound, which has no class and none of whose records
 * goes, and none for what is tied to nothing, or came late, while that is
 * refused.
 */
export function sweepTakenObjects(
  listing: Pick<ForgeSweepListing, 'found' | 'refusal' | 'untied' | 'lateRefusal'>,
  take: { sweepLate?: boolean; sweepUntied?: boolean },
): string[] {
  if (listing.refusal !== undefined) return [];
  const untied = take.sweepUntied === true && listing.untied?.refusal === undefined;
  const late = take.sweepLate === true && listing.lateRefusal === undefined;
  return listing.found
    .filter(
      ({ classes }) =>
        classes !== undefined &&
        (classes.made + classes.madeOver > 0 ||
          (late && classes.late > 0) ||
          (untied && classes.untied > 0)),
    )
    .map((object) => object.objectApiName);
}

/**
 * The writes each step of a removal that takes a whole run back makes, per
 * object: what a mute of it plans for (`mutePlanOf`).
 */
export function removalStepsWrites(
  steps: ForgeRemovalSteps,
): (objectApiName: string, write: ForgeAutomationWrite) => boolean {
  return (objectApiName, write) =>
    REMOVAL_STEPS.some(
      ([step, written]) => written === write && (steps[step] ?? []).includes(objectApiName),
    );
}

/**
 * The custom permissions that keep quiet, for the user who holds them, what a
 * removal that takes a whole run back fires ({@link firedOnRemovalStepsOf}),
 * each once, in name order.
 */
export function removalStepsBypassesOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  steps: ForgeRemovalSteps,
): string[] {
  return bypassesOfWrites(automation, (objectApiName, write) =>
    REMOVAL_STEPS.some(
      ([step, written]) => written === write && (steps[step] ?? []).includes(objectApiName),
    ),
  );
}

/**
 * What it takes to keep quiet the flows a bypass the user the run writes as
 * does not hold excludes: the smallest permission set of the target that
 * includes it, to assign to that user, and the others that do; none when no
 * permission set a user can be assigned holds it, and an admin creates one.
 */
export interface ForgeBypassAssignment {
  /** The custom permission, as `$Permission.<name>` names it. */
  permission: string;
  /** The smallest permission set that includes it; absent when none does. */
  permissionSet?: ForgePermissionSetGrant;
  /** The other permission sets that include it, the smallest first. */
  others: ForgePermissionSetGrant[];
}

/**
 * The assignments of the bypasses among `permissions` whose permission sets
 * the read looked up, in the order given. A bypass it did not look up — the
 * read could not, or the user holds it — has none: nothing is said of it
 * that the read did not find.
 */
export function bypassAssignmentsOf(
  automation: Pick<ForgeTargetAutomation, 'bypassGrants'>,
  permissions: readonly string[],
): ForgeBypassAssignment[] {
  const grants = automation.bypassGrants ?? [];
  return permissions.flatMap((permission) => {
    const grant = grants.find((g) => g.permission.toLowerCase() === permission.toLowerCase());
    if (!grant) return [];
    const [smallest, ...others] = grant.permissionSets;
    return [
      { permission: grant.permission, ...(smallest ? { permissionSet: smallest } : {}), others },
    ];
  });
}

/**
 * A word of a command line as a shell takes it whole: bare when it holds
 * nothing a shell reads, quoted otherwise — an alias may hold a space.
 */
function shellWord(value: string): string {
  return /^[\w.@+:-]+$/.test(value) ? value : `"${value.replace(/["\\$`]/g, '\\$&')}"`;
}

/**
 * The command that assigns a permission set to the user a run writes as,
 * with the Salesforce CLI. SandForge shows it and never runs it: assigning a
 * permission is the org's admin's to decide, and to do.
 *
 * @param permissionSet - The permission set's API name, after its namespace's prefix when it has one.
 * @param targetOrg - The target org, by the alias the Salesforce CLI knows it by.
 * @param username - The user the run writes as.
 */
export function assignPermsetCommand(
  permissionSet: string,
  targetOrg: string,
  username: string,
): string {
  return (
    `sf org assign permset --name ${shellWord(permissionSet)} ` +
    `--target-org ${shellWord(targetOrg)} --on-behalf-of ${shellWord(username)}`
  );
}

/**
 * What may refuse the removal of a run's records, object by object in the
 * order the run writes them, said before the run: the record-triggered flows
 * that run before a record is deleted and the Apex triggers on a delete — a
 * flow or a trigger can refuse it — those a managed package installed apart,
 * as no one in the org can change them, and the objects whose records lock
 * the rows under them past Draft (`LOCKED_PAST_DRAFT`): an activated order's
 * items and actions, an activated contract's item prices. What a bypass the
 * run's user holds keeps quiet is left out: the removal runs as that user.
 *
 * @param leftOut - Objects the run no longer writes since the read.
 */
export function removalRisksOf(
  automation: Pick<ForgeTargetAutomation, 'objects' | 'objectsRead'>,
  leftOut: ReadonlySet<string> = new Set(),
): ForgeRemovalRisk[] {
  const byObject = new Map(automation.objects.map((object) => [object.objectApiName, object]));
  return automation.objectsRead
    .filter((name) => !leftOut.has(name))
    .flatMap((objectApiName): ForgeRemovalRisk[] => {
      const object = byObject.get(objectApiName);
      const onDelete = object
        ? (automationByWrite(object).find((entry) => entry.write === 'delete')?.fired ?? [])
        : [];
      const fired = onDelete
        .filter((entry) => entry.keptQuiet !== true)
        .map((entry): ForgeRemovalRisk => ({
          objectApiName,
          // A trigger a package installed is named after its namespace.
          kind:
            entry.kind !== 'trigger'
              ? 'flow'
              : entry.name.includes('.')
                ? 'packageTrigger'
                : 'trigger',
          name: entry.name,
        }));
      return Object.prototype.hasOwnProperty.call(LOCKED_PAST_DRAFT, objectApiName)
        ? [...fired, { objectApiName, kind: 'lock' }]
        : fired;
    });
}
