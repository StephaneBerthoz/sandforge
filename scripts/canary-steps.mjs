/**
 * What the canary reads of the output of SandForge's commands, and of the
 * records it compares. Kept apart from `canary.mjs`, which runs as it is
 * loaded, so that each reading can be tested without an org.
 */
import { createHash } from 'node:crypto';

/** A date as a SOQL literal takes it, to the second. */
export const soqlDate = (epoch) => new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The last message of `type` among those a command printed with `--json`:
 * the Frozen and DataOps commands print every message the panel would have
 * received, under `posted`.
 */
export const postedOf = (doc, type) =>
  (doc?.posted ?? []).filter((message) => message?.type === type).at(-1);

/**
 * The first error a command posted, as its type and message: in `--json`
 * mode the Frozen and DataOps commands say why a step failed there, and
 * nothing on their error output.
 */
export function postedError(doc) {
  const error = (doc?.posted ?? []).find((message) =>
    String(message?.type ?? '').endsWith(':error'),
  );
  if (!error) return undefined;
  const code = error.payload?.code ? ` [${error.payload.code}]` : '';
  return `${error.type}: ${error.payload?.message ?? 'no message'}${code}`;
}

/**
 * The records a Frozen load created, per object in the order it wrote them,
 * as target ids: from the mapping the load keeps in the sas. A removal makes
 * the mapping forget what it deleted, so it is read before one, to count
 * afterwards by id what the target still holds.
 */
export function frozenCreated(mapping) {
  const ids = mapping?.mapping ?? {};
  const byObject = new Map();
  for (const { objectApiName, referenceIds } of mapping?.created ?? []) {
    const created = (referenceIds ?? []).map((referenceId) => ids[referenceId]).filter(Boolean);
    if (created.length > 0) {
      byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), ...created]);
    }
  }
  return byObject;
}

/**
 * What the canary's clone answers, by the code its dry run is refused for:
 * the automation that runs on its contacts, which `--accept-automation`
 * accepts, and the emails some of it sends, delivered and past the day's
 * fifteen, which the bypass keeps quiet.
 */
const ANSWERED_BY_THE_CLONE = ['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED', 'EMAILS_EXCEEDED'];

/**
 * What the dry run of the canary's clone found, given neither the bypass it
 * has to name nor `--accept-automation`. It ends 1, and holds when its run
 * would be refused for the automation, and for nothing the clone after it
 * does not answer: the clone would be refused for that too.
 *
 * @param doc - What `sandforge clone --dry-run --json` printed; undefined when it printed none.
 * @param {number | null} status - The code the command exited with.
 * @param bypass - The permission the target's flow tests, and the set that grants it.
 * @returns Whether it holds, its line and its count; no line when it read no clone.
 */
export function cloneDryRunReading(doc, status, { permission, set }) {
  if (!doc?.graph) return { ok: false };
  const nodes = doc.graph.nodes ?? 0;
  const named = (doc.targetAutomation?.bypassGrants ?? []).some(
    (grant) =>
      grant.permission === permission &&
      (grant.permissionSets ?? []).some(({ name }) => name === set),
  );
  const codes = doc.wouldBeRefusedCodes ?? [];
  const others = codes.filter((code) => !ANSWERED_BY_THE_CLONE.includes(code));
  return {
    ok:
      status === 1 &&
      nodes > 0 &&
      named &&
      codes.includes('AUTOMATION_NOT_ACCEPTED') &&
      others.length === 0,
    detail:
      `${nodes} object(s) reached, ${named ? 'names' : 'does NOT name'} the ${set} bypass; ` +
      `as it stands a run would ${codes.length > 0 ? `be refused: ${codes.join(', ')}` : 'NOT be refused'}` +
      (others.length > 0 ? `; the clone would be too: ${others.join(', ')}` : '') +
      (status === 1 ? '' : `; exit ${status}, not 1`),
    counts: { nodes },
  };
}

/** What a Frozen dry run says a load would do: records of the dataset, to insert, to link, not sent. */
export function frozenPreviewCounts(plan) {
  const counts = { fromFiles: 0, toInsert: 0, toLink: 0, notSent: 0 };
  for (const object of plan?.perObject ?? []) {
    counts.fromFiles += object.fromFiles ?? 0;
    counts.toInsert += object.toInsert ?? 0;
    counts.toLink += (object.reusedByKeys ?? 0) + (object.reusedFromCatalog ?? 0);
    counts.notSent += object.notSent ?? 0;
  }
  return counts;
}

