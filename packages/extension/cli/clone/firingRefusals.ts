/**
 * What a clone is refused for without `--accept-automation` and without
 * `--accept-emails`, and when: before it reads a row for what is sure to run,
 * at its write gate for the rest, nothing written either way.
 *
 * Refused before its first row for the whole graph, a clone of one lead
 * without a contact was told of the flows of the contacts it wrote none of,
 * and only an option that accepts them all let it through
 * (`firingAtTheRows.ts`).
 *
 * In a module of its own so that the clone only calls it.
 */
import type { ForgeTargetAutomation, MutePlan } from '@sandforge/shared';
import type { RunRefusal } from '../runRefused.js';
import {
  automationRefusal,
  bypassesToAssign,
  EMAILS_NOT_ACCEPTED,
  type ForgeRunGateErrorCode,
  type UpdatedAfterInsert,
} from '../../src/modules/forge/ForgeRunGate.js';
import {
  askedOfTheRows,
  automationAskedWhen,
  emailsAskedWhen,
  firingObjectsOf,
  type SurelyWritten,
} from '../../src/modules/forge/firingAtTheRows.js';
import type { ForgeRunAudit } from '../../src/modules/forge/forgeRunAudit.js';
import type { RunEmails } from '../../src/modules/forge/targetDeliverability.js';
import type { RunWrites } from '../../src/modules/forge/writesOfTheRows.js';

/** The code a clone is refused under for what the target runs as it writes. */
export const AUTOMATION_NOT_ACCEPTED = 'AUTOMATION_NOT_ACCEPTED';

/** A refusal of the clone's gate, under one of its codes. */
export type FiringRefusal = RunRefusal & { code: ForgeRunGateErrorCode };

/** The objects a line names before it counts the others. */
const OBJECTS_NAMED = 5;

/** What the clone knows of what runs in the target before it reads a row. */
export interface FiringOfTheClone {
  target: string;
  /** What the target runs, what a mute keeps quiet held quiet. */
  automation: ForgeTargetAutomation;
  /** The objects whose records the clone updates after inserting them, by its graph. */
  updated: readonly UpdatedAfterInsert[];
  /** The writes the graph says the clone makes. */
  writes: RunWrites;
  /** The objects it is sure to write a record of (`surelyWrittenOf`). */
  surely: SurelyWritten;
  /** Whether it copies the missing parents of its rows (`--expand-orphans`), past its gate. */
  copiesParents?: boolean;
  /** Its emails as judged on the graph; absent for a rehearsal. */
  emails?: RunEmails;
  /** Whether `--accept-automation` was given; `--accept-emails` is in `emails`. */
  acceptAutomation: boolean;
  /** Whether its refusal may offer `--mute-automation`. */
  mayMute: boolean;
  /** The clone's entry in the audit trail: told what runs, what was accepted, and what runs as the rows go in. */
  audit: Pick<ForgeRunAudit, 'automationRead' | 'confirm'>;
}

/** What the clone knows of the same once its gate has the rows. */
export interface FiringAtTheRows {
  /** The writes the rows make (`writesOfTheRows`). */
  writes: RunWrites;
  /** What the target runs, the mute made again for those writes held quiet. */
  automation: ForgeTargetAutomation;
  /** That mute's plan; absent without one. */
  plan?: Pick<MutePlan, 'assign'>;
  /**
   * Set when the rows write objects past the graph (`firingPastTheGraph.ts`),
   * of which nothing was known before: the emails as judged again with them.
   */
  past?: { emails?: RunEmails };
}

/** What a clone is refused for of what the target runs, and when. */
export interface FiringRefusals {
  /** What it is refused for before it reads a row, the automation first; both at once when both are known. */
  before: FiringRefusal[];
  /** Whether the emails are among them: a dry run then says which senders write nothing. */
  emailsBefore: boolean;
  /** What waits for the rows, in a line; absent when nothing does. */
  waits?: string;
  /** What it is refused for once its gate has the rows, of what waited for them. */
  atTheRows(rows: FiringAtTheRows): FiringRefusal[];
}

/** The objects something that waits runs on, each once, the first few named. */
function objectsNamed(names: readonly string[]): string {
  const each = [...new Set(names)];
  const rest = each.length - OBJECTS_NAMED;
  return each.slice(0, OBJECTS_NAMED).join(', ') + (rest > 0 ? ` and ${rest} more` : '');
}

/**
 * What a clone is refused for of what the target runs as it writes, and of
 * the emails that sends: decided before a row is read for what runs on an
 * object it is sure to write and for what could not be read, at its gate on
 * the objects its rows are of for the rest.
 */
