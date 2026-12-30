/**
 * What a command says of a run whose target is not the org `--target` names:
 * nothing of the run is there, so nothing is read or deleted.
 *
 * The panel knows an org by the Id it was registered with, and a sandbox
 * refreshed since answers with another. Its runs kept that Id alone before
 * they kept, beside it, the one the org answers with: such a file names the
 * sandbox the run did write to by an Id it no longer has, and the refusal
 * named no way out. The page knows the org, and takes the run back there.
 */

import {
  nodeRunJournal,
  type ForgeRunJournalHead,
} from '../../src/modules/forge/ForgeRunJournal.js';
import { AUTOPILOT_RUN } from '../../src/modules/autopilot/autopilotRuns.js';
import { autopilotRunDropped } from '../../src/modules/autopilot/autopilotRunsDropped.js';
import { droppedCleanupLine } from '../../src/modules/seed/seedRunsDropped.js';
import { ORGANIZATION_ID } from '../../src/modules/sync/replacedOrgs.js';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { commandOf, typedWord } from '../invocation.js';
import { journalDirOf } from '../journalDir.js';
import { OTHER_ORG, type RunRefusal } from '../runRefused.js';

/** What a command was asked of a run. */
type Asked = 'delete' | 'preview' | 'verify';

/** The configuration a seed's file names, whoever ran it. */
const SEED_CONFIGURATION = 'sandforge-seed';

/** What the page does of its run in the command's place. */
const DONE_THERE = {
  delete: 'delete what the run created',
  preview: 'delete what the run created',
  verify: 'verify the run',
  tests: "write the run's tests",
} as const;

const same = (a: string, b: string): boolean => a.slice(0, 15) === b.slice(0, 15);

/** How the note opens: what the file says of who made the run, and of its org. */
const NAMED_BY = {
  /** Only the panel wrote a file that names no other Id. */
  registeredAlone:
    'The panel made this run, and its file names the org by the Id it was registered with',
  /** A pipeline's run names its org twice by one Id, whether the panel or the command line ran it. */
  either: 'If the panel made this run, its file may name the org by the Id it was registered with',
  journal:
    'The panel made this run, and its journal may name the org by the Id it was registered with',
} as const;

/** Of a run the panel made, what is done of it when its org was refreshed since it was registered. */
function panelRunWords(opening: string, target: string, wayOut: string): string {
  return (
    ` ${opening}: if ${target} is that sandbox, refreshed before the run, ${wayOut}. Refreshed ` +
    'after the run, it holds nothing of it.'
  );
}

/** The way out for a run whose page deletes it and does not verify it. */
const deletedOnly = (page: string): string =>
  `its records are there, and can no longer be verified, only deleted ${page}`;

/** What the page that lists a run of the panel does of it, and where. */
function doneOnItsPage(
  { configId }: Pick<SyncRunKept, 'configId'>,
  asked: keyof typeof DONE_THERE,
): string {
  if (configId.startsWith('realtime:')) {
    const page = "under Earlier sessions on the Sync page's Real-Time tab";
    return asked === 'verify' ? deletedOnly(page) : `${DONE_THERE[asked]} ${page}`;
  }
  const page =
    configId === SEED_CONFIGURATION
      ? 'under History on the Seed page'
      : "on the Sync page's History tab";
  return `${DONE_THERE[asked]} ${page}`;
}

/**
 * What a refusal adds for a run whose file names its org by the registry's Id
 * and by no other: nothing for a run of the command line, whose file holds,
 * beside the alias it was given, the Id its org answered with.
 *
 * An Autopilot run is taken back by no page: the records created in the org
 * since the run's day are what is left to delete it by.
 */
export function panelRunNote(
  run: SyncRunKept,
  target: string,
  asked: keyof typeof DONE_THERE,
): string {
  const { targetOrgId, targetOrganizationId } = run;
  if (!ORGANIZATION_ID.test(targetOrgId)) return '';
  if (targetOrganizationId !== undefined && !same(targetOrganizationId, targetOrgId)) return '';
  if (run.configId === AUTOPILOT_RUN) {
    const dropped =
      asked === 'delete' || asked === 'preview' ? autopilotRunDropped(run) : undefined;
    if (dropped === undefined) return '';
    return panelRunWords(
      NAMED_BY.either,
      target,
      'this line lists, deleting nothing, every record you created there since that day, the ' +
        `run's among them: ${droppedCleanupLine(dropped, commandOf('cleanup'), typedWord(target))}`,
    );
  }
  if (run.targetAlias !== undefined) return '';
  return panelRunWords(
    targetOrganizationId === undefined ? NAMED_BY.registeredAlone : NAMED_BY.either,
    target,
    doneOnItsPage(run, asked),
  );
}

/** Why nothing of a run of Sync, Seed or Autopilot is read or deleted in an org it did not write to. */
export function otherOrgRefusal(
  target: string,
  subject: { run: SyncRunKept; targetOrgId?: string },
  asked: Asked,
): RunRefusal {
  const only = {
    delete: ', and what it created is deleted from that org only. Nothing was deleted.',
    preview: ': its records are read in that org only. Nothing of the run was read.',
    verify: ', and what it wrote is verified in that org only. Nothing of the run was read.',
  }[asked];
  return {
    code: OTHER_ORG,
    message:
      `${target} is not the org the run wrote to (${subject.targetOrgId})${only}` +
      panelRunNote(subject.run, target, asked),
  };
}

/**
 * The Organization Id a clone's journal says it wrote to: the one its target
 * answered with, kept beside the name the panel knows the org by, the Id the
 * org was registered with.
 */
export function organizationIdOfJournal(
  head: Pick<ForgeRunJournalHead, 'targetOrgId' | 'resume'>,
): string {
  return head.resume?.targetSalesforceOrgId ?? head.targetOrgId;
}

/**
 * {@link panelRunNote} for a clone, told by its journal's head: the panel sets
 * its run up with the org's Id, the command line with its alias.
 */
export function panelCloneNote(
  head: Pick<ForgeRunJournalHead, 'targetOrgId' | 'resume'> | undefined,
  target: string,
  asked: Asked,
): string {
  const setUpWith = head?.resume?.startedWith?.config.targetOrgId;
  if (head === undefined || setUpWith === undefined || !ORGANIZATION_ID.test(setUpWith)) return '';
  if (!same(organizationIdOfJournal(head), setUpWith)) return '';
  // Its results verify a clone as it ends; the History that keeps it does not.
  const page = 'under History on the Forge page';
  const wayOut = asked === 'verify' ? deletedOnly(page) : `${DONE_THERE[asked]} ${page}`;
  return panelRunWords(NAMED_BY.journal, target, wayOut);
}

/** {@link otherOrgRefusal} for a clone, whose journal says who made it. */
export async function otherOrgCloneRefusal(
  target: string,
  clone: { targetOrgId?: string; journal?: string },
  asked: Asked,
): Promise<RunRefusal> {
  const only = {
    delete: ', and its records are deleted from that org only. Nothing was deleted.',
    preview: ': its records are read in that org only. Nothing of the run was read.',
    verify: ', and its records are verified in that org only. Nothing of the run was read.',
  }[asked];
  // A journal gone, or one that does not read, leaves the refusal as it is.
  const head =
    clone.journal === undefined
      ? undefined
      : await nodeRunJournal(journalDirOf())
          .headAt(clone.journal)
          .catch(() => undefined);
  return {
    code: OTHER_ORG,
    message:
      `${target} is not the org the run wrote to (${clone.targetOrgId})${only}` +
      panelCloneNote(head, target, asked),
  };
}
