import { describe, expect, it } from 'vitest';
import { pipelinePlanLine, pipelineRunWords } from './mcpPipelinePlan.js';

describe('the plan of a pipeline an agent asks for', () => {
  it('hands --yes to the plan only when the person agreed to the masking, and never runs', () => {
    expect(pipelinePlanLine({ file: 'n.json' })).toEqual(['plan', '--file', 'n.json', '--json']);
    expect(pipelinePlanLine({ file: 'n.json', yes: false })).not.toContain('--yes');
    expect(pipelinePlanLine({ file: 'n.json', approve: ['Go?'], yes: true })).toEqual([
      'plan',
      '--file',
      'n.json',
      '--approve',
      'Go?',
      '--yes',
      '--json',
    ]);
  });

  it('says who agrees to a masking the plan refuses for want of an answer', () => {
    expect(pipelineRunWords('n.json')).toContain(
      'a masking nobody agreed to (RUN_NOT_CONFIRMED) is asked about there, or agreed to by yes.',
    );
  });
});
