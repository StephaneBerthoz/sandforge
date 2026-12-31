/**
 * What `sandforge pipeline run` asks before its first step: the steps that
 * write over records or delete some, and what each will do, once for the run.
 *
 * `sandforge dataops anonymize` asks before it masks, or takes `--yes`; the
 * same masking in a pipeline started with no question, `run` typed on a file
 * nobody had read again. A run that masks now asks at a terminal, takes
 * `--yes`, and is refused before its first step with neither. A Rewind step
 * keeps its own word (`--confirm-rewind`, `pipeline confirm`), and a Sync that
 * deletes in its target asks for none on its own command: the question names
 * them, and they alone do not raise it.
 */

import type { PipelineAct, PipelineSyncDeletes, SandforgePipelineFile } from '@sandforge/shared';
import { filterInWords, pipelineActs, syncActOf } from '@sandforge/shared';
import { RUN_NOT_CONFIRMED } from '../src/modules/automation/runConfirmation.js';

/** The flag that agrees to it on the line, as `sandforge dataops anonymize` takes it. */
export const YES_FLAG = '--yes';

/** A pipeline file, as far as its steps' acts are read from it. */
type FileOfActs = Pick<SandforgePipelineFile, 'pipeline' | 'syncConfigs' | 'maskingTemplates'>;

/** An org of the file and the alias it is reached by here. */
interface AliasedOrg {
  key: string;
  alias: string;
}

/** The steps of the file that write over or delete, each with its org's key in the file. */
export function actsOfFile(file: FileOfActs): PipelineAct[] {
  return pipelineActs(file.pipeline.steps, (configId) => syncActOf(file.syncConfigs[configId]));
}

/** A name kept in the file, else the id it is kept under. */
function nameIn(kept: Record<string, unknown>, id: unknown): string {
  const stored = kept[String(id)] as { name?: unknown } | undefined;
  return typeof stored?.name === 'string' && stored.name !== '' ? stored.name : String(id);
}

/** What a Sync step will do, by either way it deletes in its target, or both. */
function syncLine(run: string, { carried, byId }: PipelineSyncDeletes): string {
  const ofIds = `deletes there the records of ${(byId ?? []).join(', ')} that hold the ids it reads in its source.`;
  if (!carried) return `${run} and ${ofIds}`;
  const alone = `${run} and deletes there what was deleted in its source.`;
  return byId ? `${alone} It also ${ofIds}` : alone;
}

/** What one of those steps will do, in a line that names the step and its org. */
function actLine(file: FileOfActs, act: PipelineAct, orgs: readonly AliasedOrg[]): string {
  const config =
    file.pipeline.steps.find((step) => step.id === act.stepId && step.name === act.step)?.config ??
    {};
  const org = orgs.find((each) => each.key === act.orgId)?.alias ?? act.orgId ?? 'its org';
  if (act.act === 'sync') {
    return syncLine(
      `Sync step "${act.step}" runs "${nameIn(file.syncConfigs, config['configId'])}" into ${org}`,
      act.deletes ?? {},
    );
  }
  if (act.act === 'rewind') {
    return (
      `Rewind step "${act.step}" puts ${org} back to its checkpoint: it writes over what ` +
      'changed since, and deletes what was created since.'
    );
  }
  const object = typeof config['object'] === 'string' ? config['object'] : undefined;
  const where = typeof config['where'] === 'string' ? config['where'].trim() : '';
  return (
    `Anonymize step "${act.step}" masks ${object ?? 'the records'} in ${org} with ` +
    `"${nameIn(file.maskingTemplates, config['templateId'])}"` +
    `${where !== '' ? `, those where ${filterInWords(where)}` : ''}: a snapshot of their values ` +
    'is taken, then they are written over.' +
    (config['purgeHistory'] === true ? ' The field history of what it masks is deleted.' : '')
  );
}

/** What each step that writes over or deletes will do, a line each, in the order they run. */
export function actLines(file: FileOfActs, orgs: readonly AliasedOrg[]): string[] {
  return actsOfFile(file).map((act) => actLine(file, act, orgs));
}

/** Whether a run of the file waits on a word its line can give: it masks. */
export function asksBeforeRun(file: FileOfActs): boolean {
  return actsOfFile(file).some((act) => act.act === 'anonymize');
}

/** The question a run asks at a terminal, before its first step. */
export function runQuestion(file: FileOfActs, orgs: readonly AliasedOrg[]): string {
  return (
    `Before its first step, what "${file.pipeline.name}" writes over or deletes:\n` +
    `${actLines(file, orgs)
      .map((line) => `  ${line}\n`)
      .join('')}Run it?`
  );
}

/**
 * The refusal of a run that masks and that nobody can agree to: no `--yes` on
 * the line, no terminal to ask on. Nothing when there is one or the other, or
 * nothing to ask.
 */
export function notConfirmedRefusal(
  file: FileOfActs,
  orgs: readonly AliasedOrg[],
  answer: { yes: boolean; isTTY: boolean },
): { code: string; message: string; wayOut: string } | undefined {
  if (answer.yes || answer.isTTY || !asksBeforeRun(file)) return undefined;
  return {
    code: RUN_NOT_CONFIRMED,
    message:
      `Nobody agreed to what this run writes over or deletes, and it has no terminal to ask on. ` +
      actLines(file, orgs).join(' '),
    wayOut: `run it in a terminal, or add ${YES_FLAG}.`,
  };
}
