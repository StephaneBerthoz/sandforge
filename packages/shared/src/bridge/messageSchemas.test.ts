import { describe, it, expect } from 'vitest';
import {
  BridgeMessageSchema,
  EnvelopedMessageSchema,
  OrgMessageSchema,
  SeedMessageSchema,
  SyncMessageSchema,
  MonitorMessageSchema,
  CompareMessageSchema,
  DataOpsMessageSchema,
  AutomationMessageSchema,
  ExecutionMessageSchema,
  AIMessageSchema,
  SettingsMessageSchema,
  RealtimeMessageSchema,
  SmartActionMessageSchema,
  FrozenMessageSchema,
  CheckpointMessageSchema,
  RecoveryMessageSchema,
} from './messageSchemas.js';
import { PROTOCOL_VERSION } from './protocolVersion.js';

function baseFields(type: string) {
  return {
    id: 'msg-1',
    type,
    timestamp: Date.now(),
  };
}

describe('Domain schemas — valid / invalid samples', () => {
  it('OrgMessageSchema accepts org:list and rejects unknown type', () => {
    expect(OrgMessageSchema.safeParse(baseFields('org:list')).success).toBe(true);
    expect(OrgMessageSchema.safeParse(baseFields('org:unknown')).success).toBe(false);
    // Missing required base field `id`
    expect(OrgMessageSchema.safeParse({ type: 'org:list', timestamp: 1 }).success).toBe(false);
  });

  it('SeedMessageSchema accepts seed:execute and rejects bogus type', () => {
    const valid = {
      ...baseFields('seed:execute'),
      payload: { templateId: 't1', orgId: 'o1', dryRun: false },
    };
    expect(SeedMessageSchema.safeParse(valid).success).toBe(true);
    expect(SeedMessageSchema.safeParse(baseFields('seed:bogus')).success).toBe(false);
  });

  it('SyncMessageSchema accepts sync:execute and rejects bad timestamp', () => {
    expect(SyncMessageSchema.safeParse(baseFields('sync:execute')).success).toBe(true);
    expect(
      SyncMessageSchema.safeParse({ id: 'x', type: 'sync:execute', timestamp: Infinity }).success,
    ).toBe(false);
  });

  it('MonitorMessageSchema accepts monitor:refresh and rejects wrong type', () => {
    expect(MonitorMessageSchema.safeParse(baseFields('monitor:refresh')).success).toBe(true);
    expect(MonitorMessageSchema.safeParse(baseFields('ai:chat')).success).toBe(false);
  });

  it('CompareMessageSchema accepts compare:execute and rejects empty id', () => {
    expect(CompareMessageSchema.safeParse(baseFields('compare:execute')).success).toBe(true);
    expect(
      CompareMessageSchema.safeParse({ id: '', type: 'compare:execute', timestamp: 1 }).success,
    ).toBe(false);
  });

  it('DataOpsMessageSchema accepts backup:execute and rejects unknown type', () => {
    expect(DataOpsMessageSchema.safeParse(baseFields('backup:execute')).success).toBe(true);
    expect(DataOpsMessageSchema.safeParse(baseFields('dataops:unknown')).success).toBe(false);
  });

  it('AutomationMessageSchema accepts pipeline:execute and forge:execute; rejects unknown', () => {
    expect(AutomationMessageSchema.safeParse(baseFields('pipeline:execute')).success).toBe(true);
    expect(AutomationMessageSchema.safeParse(baseFields('forge:execute')).success).toBe(true);
    expect(AutomationMessageSchema.safeParse(baseFields('pipeline:bogus')).success).toBe(false);
  });

  it('ExecutionMessageSchema accepts execution:retry-status and operation:started', () => {
    expect(ExecutionMessageSchema.safeParse(baseFields('execution:retry-status')).success).toBe(
      true,
    );
    expect(ExecutionMessageSchema.safeParse(baseFields('operation:started')).success).toBe(true);
    expect(ExecutionMessageSchema.safeParse(baseFields('execution:bogus')).success).toBe(false);
  });

  it('ExecutionMessageSchema rejects execution:progress, retired with its never-started emitter', () => {
    expect(ExecutionMessageSchema.safeParse(baseFields('execution:progress')).success).toBe(false);
  });

  // No page sent them: Live Ops and the Seed page stop a run on execution:abort,
  // and nothing pauses a run, so nothing resumes one.
  it.each(['operation:cancel', 'operation:pause', 'operation:resume'])(
    'refuses the retired run control channel %s',
    (type) => {
      expect(ExecutionMessageSchema.safeParse(baseFields(type)).success).toBe(false);
      expect(BridgeMessageSchema.safeParse(baseFields(type)).success).toBe(false);
    },
  );

  it('AIMessageSchema accepts ai:chat and rejects missing type', () => {
    expect(AIMessageSchema.safeParse(baseFields('ai:chat')).success).toBe(true);
    expect(AIMessageSchema.safeParse({ id: 'x', timestamp: 1 }).success).toBe(false);
  });

  it('SettingsMessageSchema accepts settings:get and bridge:error', () => {
    expect(SettingsMessageSchema.safeParse(baseFields('settings:get')).success).toBe(true);
    expect(SettingsMessageSchema.safeParse(baseFields('bridge:error')).success).toBe(true);
    expect(SettingsMessageSchema.safeParse(baseFields('settings:bogus')).success).toBe(false);
  });

  it('RealtimeMessageSchema accepts realtime:start and rejects bogus type', () => {
    expect(RealtimeMessageSchema.safeParse(baseFields('realtime:start')).success).toBe(true);
    expect(RealtimeMessageSchema.safeParse(baseFields('realtime:bogus')).success).toBe(false);
  });

  it('SmartActionMessageSchema accepts smart-action:analyze and rejects unknown', () => {
    expect(SmartActionMessageSchema.safeParse(baseFields('smart-action:analyze')).success).toBe(
      true,
    );
    expect(SmartActionMessageSchema.safeParse(baseFields('smart-action:bogus')).success).toBe(
      false,
    );
  });

  it('FrozenMessageSchema accepts frozen:extract and frozen:status; rejects unknown', () => {
    expect(FrozenMessageSchema.safeParse(baseFields('frozen:extract')).success).toBe(true);
    expect(FrozenMessageSchema.safeParse(baseFields('frozen:status')).success).toBe(true);
    expect(FrozenMessageSchema.safeParse(baseFields('frozen:bogus')).success).toBe(false);
  });

  it('CheckpointMessageSchema accepts checkpoint:take and checkpoint:error; rejects unknown', () => {
    expect(CheckpointMessageSchema.safeParse(baseFields('checkpoint:take')).success).toBe(true);
    expect(CheckpointMessageSchema.safeParse(baseFields('checkpoint:error')).success).toBe(true);
    expect(CheckpointMessageSchema.safeParse(baseFields('checkpoint:bogus')).success).toBe(false);
    expect(CheckpointMessageSchema.safeParse(baseFields('frozen:status')).success).toBe(false);
  });

  it('RecoveryMessageSchema accepts the page’s requests, its progress and its error; rejects unknown', () => {
    for (const type of ['recovery:status', 'recovery:users:apply', 'recovery:users:progress']) {
      expect(RecoveryMessageSchema.safeParse(baseFields(type)).success).toBe(true);
    }
    expect(RecoveryMessageSchema.safeParse(baseFields('recovery:error')).success).toBe(true);
    expect(RecoveryMessageSchema.safeParse(baseFields('recovery:bogus')).success).toBe(false);
    expect(RecoveryMessageSchema.safeParse(baseFields('checkpoint:take')).success).toBe(false);
  });
});

