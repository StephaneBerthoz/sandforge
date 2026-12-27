/**
 * What stands for `--accept-automation` where an agent runs an environment.
 *
 * The acceptance is the file's, per resource, where the repository's reviewers
 * read it, and no parameter of an environment tool. A resource that left the
 * file has no place there to write it: what an earlier apply created for it is
 * taken back by the next apply or by a destroy, and the advice to accept it in
 * the file could not be followed. The flag of the line is what accepts it
 * then, and a person gives it, in a terminal.
 */

import { commandOf } from '../invocation.js';

/** The environment tools whose lines name the flag, and the command a person runs in their place. */
const RUN_IN_ITS_PLACE = {
  env_plan: 'apply',
  env_apply: 'apply',
  env_destroy: 'destroy',
} as const;

/** What the server adds after "--accept-automation, named above," in an answer of `tool`. */
export function fileAcceptsAutomation(tool: keyof typeof RUN_IN_ITS_PLACE): string {
  return (
    `is no parameter of ${tool}: an environment's acceptance of automation is its file's. ` +
    'Write accept: { automation: true } on the resource whose run it names, in the file, once ' +
    `the person using you has accepted what fires, then call ${tool} again. A resource that ` +
    'left the file has no place there to write it: for its run, the person runs, in a terminal, ' +
    `${commandOf('env')} ${RUN_IN_ITS_PLACE[tool]} --file <file> --org <alias> ` +
    '--accept-automation, with the file and the org of this call.'
  );
}