/**
 * Whether a record a Frozen load did not write was held back for a parent
 * the target refused rather than refused itself: its one error is the
 * load's own `PARENT_REFUSED`.
 */
const heldBack = (errors) =>
  Array.isArray(errors) && errors.length === 1 && String(errors[0]).startsWith('PARENT_REFUSED:');

/**
 * What a Frozen load did: records inserted, those of them written again
 * without a field the target refused, records linked to one the target held,
 * records refused, and records held back for a parent it refused.
 */
export function frozenLoadCounts(report) {
  const counts = {
    fromFiles: 0,
    inserted: 0,
    withoutFields: 0,
    linked: 0,
    refused: 0,
    heldBack: 0,
  };
  for (const object of report?.perObject ?? []) {
    counts.fromFiles += object.fromFiles ?? 0;
    counts.inserted += object.inserted ?? 0;
    counts.withoutFields += object.writtenWithoutFields?.rows ?? 0;
    counts.linked += object.reused ?? 0;
    for (const failed of object.failed ?? []) {
      if (heldBack(failed.errors)) counts.heldBack++;
      else counts.refused++;
    }
  }
  return counts;
}

/**
 * The records a Seed run planned, per object: for a dry run, what it would
 * write; for a run, what it wrote and what the org refused. Run with the
 * same `--seed`, the two are equal.
 */
export function seedPlanned(result) {
  const planned = {};
  for (const object of result?.objectResults ?? []) {
    planned[object.objectApiName] =
      (planned[object.objectApiName] ?? 0) +
      (object.recordsCreated ?? 0) +
      (object.recordsFailed ?? 0);
  }
  return planned;
}

/**
 * The records a Seed run wrote again without the fields the org refused them
 * on, a validation rule's among them: said in a note under the object
 * (`fieldsLeftOutNote`), apart from its errors since 1.93.0.
 */
export function seedWrittenAgain(result) {
  let rows = 0;
  for (const object of result?.objectResults ?? []) {
    for (const note of object.notes ?? []) {
      const said = /^(\d+) record\(s\) written again without/.exec(String(note));
      if (said) rows += Number(said[1]);
    }
  }
  return rows;
}

/** The records a Seed run created, per object: what its `--remove` takes back. */
export function seedCreated(result) {
  const byObject = new Map();
  for (const { objectApiName, createdIds } of result?.objectResults ?? []) {
    if ((createdIds ?? []).length > 0) {
      byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), ...createdIds]);
    }
  }
  return byObject;
}

/** The records an environment's plan would write, per object, over its resources. */
export function envPlanned(plan) {
  const planned = {};
  for (const action of plan?.actions ?? []) {
    for (const { object, wouldCreate } of action.objects ?? []) {
      planned[object] = (planned[object] ?? 0) + (wouldCreate ?? 0);
    }
  }
  return planned;
}

/**
 * An environment planned, applied and destroyed by one build of SandForge:
 * the plan writes nothing, the apply writes the file's records, and the
 * destroy leaves none, whatever the apply came to. Each step is recorded
 * under its name; a plan that does not hold applies nothing.
 *
 * @param way.names - The names its three steps are recorded under.
 * @param way.records - How many records the file asks for, all of one object.
 * @param way.object - That object.
 * @param way.by - What runs the commands, as the plan's step says it.
 * @param org.env - Runs `env <words>` and answers its exit code, its `--json`
 *   document and its error output.
 * @param org.held - The records of the environment the target holds, or
 *   undefined when the read failed. Asked under a label of the step.
 * @param org.destroy - Deletes records by Id.
 * @param org.record - Records a step: its name, whether it held, what it
 *   counted, in words then in numbers.
 * @param org.why - What a command's error output says of its failure.
 * @returns Whether anything was applied.
 */
