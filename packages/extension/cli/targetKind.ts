/**
 * What kind of org a command line writes to, and its refusal of a production
 * one.
 *
 * The clone, the backup, DataOps and Frozen command lines refused a production
 * target; Seed, Sync and Autopilot wrote to whatever org the alias named, and
 * the cleanup deleted there. Sync typed its target and handed the type to its
 * gate, whose command-line policy never read it: a CI alias left pointing at a
 * production org took the run's inserts and updates — and then Sync's own
 * `--remove`, which refuses a production org, could not take them back.
 *
 * The rule is the panel's (`orgTypeOf`, `orgTypeToGuardTier`): a sandbox, a
 * scratch org and a Developer Edition org are development orgs, any other a
 * production org, and so is one that will not say. Production Guard asks
 * before a write there and blocks a delete; a command line has nobody to ask,
 * and answers no to both, as `commandLineGuard` does for the commands that
 * drive a handler. No flag lifts it.
 *
 * How the org is typed lives in the extension (`core/precheck/orgKindLive.ts`),
 * which a checkpoint's guard reads too.
 */

import type { Connection } from 'jsforce';
import { isAuthError } from '../src/core/common/isAuthError.js';
import { isNetworkError } from '../src/core/common/isNetworkError.js';
import {
  orgNotReachedOf,
  refusedOnTheWayOf,
  type RefusedOnTheWay,
} from '../src/core/common/orgNotReached.js';
import { withoutWebPage } from '../src/core/common/webPage.js';
import { noteRefusedSession, refusedSession } from '../src/core/connection/refusedSession.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import {
  isProductionTarget,
  organizationRead,
  organizationRefused,
  OrgUntypedError,
  typeTarget,
  type TypedTarget,
} from '../src/core/precheck/orgKindLive.js';
import { noteRefusal, ORG_UNTYPED, PRODUCTION_TARGET } from './jsonFailure.js';
import type { RunRefusal } from './runRefused.js';
import { saidLine } from './saidLine.js';
import { sessionRenewedWords } from './sfFailure.js';

export { isProductionTarget, OrgUntypedError, typeTarget, type TypedTarget };

/**
 * What `read` answers of the Organization record of the org `alias` names, for
 * a command that types the org without refusing it. A record its user may not
 * read ends the command on the permission that lets it, under `ORG_UNTYPED`
 * with `--json`, whichever way the command prints what it ends on. A session
 * the org refuses here is noted with its alias, for the command to end on it
 * and on what signs in again (`lostSession.ts`): this read is the first of the
 * commands that go through the panel's handlers, over a connection of its own.
 */
export async function readOrgRecord<T>(alias: string, read: () => Promise<T>): Promise<T> {
  try {
    return await organizationRead(alias, read);
  } catch (err: unknown) {
    if (err instanceof OrgUntypedError) noteRefusal(ORG_UNTYPED, err.message);
    // Noted already where the connection heard it, which knows what kind of org it is.
    if (isAuthError(err) && refusedSession()?.org !== alias) {
      noteRefusedSession({ org: alias, alias, renewal: sessionRenewedWords(alias) });
    }
    throw err;
  }
}

/** What a command was about to do to the org: write records, or delete them. */
export type TargetAction = 'write' | 'delete';

/** The command that refuses, and the flag that runs it without writing, which a production org takes. */
export interface RefusingCommand {
  tool: string;
  action: TargetAction;
  /** The flag that only reads: `--dry-run`, Autopilot's included. */
  readOnly: string;
}

/**
 * Why the command will not write to the org, or delete from it: it is a
 * production org. Nothing when it is not.
 */
export function productionTargetRefusal(
  alias: string,
  org: TypedTarget,
  command: RefusingCommand,
): string | undefined {
  if (!isProductionTarget(org)) return undefined;
  const said = org.edition
    ? `IsSandbox false, edition ${org.edition}`
    : 'IsSandbox false, and no edition';
  const what =
    command.action === 'write'
      ? `${command.tool} writes to sandboxes and Developer Edition orgs only. Nothing was written`
      : `${command.tool} deletes from sandboxes and Developer Edition orgs only. Nothing was deleted`;
  return (
    `${alias} is a production org (its Organization record says ${said}): ${what}; ` +
    `${command.readOnly}, which only reads, runs against it.`
  );
}

