import { describe, it, expect, expectTypeOf } from 'vitest';
import type * as z from 'zod';

import type {
  EnvAction,
  EnvActionKind,
  EnvAuditResult,
  EnvCheckpointStep,
  EnvCheckpointStepResult,
  EnvFile,
  EnvForgeResource,
  EnvFrozenResource,
  EnvInitResult,
  EnvMaskResource,
  EnvOutput,
  EnvPlan,
  EnvRecoverResult,
  EnvResource,
  EnvResourceKind,
  EnvResourceState,
  EnvResourceStatus,
  EnvRefusalAnswer,
  EnvReplayResource,
  EnvRewindResult,
  EnvRun,
  EnvRunResult,
  EnvSavedPlan,
  EnvScript,
  EnvSeedResource,
  EnvState,
  EnvStateList,
  EnvStateListEntry,
  EnvStepPhase,
  EnvStepResult,
  EnvTargetKind,
  EnvUsersResource,
  EnvValidation,
} from './env.types.js';
import {
  envActionKindSchema,
  envActionSchema,
  envAuditResultSchema,
  envCheckpointStepResultSchema,
  envCheckpointStepSchema,
  envFileSchema,
  envForgeResourceSchema,
  envFrozenResourceSchema,
  envInitResultSchema,
  envMaskResourceSchema,
  envOutputSchema,
  envPlanSchema,
  envRecoverResultSchema,
  envRefusalAnswerSchema,
  envReplayResourceSchema,
  envRewindResultSchema,
  envResourceKindSchema,
  envResourceSchema,
  envResourceStateSchema,
  envResourceStatusSchema,
  envRunResultSchema,
  envRunSchema,
  envSavedPlanSchema,
  envScriptSchema,
  envSeedResourceSchema,
  envStateListEntrySchema,
  envStateListSchema,
  envStateSchema,
  envStepPhaseSchema,
  envStepResultSchema,
  envTargetKindSchema,
  envUsersResourceSchema,
  envValidationSchema,
} from '../schemas/env.schema.js';

/*
 * These assertions are read by the type checker (`tsc -p tsconfig.test.json`),
 * which fails on the first one that no longer holds: a field the interface
 * declares and the schema does not read would be written to a state that its
 * own writer then refuses as damaged.
 */

describe('the file and its schema', () => {
  it('reads exactly the shape EnvFile declares, defaults in place', () => {
    expectTypeOf<z.infer<typeof envFileSchema>>().toEqualTypeOf<EnvFile>();
    expectTypeOf<z.infer<typeof envResourceSchema>>().toEqualTypeOf<EnvResource>();
    expectTypeOf<z.infer<typeof envSeedResourceSchema>>().toEqualTypeOf<EnvSeedResource>();
    expectTypeOf<z.infer<typeof envForgeResourceSchema>>().toEqualTypeOf<EnvForgeResource>();
    expectTypeOf<z.infer<typeof envFrozenResourceSchema>>().toEqualTypeOf<EnvFrozenResource>();
    expectTypeOf<z.infer<typeof envMaskResourceSchema>>().toEqualTypeOf<EnvMaskResource>();
    expectTypeOf<z.infer<typeof envUsersResourceSchema>>().toEqualTypeOf<EnvUsersResource>();
    expectTypeOf<z.infer<typeof envReplayResourceSchema>>().toEqualTypeOf<EnvReplayResource>();
    expectTypeOf<EnvFile['version']>().toEqualTypeOf<1>();
    expectTypeOf<EnvFile['targets']['kinds']>().toEqualTypeOf<EnvTargetKind[]>();
  });

  it('reads the closed lists the types declare, value for value', () => {
    expectTypeOf<z.infer<typeof envTargetKindSchema>>().toEqualTypeOf<EnvTargetKind>();
    expect(envTargetKindSchema.options).toEqual(['scratch', 'developer', 'sandbox']);
  });
});