describe('BridgeMessageSchema — full union', () => {
  it('accepts messages from any domain', () => {
    const samples = [
      baseFields('org:list'),
      baseFields('seed:execute'),
      baseFields('sync:execute'),
      baseFields('monitor:refresh'),
      baseFields('ai:chat'),
      baseFields('realtime:start'),
      baseFields('checkpoint:rewind'),
    ];
    for (const sample of samples) {
      expect(BridgeMessageSchema.safeParse(sample).success).toBe(true);
    }
  });

  it('rejects completely unknown type values', () => {
    expect(BridgeMessageSchema.safeParse(baseFields('totally:unknown')).success).toBe(false);
    expect(BridgeMessageSchema.safeParse({ type: 'unknown:type' }).success).toBe(false);
  });

  it('rejects messages missing base fields', () => {
    expect(BridgeMessageSchema.safeParse({ type: 'org:list' }).success).toBe(false);
    expect(BridgeMessageSchema.safeParse({ id: 'x', timestamp: 1 }).success).toBe(false);
  });
});

describe('EnvelopedMessageSchema', () => {
  it('accepts a valid envelope with payload', () => {
    const result = EnvelopedMessageSchema.safeParse({
      protocolVersion: PROTOCOL_VERSION,
      payload: baseFields('org:list'),
    });
    expect(result.success).toBe(true);
  });

  it('accepts envelope with optional correlationId', () => {
    const result = EnvelopedMessageSchema.safeParse({
      protocolVersion: PROTOCOL_VERSION,
      correlationId: 'req-42',
      payload: baseFields('seed:execute'),
    });
    expect(result.success).toBe(true);
  });

  it('rejects envelope with missing protocolVersion', () => {
    const result = EnvelopedMessageSchema.safeParse({
      payload: baseFields('org:list'),
    });
    expect(result.success).toBe(false);
  });

  it('rejects envelope with non-positive protocolVersion', () => {
    expect(
      EnvelopedMessageSchema.safeParse({
        protocolVersion: 0,
        payload: baseFields('org:list'),
      }).success,
    ).toBe(false);
    expect(
      EnvelopedMessageSchema.safeParse({
        protocolVersion: -1,
        payload: baseFields('org:list'),
      }).success,
    ).toBe(false);
  });

  it('rejects envelope with invalid inner payload type', () => {
    const result = EnvelopedMessageSchema.safeParse({
      protocolVersion: PROTOCOL_VERSION,
      payload: { id: 'x', type: 'totally:unknown', timestamp: 1 },
    });
    expect(result.success).toBe(false);
  });

  it('rejects envelope with non-object payload', () => {
    const result = EnvelopedMessageSchema.safeParse({
      protocolVersion: PROTOCOL_VERSION,
      payload: 'not-an-object',
    });
    expect(result.success).toBe(false);
  });
});