export function environmentSteps(
  { names, records, object, by },
  { env, held, destroy, record, why },
) {
  const before = held('before')?.length;
  const planned = env('plan', '--accept-no-state');
  const toWrite = envPlanned(planned.doc)[object] ?? 0;
  const planOk =
    planned.status === 0 &&
    before !== undefined &&
    toWrite === records &&
    held('after-plan')?.length === before;
  record(
    names.plan,
    planOk,
    planned.doc?.actions
      ? `${toWrite} ${object} record(s) to write, planned by ${by}; nothing written`
      : why(planned.stderr),
    planned.doc?.actions ? { toWrite } : undefined,
  );
  if (!planOk) return false;

  try {
    const applied = env('apply', '--accept-no-state', '--yes');
    const now = held('applied')?.length;
    record(
      names.apply,
      applied.status === 0 && applied.doc?.status === 'success' && now === before + records,
      applied.doc?.status
        ? `${applied.doc.status}, ${now ?? 'unknown'} of them in the target, ${before} before it`
        : why(applied.stderr),
      { written: now === undefined ? null : now - before },
    );
  } finally {
    // What was applied goes, whatever the apply came to.
    const destroyed = env('destroy', '--accept-automation', '--yes');
    const strays = held('strays');
    if ((strays?.length ?? 0) > 0) destroy(strays.map((row) => row.Id));
    const left = strays === undefined ? undefined : strays.length - before;
    record(
      names.destroy,
      destroyed.status === 0 && destroyed.doc?.status === 'success' && left === 0,
      destroyed.doc?.status
        ? `${destroyed.doc.status}, ${left ?? 'unknown'} of the environment's record(s) left` +
            ((left ?? 0) > 0 ? ' (deleted after it)' : '')
        : why(destroyed.stderr),
      { left: left ?? null },
    );
  }
  return true;
}

/**
 * The records an Autopilot run created, per object, from the ids its
 * `--json` summary prints: nothing else tells them from the target's own.
 */
export function autopilotCreated(doc) {
  return new Map(
    Object.entries(doc?.created ?? {}).filter(([, ids]) => Array.isArray(ids) && ids.length > 0),
  );
}

/** How many ids a map of object → ids holds. */
export const idCount = (byObject) =>
  [...byObject.values()].reduce((sum, ids) => sum + ids.length, 0);

/**
 * How many of a run's records an org still holds, `count` asking it for two
 * hundred ids of an object at a time. Undefined once a count went unanswered:
 * what is not known to be gone is never said to be.
 */
export function stillHeld(byObject, count) {
  let held = 0;
  for (const [objectApiName, ids] of byObject) {
    for (let i = 0; i < ids.length; i += 200) {
      const found = count(objectApiName, ids.slice(i, i + 200), i);
      if (found === undefined) return undefined;
      held += found;
    }
  }
  return held;
}

/** A value as the checksum reads it: an absent field and an empty one alike. */
const cell = (value) => (value === null || value === undefined ? '' : String(value));

/**
 * A digest of `fields` of `rows`: the same for the same values, whatever
 * order the rows came back in. Taken before a masking and after its restore,
 * the two are equal when every value went back.
 */