/**
 * Why the command will not write to an org it could not type, and what lets
 * it. It said "did not say what org it is" whatever the cause, which read as
 * final: a session the org refused is signed in again with `sf`, an org that
 * did not answer is tried again, and an Organization record the user may not
 * read takes View Setup and Configuration. An org that answered and said
 * nothing of itself keeps the first words. Exported so it can be tested.
 */
export function untypedTargetRefusal(
  alias: string,
  err: unknown,
  command: RefusingCommand,
): string {
  const why = withoutWebPage(err instanceof Error ? err.message : String(err));
  const nothing = `Nothing was ${command.action === 'write' ? 'written' : 'deleted'}.`;
  const refuses =
    `${command.tool} ${command.action === 'write' ? 'writes to' : 'deletes from'} no org it ` +
    'cannot tell from a production one';
  const notReached = orgNotReachedOf(err);
  if (notReached !== undefined) {
    return `${alias} was not reached, and ${refuses}. ${notReached.said} ${notReached.fix} ${nothing}`;
  }
  if (isAuthError(err)) {
    return (
      `${alias} refused the session sf gave for it (${why}), and ${refuses}. ` +
      `"sf org display --target-org ${alias}" says what sf holds for it; ` +
      `"${signInLine(alias)}" signs in again, ${SANDBOX_HOST_WORDS} (in a CI job, "sf org login ` +
      `jwt" or "sf org login sfdx-url"); then run the command again. ${nothing}`
    );
  }
  if (isNetworkError(err)) {
    return `${alias} did not answer (${why}), and ${refuses}. Run the command again once it answers. ${nothing}`;
  }
  if (organizationRefused(err)) {
    return (
      `${alias} would not show its Organization record (${why}), and ${refuses}. Reading it ` +
      'takes the View Setup and Configuration permission: give it to the user the alias signs ' +
      `in as, or name an alias of a user who has it. ${nothing}`
    );
  }
  return `${alias} did not say what org it is (${why}), and ${refuses}. ${nothing}`;
}

/** The code of {@link untypedTargetRefusal}: the one of what refused the call on the way, where no org answered. */
export function untypedTargetCode(err: unknown): typeof ORG_UNTYPED | RefusedOnTheWay {
  return refusedOnTheWayOf(err) ?? ORG_UNTYPED;
}

/**
 * What a real run of `command` would be refused for by the org a dry run
 * reads, with its code, or undefined when it would write there: for a dry run
 * that reads any org, one it cannot type included.
 */
export async function targetRefusal(
  conn: Pick<Connection, 'query'>,
  alias: string,
  command: RefusingCommand,
): Promise<RunRefusal | undefined> {
  let org: TypedTarget;
  try {
    org = await typeTarget(conn);
  } catch (err: unknown) {
    return { code: untypedTargetCode(err), message: untypedTargetRefusal(alias, err, command) };
  }
  const refusal = productionTargetRefusal(alias, org, command);
  return refusal === undefined ? undefined : { code: PRODUCTION_TARGET, message: refusal };
}

/** The exit code of a run refused before it wrote or deleted anything. */
export const REFUSED_EXIT = 1;

/**
 * Type the org a command is about to write to, or delete from, and stop the
 * command when it is a production org, or when it cannot be told from one:
 * said on stderr, exit {@link REFUSED_EXIT}, before anything is sent; with
 * `--json`, on stdout too, under `PRODUCTION_TARGET` or `ORG_UNTYPED` as the
 * panel's guards code them (`jsonFailure.ts`), or the code of what refused the
 * call that asks it on the way, a proxy or a certificate.
 *
 * @returns The org as typed, for the caller to name the run by its id.
 */
export async function refuseProductionTarget(
  conn: Pick<Connection, 'query'>,
  alias: string,
  command: RefusingCommand,
): Promise<TypedTarget> {
  let org: TypedTarget;
  try {
    org = await typeTarget(conn);
  } catch (err: unknown) {
    const untyped = untypedTargetRefusal(alias, err, command);
    noteRefusal(untypedTargetCode(err), untyped);
    process.stderr.write(`${saidLine(untyped)}\n`);
    process.exit(REFUSED_EXIT);
  }
  const refusal = productionTargetRefusal(alias, org, command);
  if (refusal !== undefined) {
    noteRefusal(PRODUCTION_TARGET, refusal);
    process.stderr.write(`${saidLine(refusal)}\n`);
    process.exit(REFUSED_EXIT);
  }
  return org;
}
