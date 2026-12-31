/**
 * The line and the words of `pipeline_plan`, the one tool of the MCP server
 * about pipelines: it plans one, and no tool runs one.
 */

import { commandOf, typedWord } from './invocation.js';

/** A variable of a pipeline, as `--var <name>=<value>` names it: no `=`, not starting with `-`. */
export const PIPELINE_VARIABLE = /^[^=\r\n-][^=\r\n]{0,199}$/;

/** An org of a pipeline file, by its key in the file: neither a space nor `=`, not starting with `-`. */
export const PIPELINE_ORG_KEY = /^[^\s=-][^\s=]{0,199}$/;

/** An Organization Id: `00D`, then 12 letters and digits, or 15. */
export const ORGANIZATION_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** What `pipeline_plan` reads of its arguments, and passes to the plan's line. */
export interface PipelinePlanArgs {
  file: string;
  approve?: string[] | undefined;
  yes?: boolean | undefined;
  vars?: Array<{ name: string; value: string }> | undefined;
  varEnvs?: Array<{ name: string; env: string }> | undefined;
  acceptOrgs?: Array<{ key: string; organizationId: string }> | undefined;
  store?: string | undefined;
}

/**
 * The line of `pipeline_plan`: `pipeline plan --file`, with what the run it
 * plans would be given, and `--json`. Never `run`: no tool runs a pipeline.
 * Exported so it can be tested.
 */
export function pipelinePlanLine(args: PipelinePlanArgs): string[] {
  return [
    'plan',
    '--file',
    args.file,
    ...(args.acceptOrgs ?? []).flatMap((org) => [
      '--accept-org',
      `${org.key}=${org.organizationId}`,
    ]),
    ...(args.vars ?? []).flatMap((each) => ['--var', `${each.name}=${each.value}`]),
    ...(args.varEnvs ?? []).flatMap((each) => ['--var-env', `${each.name}=${each.env}`]),
    ...(args.approve ?? []).flatMap((step) => ['--approve', step]),
    ...(args.yes === true ? ['--yes'] : []),
    ...(args.store !== undefined ? ['--store', args.store] : []),
    '--json',
  ];
}

/**
 * What a plan of a pipeline says after its own lines: that no tool runs it,
 * where it runs, and that the plan had no terminal to ask its Approval steps
 * on, as a person's run on a terminal has.
 */
export function pipelineRunWords(file: string): string {
  return (
    "No tool runs a pipeline: its run is the person's, on a terminal, " +
    `${commandOf('pipeline')} run --file ${typedWord(file)} --dry-run first, then without ` +
    '--dry-run. This plan had no terminal: an Approval step it says has no one to ask ' +
    '(APPROVAL_NO_TERMINAL) is asked there, or answered ahead by approve, and a masking nobody ' +
    'agreed to (RUN_NOT_CONFIRMED) is asked about there, or agreed to by yes.'
  );
}