describe('retired AI channels', () => {
  // The diagnosis flow ran anonymous Apex in an org on approval; module
  // suggestions and AI personas answered requests no screen sent. None of these
  // channels is part of the protocol any more, so the envelope refuses each one
  // before any handler could see it.
  const RETIRED = [
    'ai:diagnose',
    'ai:diagnose:response',
    'ai:approve-action',
    'ai:approve-action:response',
    'ai:suggestions',
    'ai:suggestions:response',
    'ai:personas',
    'ai:personas:response',
    'ai:resolve-error',
    // The resolution of a failed operation is shown as a VS Code notification
    // where the failure is raised; it never crossed the bridge.
    'ai:resolve-error:response',
    // Compare's Schema Advice described four fixed objects of the source org
    // in English sentences, compared nothing, and is gone with its button.
    'ai:schema-advice',
    'ai:schema-advice:response',
  ];

  it.each(RETIRED)('refuses %s', (type) => {
    expect(AIMessageSchema.safeParse(baseFields(type)).success).toBe(false);
    expect(BridgeMessageSchema.safeParse(baseFields(type)).success).toBe(false);
    expect(
      EnvelopedMessageSchema.safeParse({
        protocolVersion: PROTOCOL_VERSION,
        payload: baseFields(type),
      }).success,
    ).toBe(false);
  });

  it('still accepts the AI requests that ship, in the same envelope', () => {
    for (const type of ['ai:chat', 'ai:forge-plan', 'ai:generate-pipeline']) {
      expect(
        EnvelopedMessageSchema.safeParse({
          protocolVersion: PROTOCOL_VERSION,
          payload: baseFields(type),
        }).success,
      ).toBe(true);
    }
  });
});

