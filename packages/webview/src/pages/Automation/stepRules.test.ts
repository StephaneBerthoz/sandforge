import { describe, it, expect } from 'vitest';
import * as shared from '@sandforge/shared';
import * as rules from './stepRules';

describe('stepRules', () => {
  it('holds each rule of pipeline steps as the extension reads it, the shared module’s own and no copy', () => {
    const names = Object.keys(rules).sort();
    expect(names).toEqual([
      'APPROVAL_DEFAULT_TIMEOUT_MINUTES',
      'APPROVAL_MAX_MESSAGE_LENGTH',
      'APPROVAL_MAX_TIMEOUT_MINUTES',
      'CHECKPOINT_STEP_DEFAULT_KEEP_DAYS',
      'CHECKPOINT_STEP_MAX_KEEP_DAYS',
      'approvalDefect',
      'isPipelineStepType',
      'isRetiredPipelineStepType',
      'pipelineCheckpointStepConfigSchema',
      'pipelineRewindStepConfigSchema',
      'rewindGrantDigest',
    ]);
    for (const name of names) {
      expect(rules[name as keyof typeof rules], name).toBe(shared[name as keyof typeof shared]);
    }
  });
});
