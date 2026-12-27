import { describe, expect, it } from 'vitest';
import { parseArgs } from '../sandforge-env.js';
import { fileAcceptsAutomation } from './acceptAutomationWords.js';

describe('what an agent is told of --accept-automation, which no environment tool takes', () => {
  it.each([
    ['env_plan', 'apply'],
    ['env_apply', 'apply'],
    ['env_destroy', 'destroy'],
  ] as const)(
    '%s: the file for a resource it holds, a line a terminal reads for one that left it',
    (tool, act) => {
      const words = fileAcceptsAutomation(tool);
      expect(words).toContain(`is no parameter of ${tool}`);
      expect(words).toContain('Write accept: { automation: true } on the resource');
      expect(words).toContain('A resource that left the file has no place there to write it');
      const line =
        /env(?:\.ts)? ((?:apply|destroy) --file <file> --org <alias> --accept-automation),/.exec(
          words,
        )?.[1];
      expect(line).toMatch(new RegExp(`^${act} `));
      const typed = line!.replace('<file>', 'sandforge.yaml').replace('<alias>', 'SB').split(' ');
      const read = parseArgs(['node', 'sandforge-env', ...typed]);
      expect(read).toMatchObject({ acceptAutomation: true });
    },
  );
});