export function firingRefusalsOf(run: FiringOfTheClone): FiringRefusals {
  const { target, emails, mayMute } = run;
  /**
   * The refusal for what runs as the clone makes `writes`, as `--accept-automation`
   * lifts it, with the objects more runs on if its rows hold a record of them (`maybe`).
   */
  const automationOf = (
    automation: ForgeTargetAutomation,
    writes: RunWrites,
    maybe: readonly string[] = [],
  ): FiringRefusal | undefined => {
    const asked = askedOfTheRows(automation, run.updated, writes);
    const message = automationRefusal(automation, target, {
      inserted: asked.inserted,
      updated: asked.updated,
      // The sets that keep it quiet, which --mute-automation assigns under a
      // lease: never a command assigning them by hand, with the user's name.
      assign: bypassesToAssign(automation, asked.bypasses),
      mayMute,
      ...(maybe.length > 0 ? { maybe: objectsNamed(maybe) } : {}),
    });
    return message === undefined ? undefined : { code: AUTOMATION_NOT_ACCEPTED, message };
  };
  const automationAsked = automationAskedWhen(run.automation, run.writes, run.surely);
  const automationWhen = run.acceptAutomation ? 'none' : automationAsked;
  run.audit.automationRead({ automation: run.automation }, run.updated);
  if (run.acceptAutomation && automationAsked !== 'none') run.audit.confirm('automation');
  // Without the option, a question of the emails is a refusal (`gate.stop`).
  if (emails?.gate.verdict === 'asks' && emails.gate.stop === undefined) {
    run.audit.confirm('emails');
  }
  // Of the objects it is sure to write: one it may hold no record of is said
  // apart, as nothing may run there.
  const refusedNow =
    automationWhen === 'now'
      ? automationOf(
          run.automation,
          (name, write) => run.surely(name) && run.writes(name, write),
          firingObjectsOf(run.automation, run.writes).filter((name) => !run.surely(name)),
        )
      : undefined;
  // Refused for one, the clone says the other with it, wherever its senders
  // are: a CI job told of one, then of the other, runs twice.
  const emailsWhen = emailsAskedWhen(emails, run.surely);
  const emailsNow =
    emailsWhen !== 'none' && (emailsWhen === 'now' || refusedNow !== undefined)
      ? emails?.gate.stop
      : undefined;
  const automationWaits = automationWhen === 'atTheRows';
  const emailsWait = emailsWhen === 'atTheRows' && emailsNow === undefined;
  const waits = waitsLine(run, automationWaits, emailsWait);
  return {
    before: [
      ...(refusedNow ? [refusedNow] : []),
      ...(emailsNow ? [{ code: EMAILS_NOT_ACCEPTED, message: emailsNow.message } as const] : []),
    ],
    emailsBefore: emailsNow !== undefined,
    ...(waits !== undefined ? { waits } : {}),
    atTheRows: ({ writes, automation, plan, past }) => {
      // What was refused before the rows is not refused twice.
      const judges = automationWaits || (past !== undefined && automationWhen === 'none');
      // The audit entry keeps what runs on the rows, whatever was accepted of the graph's.
      const asked = askedOfTheRows(automation, run.updated, writes);
      run.audit.automationRead({ automation }, asked.updated, asked.inserted);
      const fires = judges ? automationOf(automation, writes) : undefined;
      const refused = run.acceptAutomation ? undefined : fires;
      if (fires && !refused) run.audit.confirm('automation');
      const gate =
        emailsWait || (past !== undefined && emailsNow === undefined)
          ? (past?.emails ?? emails)?.atTheRows({ writes, ...(plan ? { plan } : {}) })
          : undefined;
      const stop = gate?.stop;
      if (past && gate?.verdict === 'asks' && !stop) run.audit.confirm('emails');
      return [...(refused ? [refused] : []), ...(stop ? [stop] : [])];
    },
  };
}

/** The line that says what of the target waits for the rows, before they are read. */
function waitsLine(
  run: FiringOfTheClone,
  automation: boolean,
  emails: boolean,
): string | undefined {
  const flags = [
    ...(automation ? ['--accept-automation'] : []),
    ...(emails ? ['--accept-emails'] : []),
  ];
  if (flags.length === 0) return undefined;
  const on = automation
    ? firingObjectsOf(run.automation, run.writes)
    : (run.emails?.ofRun.senders ?? []).map((sender) => sender.objectApiName);
  return (
    `what runs above is on objects this clone may write no record of (${objectsNamed(on)}): ` +
    `it reads its rows first, and is refused without ${flags.join(' and ')}, nothing written, ` +
    `only when it holds a record of one${run.copiesParents ? ', or may copy one as a missing parent' : ''}`
  );
}
