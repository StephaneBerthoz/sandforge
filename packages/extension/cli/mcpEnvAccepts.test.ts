import { describe, expect, it } from 'vitest';
import { ENV_ACCEPTS, envAcceptLine } from './mcpEnvAccepts.js';
import { parseArgs } from './sandforge-env.js';

describe('what env_plan and env_apply accept', () => {
  it('goes to the line as the flag each parameter stands for, only once it is true', () => {
    expect(envAcceptLine({})).toEqual([]);
    expect(envAcceptLine({ acceptStaging: false, acceptEmails: true })).toEqual([
      '--accept-emails',
    ]);
    expect(
      envAcceptLine({
        acceptStaging: true,
        acceptNoState: true,
        acceptEmails: true,
        acceptUserEmails: true,
        acceptOtherMasking: true,
      }),
    ).toEqual(Object.keys(ENV_ACCEPTS));
  });

  it.each(['plan', 'apply'])('is a flag sandforge env %s reads, under the same name', (verb) => {
    const args = parseArgs(['node', 'x', verb, '--org', 'SB', ...Object.keys(ENV_ACCEPTS)]);

    for (const param of Object.values(ENV_ACCEPTS)) expect(args[param], param).toBe(true);
  });
});