describe('the state and its schema', () => {
  it('reads exactly the shape EnvState declares', () => {
    expectTypeOf<z.infer<typeof envStateSchema>>().toEqualTypeOf<EnvState>();
    expectTypeOf<z.infer<typeof envResourceStateSchema>>().toEqualTypeOf<EnvResourceState>();
    expectTypeOf<z.infer<typeof envRunSchema>>().toEqualTypeOf<EnvRun>();
    expectTypeOf<EnvState['version']>().toEqualTypeOf<1>();
  });

  it('reads the closed lists the types declare, value for value', () => {
    expectTypeOf<z.infer<typeof envResourceKindSchema>>().toEqualTypeOf<EnvResourceKind>();
    expectTypeOf<z.infer<typeof envScriptSchema>>().toEqualTypeOf<EnvScript>();
    expect(envResourceKindSchema.options).toEqual([
      'seed',
      'forge',
      'frozen',
      'mask',
      'users',
      'replay',
    ]);
    expectTypeOf<z.infer<typeof envResourceStatusSchema>>().toEqualTypeOf<EnvResourceStatus>();
    expect(envResourceStatusSchema.options).toEqual([
      'applying',
      'applied',
      'partial',
      'failed',
      'destroying',
      'destroyed',
    ]);
  });
});

describe('the plan and the steps, and their schemas', () => {
  it('reads exactly the shapes EnvPlan, EnvAction, EnvStepResult and EnvRunResult declare', () => {
    expectTypeOf<z.infer<typeof envPlanSchema>>().toEqualTypeOf<EnvPlan>();
    expectTypeOf<z.infer<typeof envActionSchema>>().toEqualTypeOf<EnvAction>();
    expectTypeOf<z.infer<typeof envStepResultSchema>>().toEqualTypeOf<EnvStepResult>();
    expectTypeOf<z.infer<typeof envRunResultSchema>>().toEqualTypeOf<EnvRunResult>();
    expectTypeOf<
      z.infer<typeof envCheckpointStepResultSchema>
    >().toEqualTypeOf<EnvCheckpointStepResult>();
  });

  it('reads exactly the shape reset and destroy --rewind answer, and the checkpoint steps', () => {
    expectTypeOf<z.infer<typeof envRewindResultSchema>>().toEqualTypeOf<EnvRewindResult>();
    expectTypeOf<z.infer<typeof envCheckpointStepSchema>>().toEqualTypeOf<EnvCheckpointStep>();
    expect(envCheckpointStepSchema.options).toEqual(['before', 'after']);
  });

  it('reads the closed lists the types declare, value for value', () => {
    expectTypeOf<z.infer<typeof envActionKindSchema>>().toEqualTypeOf<EnvActionKind>();
    expectTypeOf<z.infer<typeof envStepPhaseSchema>>().toEqualTypeOf<EnvStepPhase>();
    expect(envActionKindSchema.options).toEqual([
      'create',
      'keep',
      'replace',
      'delete',
      'drifted',
      'blocked',
    ]);
  });
});

describe('what the other verbs answer, and their schemas', () => {
  it('reads exactly the shapes the refusal, validate and state answers declare', () => {
    expectTypeOf<z.infer<typeof envRefusalAnswerSchema>>().toEqualTypeOf<EnvRefusalAnswer>();
    expectTypeOf<z.infer<typeof envValidationSchema>>().toEqualTypeOf<EnvValidation>();
    expectTypeOf<z.infer<typeof envInitResultSchema>>().toEqualTypeOf<EnvInitResult>();
    expectTypeOf<z.infer<typeof envStateListEntrySchema>>().toEqualTypeOf<EnvStateListEntry>();
    expectTypeOf<z.infer<typeof envStateListSchema>>().toEqualTypeOf<EnvStateList>();
  });

  it('reads exactly the shapes a saved plan and output declare', () => {
    expectTypeOf<z.infer<typeof envSavedPlanSchema>>().toEqualTypeOf<EnvSavedPlan>();
    expectTypeOf<z.infer<typeof envOutputSchema>>().toEqualTypeOf<EnvOutput>();
    expectTypeOf<EnvSavedPlan['savedPlan']>().toEqualTypeOf<1>();
  });

  it('reads exactly the shape env audit answers', () => {
    expectTypeOf<z.infer<typeof envAuditResultSchema>>().toEqualTypeOf<EnvAuditResult>();
  });

  it('reads exactly the shape state recover answers, and the mark it leaves on a resource', () => {
    expectTypeOf<z.infer<typeof envRecoverResultSchema>>().toEqualTypeOf<EnvRecoverResult>();
    expectTypeOf<EnvResourceState['recovered']>().toEqualTypeOf<true | undefined>();
  });
});