describe('requests no screen sends', () => {
  // Each of these had a route and a handler but no sender: legacy aliases of
  // the requests the pages do send, and backends for panels that were never
  // built. A message nothing can send is not part of the protocol, so the
  // envelope refuses it before any handler could see it.
  const REMOVED = [
    'compare:start',
    'dataops:backup',
    'dataops:masking-templates-by-object',
    'dataops:masking-templates-by-object:response',
    'pipeline:run',
    'monitor:start',
    'monitor:health-score',
    'monitor:health-score:response',
    'execution:status',
    'execution:status:response',
    'execution:list',
    'execution:list:response',
    'execution:manual-retry',
    'governance:policy:get',
    'governance:policy:result',
    'governance:policies:export',
    'governance:policies:export:response',
    'governance:policies:import',
    'governance:policies:import:response',
    'forge:target-preflight:request',
    'forge:target-preflight:response',
    'forge:target-preflight:error',
    // Seed's NL2SOQL helper was its only sender; Forge drafts its query
    // through ai:forge-plan.
    'ai:nl2soql',
    'ai:nl2soql:response',
    // The online/offline banner was removed; the status it asked for was read
    // once on mount and never displayed.
    'connectivity:status',
    'connectivity:status:response',
    // Hints are never dismissed from a screen, and no Settings control resets
    // the welcome flow.
    'onboarding:reset',
    // The end of the welcome tour was recorded and never read: the tour opens
    // only from Help, and the walkthrough is the first-run script.
    'onboarding:complete',
    'hint:dismiss',
    // The Settings cache section was removed, and the caches it spoke to were
    // never registered with the manager answering these.
    'cache:invalidate-all',
    'cache:invalidate-all:response',
    'cache:get-stats',
    'cache:stats-response',
    // The scheduler panel was removed and no pipeline scheduler was ever
    // built: all four requests were answered by the no-op handler. Sync
    // schedules travel on sync:schedule:*, which is untouched.
    'scheduler:list',
    'scheduler:list:response',
    'scheduler:upsert',
    'scheduler:upsert:response',
    'scheduler:delete',
    'scheduler:delete:response',
    'scheduler:toggle',
    'scheduler:toggle:response',
    // Removed from the Monitor with their panels: Active Sessions listed
    // usernames and IP addresses nothing in SandForge acts on, Apex Insights
    // estimated SOQL, DML and heap from a log's size and called them critical,
    // and Governance offered MFA, password and code coverage rules `/limits`
    // never measures.
    'monitor:sessions',
    'monitor:sessions:response',
    'monitor:apex-insights',
    'monitor:apex-insights:response',
    'governance:policies:list',
    'governance:policies:result',
    'governance:policy:save',
    'governance:policy:save:response',
    'governance:policy:delete',
    'governance:policy:delete:response',
    'governance:evaluate',
    'governance:evaluate:response',
    'governance:templates',
    'governance:templates:response',
    'governance:error',
  ];

  it.each(REMOVED)('refuses %s', (type) => {
    expect(BridgeMessageSchema.safeParse(baseFields(type)).success).toBe(false);
  });

  it('keeps the replies the requests that ship still answer on', () => {
    // backup:execute answers on dataops:backup:response and pipeline:execute
    // on pipeline:run:response; both names outlived their request aliases.
    for (const type of [
      'backup:execute',
      'dataops:backup:response',
      'pipeline:execute',
      'pipeline:run:response',
      'compare:execute',
      'monitor:refresh',
      'execution:abort',
      'org:update',
      // The schedules that do run, which the scheduler:* removal must not take.
      'sync:schedule:upsert',
      'sync:schedule:upsert:response',
    ]) {
      expect(BridgeMessageSchema.safeParse(baseFields(type)).success).toBe(true);
    }
  });
});