export function fieldsChecksum(rows, fields) {
  const lines = [...(rows ?? [])]
    .sort((a, b) => String(a.Id).localeCompare(String(b.Id)))
    .map((row) => JSON.stringify([row.Id, ...fields.map((field) => cell(row[field]))]));
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** How many rows of `after` hold, on `fields`, other values than the row of the same Id in `before`. */
export function changedRows(before, after, fields) {
  const was = new Map((before ?? []).map((row) => [row.Id, row]));
  return (after ?? []).filter((row) => {
    const old = was.get(row.Id);
    return old !== undefined && fields.some((field) => cell(old[field]) !== cell(row[field]));
  }).length;
}

/**
 * How many rows of `before` a restore left with other values on `fields`.
 * Undefined once one of them was not read back, or none was read before: what
 * is not known to be as it was is never said to be.
 */
export function stillMasked(before, after, fields) {
  const back = new Set((after ?? []).map((row) => row.Id));
  if (!before?.length || before.some((row) => !back.has(row.Id))) return undefined;
  return changedRows(before, after, fields);
}

/**
 * A window around dates, as SOQL literals: from `leadMs` before the first,
 * down to its second, to `trailMs` after the last, up to its second.
 * Undefined when no date reads as one.
 */
export function windowAround(dates, leadMs, trailMs) {
  const epochs = (dates ?? []).map((date) => Date.parse(date ?? '')).filter(Number.isFinite);
  if (epochs.length === 0) return undefined;
  return {
    from: soqlDate(Math.floor((Math.min(...epochs) - leadMs) / 1000) * 1000),
    to: soqlDate(Math.ceil((Math.max(...epochs) + trailMs) / 1000) * 1000),
  };
}

/**
 * What the canary compares: the standard and custom objects, whose XML is
 * the longest Compare reads, and each type the trap pair holds a component
 * of its own in. Some three hundred components in both orgs, under the five
 * hundred a comparison reads by content; the layouts alone would pass it.
 */
export const COMPARE_TYPES = [
  'CustomObject',
  'CustomField',
  'RecordType',
  'ValidationRule',
  'WorkflowRule',
  'Flow',
  'ApexClass',
  'ApexTrigger',
  'PermissionSet',
];

/** The line that compares two orgs: it only reads, and keeps its store in `store`. */
export const compareArgs = (source, target, store) => [
  '--source',
  source,
  '--target',
  target,
  ...COMPARE_TYPES.flatMap((type) => ['--type', type]),
  '--store',
  store,
  '--json',
];

/** A component `test/fixtures/trap-org` deploys: named `Trap_`, or held by an object under such a name. */
const ofThePair = ({ fullName }) => /(?:^|\.)Trap_/.test(String(fullName));

/** The least share of the components both orgs hold that a comparison has to read. */
const COMPARED_SHARE = 0.9;

/**
 * What a comparison of the trap pair found, in counts alone: the log is
 * public, and neither a component's name nor the org's own words go in it.
 *
 * It holds when every request was answered and each kind of difference the
 * fixture is built with was found. The counts are the verdicts on the pair's
 * own components: a Salesforce release adds standard ones to one org before
 * the other, which is no defect. Of the rest, nine in ten have to be read:
 * two scratch orgs left 13 of 549 unread on every run, ten standard objects
 * and three standard record types.
 *
 * @param doc - What `sandforge compare --json` printed; undefined when it printed none.
 * @param {number | null} status - The code the command exited with.
 */
export function compareReading(doc, status) {
  const results = doc?.results ?? [];
  const unanswered = results.filter(({ answer }) => answer?.outcome !== 'answered');
  const diff = results.find(({ op }) => op === 'execute' && !unanswered.some((r) => r.op === op));
  const said = unanswered.map(({ op, answer }) => `${op} ${answer?.outcome ?? 'unanswered'}`);
  if (!diff) return { ok: false, detail: said.join(', ') || `exit ${status}, no comparison` };

  const { diffs = [], content = {} } = diff.answer.message?.payload ?? {};
  const { over_budget = 0, unreadable = 0, read_failed = 0 } = content.notCompared ?? {};
  const compared = content.compared ?? 0;
  const inBoth = compared + over_budget + unreadable + read_failed;
  const own = diffs.filter(ofThePair);
  const verdicts = (code) => own.filter((item) => item.status === code).length;
  const counts = {
    answered: results.length - unanswered.length,
    // The command's codes: `removed` is in the source alone, `added` in the target alone.
    onlyInSource: verdicts('removed'),
    onlyInTarget: verdicts('added'),
    modified: verdicts('modified'),
    unchanged: verdicts('unchanged'),
    notCompared: verdicts('not_compared'),
    mostCompared: compared > 0 && compared >= inBoth * COMPARED_SHARE,
  };
  return {
    ok:
      status === 0 &&
      unanswered.length === 0 &&
      counts.onlyInSource > 0 &&
      counts.onlyInTarget > 0 &&
      counts.modified > 0 &&
      counts.notCompared === 0 &&
      counts.mostCompared,
    detail:
      `${compared} of ${inBoth} components both orgs hold compared by content in ` +
      `${Math.round((diff.answer.elapsedMs ?? 0) / 1000)} s (${read_failed} read failed, ` +
      `${over_budget} over the budget, ${unreadable} unreadable); of the pair's own, ` +
      `${counts.onlyInSource} only in the source, ${counts.onlyInTarget} only in the target, ` +
      `${counts.modified} modified, ${counts.unchanged} the same, ${counts.notCompared} not compared` +
      (said.length > 0 ? `; ${said.join(', ')}` : '') +
      (status === 0 ? '' : `; exit ${status}`),
    counts,
  };
}
