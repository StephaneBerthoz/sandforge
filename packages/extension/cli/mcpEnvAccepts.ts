/**
 * What `env_plan` and `env_apply` of the MCP server accept of an environment:
 * each flag of `sandforge env` a refusal names, and the parameter of the two
 * tools it stands for, so that a plan is made with what its apply will be
 * given, and neither takes one the other does not.
 */

/** The flags, in the order the line gives them, and the parameter each stands for. */
export const ENV_ACCEPTS = {
  '--accept-no-state': 'acceptNoState',
  '--accept-emails': 'acceptEmails',
  '--accept-user-emails': 'acceptUserEmails',
  '--accept-other-masking': 'acceptOtherMasking',
  '--accept-staging': 'acceptStaging',
} as const;

/** What a call gives of them: only `true` accepts. */
export type EnvAccepts = Readonly<
  Partial<Record<(typeof ENV_ACCEPTS)[keyof typeof ENV_ACCEPTS], boolean>>
>;

/** The flags of a call's line, those its caller accepted alone. */
export function envAcceptLine(args: EnvAccepts): string[] {
  return Object.entries(ENV_ACCEPTS).flatMap(([flag, param]) =>
    args[param] === true ? [flag] : [],
  );
}
