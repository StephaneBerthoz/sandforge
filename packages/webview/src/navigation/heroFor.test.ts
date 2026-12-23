import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OrgSafetyTier } from '@sandforge/shared';
import type { RecoveryProgress, SalesforceOrg } from '@sandforge/shared';

import type { RunStatus } from '../utils/auditRuns';
import { afterRefreshOf, fillIntentOf, heroFor } from './heroFor';
import type { HeroHistory, HeroInput } from './heroFor';

function org(
  overrides: Partial<SalesforceOrg> & Pick<SalesforceOrg, 'id' | 'alias'>,
): SalesforceOrg {
  return {
    username: `${overrides.alias.toLowerCase()}@acme.test`,
    instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
    orgId: '00Dxx0000001XyZ',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: '', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-11-18T08:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

const uat = org({ id: 'org-uat', alias: 'UAT' });
const qa = org({ id: 'org-qa', alias: 'QA' });
const prod = org({
  id: 'org-prod',
  alias: 'PROD',
  orgType: 'Production',
  safetyTier: OrgSafetyTier.CRITICAL,
  instanceUrl: 'https://acme.my.salesforce.com',
});
const prodEu = org({ ...prod, id: 'org-prod-eu', alias: 'PROD-EU' });

function refreshed(orgId: string, overrides: Partial<RecoveryProgress> = {}): RecoveryProgress {
  return {
    orgId,
    alias: orgId === 'org-uat' ? 'UAT' : 'QA',
    detectedAt: '2026-11-18T08:12:00.000Z',
    done: 3,
    total: 9,
    ...overrides,
  };
}

describe('heroFor', () => {
  it('rule 0: shows no hero until the org list is in, whatever else is known', () => {
    expect(heroFor({ orgs: undefined, selectedOrgId: null })).toEqual({ kind: 'none' });
    expect(
      heroFor({ orgs: undefined, selectedOrgId: 'org-uat', afterRefresh: [refreshed('org-uat')] }),
    ).toEqual({ kind: 'none' });
  });

  it('rule 1: with no org registered, offers to connect the first', () => {
    expect(heroFor({ orgs: [], selectedOrgId: null })).toEqual({ kind: 'firstOrg' });
  });

  describe('rule 2: a sandbox whose refresh was noticed and whose recovery is not over', () => {
    it('leads with its way back into service, n of N steps', () => {
      expect(
        heroFor({
          orgs: [uat, prod],
          selectedOrgId: 'org-prod',
          afterRefresh: [refreshed('org-uat')],
        }),
      ).toEqual({
        kind: 'afterRefresh',
        orgId: 'org-uat',
        alias: 'UAT',
        detectedAt: '2026-11-18T08:12:00.000Z',
        done: 3,
        total: 9,
      });
    });

    it('takes the selected sandbox first, though another was refreshed since', () => {
      const hero = heroFor({
        orgs: [uat, qa],
        selectedOrgId: 'org-qa',
        afterRefresh: [
          refreshed('org-uat', { detectedAt: '2026-11-18T08:12:00.000Z' }),
          refreshed('org-qa', { detectedAt: '2026-11-02T08:00:00.000Z' }),
        ],
      });
      expect(hero).toMatchObject({ kind: 'afterRefresh', orgId: 'org-qa' });
    });

    it('otherwise takes the one refreshed last', () => {
      const hero = heroFor({
        orgs: [uat, qa, prod],
        selectedOrgId: 'org-prod',
        afterRefresh: [
          refreshed('org-qa', { detectedAt: '2026-11-02T08:00:00.000Z' }),
          refreshed('org-uat', { detectedAt: '2026-11-18T08:12:00.000Z' }),
        ],
      });
      expect(hero).toMatchObject({ kind: 'afterRefresh', orgId: 'org-uat' });
    });

    it('comes before reconnecting it: a refresh often ends its session', () => {
      const expired = { ...uat, status: 'expired' as const };
      expect(
        heroFor({
          orgs: [expired],
          selectedOrgId: 'org-uat',
          afterRefresh: [refreshed('org-uat')],
        }),
      ).toMatchObject({ kind: 'afterRefresh', orgId: 'org-uat' });
    });

    it('ends once every step that applies is done, and never for an org gone or a production org', () => {
      expect(
        heroFor({
          orgs: [uat, qa],
          selectedOrgId: 'org-uat',
          afterRefresh: [refreshed('org-uat', { done: 9, total: 9 })],
        }),
      ).toEqual({ kind: 'forge' });
      expect(
        heroFor({
          orgs: [uat, qa],
          selectedOrgId: 'org-uat',
          afterRefresh: [refreshed('org-gone')],
        }),
      ).toEqual({ kind: 'forge' });
      expect(
        heroFor({
          orgs: [prod],
          selectedOrgId: 'org-prod',
          afterRefresh: [refreshed('org-prod', { alias: 'PROD' })],
        }),
      ).toMatchObject({ kind: 'addSandbox' });
    });
  });

  describe('rule 3: an org to reconnect', () => {
    it('names the selected org when its session expired or failed, before filling another', () => {
      const expired = { ...uat, status: 'expired' as const };
      expect(heroFor({ orgs: [expired, qa], selectedOrgId: 'org-uat' })).toEqual({
        kind: 'reconnect',
        orgId: 'org-uat',
        alias: 'UAT',
      });
      const failed = { ...qa, status: 'error' as const };
      expect(heroFor({ orgs: [uat, failed], selectedOrgId: 'org-qa' })).toEqual({
        kind: 'reconnect',
        orgId: 'org-qa',
        alias: 'QA',
      });
    });

    it('names an org whose session ended when every session has, none selected', () => {
      const orgs = [
        { ...prod, status: 'expired' as const },
        { ...uat, status: 'expired' as const },
      ];
      expect(heroFor({ orgs, selectedOrgId: null })).toEqual({
        kind: 'reconnect',
        orgId: 'org-prod',
        alias: 'PROD',
      });
    });
  });

  it('rule 4: with one org connected, one that may be filled, fills it with Seed', () => {
    expect(heroFor({ orgs: [uat], selectedOrgId: null })).toEqual({
      kind: 'seed',
      orgId: 'org-uat',
      alias: 'UAT',
    });
    // An org registered but not connected is not a second org to copy from.
    const expiredQa = { ...qa, status: 'expired' as const };
    expect(heroFor({ orgs: [uat, expiredQa], selectedOrgId: 'org-uat' })).toMatchObject({
      kind: 'seed',
      orgId: 'org-uat',
    });
  });

  it('rule 4: one org connected that holds production data leads with Back into service, never with filling it', () => {
    // A Full copy holding production's people was offered "Fill with demo
    // data", as an empty Developer Edition org is, marked Staging or not.
    for (const copy of [
      { ...uat, sandboxType: 'Partial' as const },
      { ...uat, sandboxType: 'Full' as const, sandboxTypeFrom: 'storage' as const },
      { ...uat, staging: true },
      { ...uat, sandboxType: 'Developer' as const, staging: true },
    ]) {
      expect(heroFor({ orgs: [copy], selectedOrgId: null })).toEqual({
        kind: 'copy',
        orgId: 'org-uat',
        alias: 'UAT',
      });
    }
    for (const empty of [
      { ...uat, sandboxType: 'Developer' as const },
      { ...uat, sandboxType: 'DeveloperPro' as const },
    ]) {
      expect(heroFor({ orgs: [empty], selectedOrgId: null })).toMatchObject({ kind: 'seed' });
    }
    // Two orgs connected: Forge copies into the copy as into any sandbox.
    expect(
      heroFor({ orgs: [prod, { ...uat, sandboxType: 'Full' }], selectedOrgId: 'org-uat' }),
    ).toEqual({ kind: 'forge' });
  });

  describe('one org connected, a Dev Hub, which holds your own work', () => {
    const hub = org({ id: 'org-hub', alias: 'my-hub', orgType: 'Developer', devHub: true });
    const alone = { orgs: [hub], selectedOrgId: 'org-hub' };

    it('asks for the sandbox to fill, and never offers to fill the Dev Hub', () => {
      const add = { kind: 'addSandbox', orgId: 'org-hub', alias: 'my-hub' };
      expect(heroFor(alone)).toEqual(add);
      expect(heroFor({ ...alone, history: { orgId: 'org-hub' } })).toEqual(add);
    });

    it('waits while what it received is read, and follows a fill made there all the same', () => {
      expect(heroFor({ ...alone, history: { orgId: 'org-hub', pending: true } })).toEqual({
        kind: 'none',
      });
      expect(
        heroFor({
          ...alone,
          history: {
            orgId: 'org-hub',
            lastRun: {
              action: 'seed_execute',
              status: 'success',
              timestamp: Date.parse('2026-12-05T09:00:00.000Z'),
            },
          },
        }),
      ).toEqual({ kind: 'takeCheckpoint', orgId: 'org-hub', alias: 'my-hub' });
    });
  });

  it('rule 5: with two orgs connected, one that may be filled, copies with Forge', () => {
    expect(heroFor({ orgs: [prod, uat], selectedOrgId: 'org-prod' })).toEqual({ kind: 'forge' });
    expect(heroFor({ orgs: [uat, qa], selectedOrgId: 'org-uat' })).toEqual({ kind: 'forge' });
  });

  describe('rule 4 with several orgs: the one selected, an empty org of the developer’s own', () => {
    // An import of several orgs at once led with Forge: the scratch org it
    // brought in was never offered its fill.
    const dev = org({ id: 'org-dev', alias: 'DevEd', orgType: 'Developer' });
    const scratch = org({ id: 'org-scr', alias: 'feature-x', orgType: 'Scratch' });
    const wrote = {
      action: 'forge_execute',
      route: 'forge',
      status: 'success',
      timestamp: Date.parse('2026-12-05T09:00:00.000Z'),
    } as const;

    it('fills the scratch org or Developer Edition selected that no run of SandForge wrote to', () => {
      for (const own of [dev, scratch]) {
        expect(
          heroFor({ orgs: [uat, prod, own], selectedOrgId: own.id, history: { orgId: own.id } }),
        ).toEqual({ kind: 'seed', orgId: own.id, alias: own.alias });
      }
    });

    it('waits while what it received is read, and copies with Forge once a run wrote to it', () => {
      const orgs = [uat, dev];
      expect(
        heroFor({ orgs, selectedOrgId: 'org-dev', history: { orgId: 'org-dev', pending: true } }),
      ).toEqual({ kind: 'none' });
      expect(
        heroFor({ orgs, selectedOrgId: 'org-dev', history: { orgId: 'org-dev', lastRun: wrote } }),
      ).toEqual({ kind: 'forge' });
    });

    it('copies with Forge when the org selected is a Dev Hub, which holds your own work', () => {
      const hub = org({ id: 'org-hub', alias: 'my-hub', orgType: 'Developer', devHub: true });
      expect(
        heroFor({ orgs: [uat, hub], selectedOrgId: hub.id, history: { orgId: hub.id } }),
      ).toEqual({ kind: 'forge' });
    });

    it('copies with Forge when the org selected is a sandbox, none is, or what it received is not known', () => {
      const orgs = [uat, dev];
      expect(heroFor({ orgs, selectedOrgId: 'org-uat', history: { orgId: 'org-uat' } })).toEqual({
        kind: 'forge',
      });
      expect(heroFor({ orgs, selectedOrgId: null })).toEqual({ kind: 'forge' });
      expect(heroFor({ orgs, selectedOrgId: 'org-dev' })).toEqual({ kind: 'forge' });
      expect(heroFor({ orgs, selectedOrgId: 'org-dev', history: { orgId: 'org-uat' } })).toEqual({
        kind: 'forge',
      });
    });
  });

  describe('rule 4 after a fill: what the one org to fill has received', () => {
    /** When the fill ended, on this machine's clock, as the audit trail dates it. */
    const FILL_ENDED = Date.parse('2026-12-05T09:00:00.000Z');
    const MINUTE = 60_000;
    /**
     * The page each run's entry opens, as `recordedRunOf` reads it from its
     * module: a removal files under the module of the run it takes back.
     */
    const ROUTE_OF: Record<string, string> = {
      seed_execute: 'seed',
      cleanup_delete: 'seed',
      frozen_load: 'frozen',
      checkpoint_rewind: 'checkpoint',
      delete_execute: 'dataops',
    };
    const run = (action: string, status?: RunStatus, timestamp = FILL_ENDED, route?: string) =>
      ({
        action,
        route: route ?? ROUTE_OF[action] ?? 'reports',
        ...(status !== undefined ? { status } : {}),
        timestamp,
      }) as HeroHistory['lastRun'];
    /** A checkpoint id, as the store names a take from this machine's clock as it begins (UTC). */
    const idAt = (machine: number): string => {
      const iso = new Date(machine).toISOString();
      return `ck-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-a1b2`;
    };
    /**
     * A checkpoint whose take began `minutes` after the fill ended, on this
     * machine's clock, on an org whose clock runs `orgAhead` minutes ahead.
     */
    const checkpointAt = (minutes: number, orgAhead = 0) => ({
      checkpointId: idAt(FILL_ENDED + minutes * MINUTE),
      name: 'After CRM Starter',
      takenAt: new Date(FILL_ENDED + (minutes + orgAhead) * MINUTE).toISOString(),
    });
    const told = (history: Omit<HeroHistory, 'orgId'>, orgId = 'org-uat'): HeroInput => ({
      orgs: [uat],
      selectedOrgId: 'org-uat',
      history: { orgId, ...history },
    });
    const rewind = (checkpoint: ReturnType<typeof checkpointAt>) => ({
      kind: 'rewind',
      orgId: 'org-uat',
      alias: 'UAT',
      ...checkpoint,
    });
    const TAKE = { kind: 'takeCheckpoint', orgId: 'org-uat', alias: 'UAT' };

    it.each<[string, HeroInput, unknown]>([
      ['nothing told yet', { orgs: [uat], selectedOrgId: 'org-uat' }, { kind: 'seed' }],
      ['no run wrote to it, no checkpoint', told({}), { kind: 'seed' }],
      [
        'a fill that succeeded, no checkpoint',
        told({ lastRun: run('seed_execute', 'success') }),
        TAKE,
      ],
      [
        'a fill that succeeded, its checkpoint taken after it',
        told({ lastRun: run('seed_execute', 'success'), checkpoint: checkpointAt(2) }),
        rewind(checkpointAt(2)),
      ],
      [
        'a fill that succeeded, the checkpoint begun the second it ended',
        told({
          lastRun: run('seed_execute', 'success', FILL_ENDED + 400),
          checkpoint: checkpointAt(0),
        }),
        rewind(checkpointAt(0)),
      ],
      [
        'a fill that succeeded after the latest checkpoint',
        told({ lastRun: run('seed_execute', 'success'), checkpoint: checkpointAt(-60) }),
        TAKE,
      ],
      [
        'a fill, then a checkpoint 2 minutes later, on an org whose clock runs 3 minutes behind this machine',
        told({ lastRun: run('seed_execute', 'success'), checkpoint: checkpointAt(2, -3) }),
        rewind(checkpointAt(2, -3)),
      ],
      [
        'a checkpoint, then a fill 2 minutes later, on an org whose clock runs 3 minutes ahead of this machine',
        told({ lastRun: run('seed_execute', 'success'), checkpoint: checkpointAt(-2, 3) }),
        TAKE,
      ],
      [
        'a fill that succeeded, a checkpoint whose id says no time',
        told({
          lastRun: run('seed_execute', 'success'),
          checkpoint: { ...checkpointAt(2), checkpointId: 'ck-imported' },
        }),
        TAKE,
      ],
      [
        'a Frozen dataset loaded, the other way to fill an org',
        told({ lastRun: run('frozen_load', 'success') }),
        TAKE,
      ],
      [
        'a partial fill, no checkpoint',
        told({ lastRun: run('seed_execute', 'partial') }),
        { kind: 'seed' },
      ],
      [
        'a failed fill, no checkpoint',
        told({ lastRun: run('seed_execute', 'failed') }),
        { kind: 'seed' },
      ],
      [
        'a fill that says nothing of how it ended',
        told({ lastRun: run('seed_execute') }),
        { kind: 'seed' },
      ],
      [
        'a removal of the fill, filed under Seed, and no checkpoint',
        told({ lastRun: run('cleanup_delete', 'success') }),
        { kind: 'seed' },
      ],
      [
        'a removal of the fill after a checkpoint',
        told({ lastRun: run('cleanup_delete', 'success'), checkpoint: checkpointAt(-30) }),
        rewind(checkpointAt(-30)),
      ],
      [
        'a failed fill after a checkpoint, which a rewind undoes',
        told({ lastRun: run('seed_execute', 'failed'), checkpoint: checkpointAt(-30) }),
        rewind(checkpointAt(-30)),
      ],
      [
        'a rewind to its checkpoint',
        told({ lastRun: run('checkpoint_rewind', 'success'), checkpoint: checkpointAt(-30) }),
        rewind(checkpointAt(-30)),
      ],
      [
        'a test run that wrote after its checkpoint',
        told({ lastRun: run('delete_execute', 'success'), checkpoint: checkpointAt(-30) }),
        rewind(checkpointAt(-30)),
      ],
      [
        'a checkpoint, and no run of SandForge ever wrote to it',
        told({ checkpoint: checkpointAt(-30) }),
        { kind: 'seed' },
      ],
      [
        'what another org received',
        told({ lastRun: run('seed_execute', 'success') }, 'org-qa'),
        { kind: 'seed' },
      ],
      [
        'what the org received, still being read',
        { orgs: [uat], selectedOrgId: 'org-uat', history: { orgId: 'org-uat', pending: true } },
        { kind: 'none' },
      ],
      [
        'what another org received, still being read',
        { orgs: [uat], selectedOrgId: 'org-qa', history: { orgId: 'org-qa', pending: true } },
        { kind: 'seed' },
      ],
    ])('%s', (_case, input, expected) => {
      expect(heroFor(input)).toEqual(
        typeof expected === 'object' && expected !== null && 'orgId' in expected
          ? expected
          : expect.objectContaining(expected as object),
      );
    });

    it('counts as a fill a seed or a Frozen load that succeeded, and no other run that wrote', () => {
      // The writes of the audit trail (auditTrail.ts, WRITING_ACTIONS).
      const writes = [
        'seed_execute',
        'sync_execute',
        'backup_restore',
        'delete_execute',
        'forge_execute',
        'seed_csv_import',
        'seed_clone',
        'autopilot_execute',
        'frozen_load',
        'realtime_sync',
        'subject_erase',
        'cleanup_delete',
        'empty_undo',
        'checkpoint_rewind',
        'checkpoint_undo',
        'checkpoint_replay',
        'anonymize_execute',
        'metadata_deploy',
        'users_apply',
      ];
      const filled = writes.filter(
        // Each filed under Seed, the module a removal of a seed is filed under.
        (action) =>
          heroFor(told({ lastRun: run(action, 'success', FILL_ENDED, 'seed') })).kind ===
          'takeCheckpoint',
      );
      expect(filled).toEqual(['seed_execute', 'frozen_load']);
    });

    it('leaves every other rule as it was, whatever the org received or is still reading', () => {
      const filled = { lastRun: run('seed_execute', 'success'), checkpoint: checkpointAt(2) };
      const pending = { orgId: 'org-uat', pending: true } as const;
      for (const history of [{ orgId: 'org-uat', ...filled }, pending]) {
        const input = { ...told({}), history };
        expect(heroFor({ ...input, orgs: [uat, qa] })).toEqual({ kind: 'forge' });
        expect(heroFor({ ...input, orgs: [{ ...uat, sandboxType: 'Full' }] })).toMatchObject({
          kind: 'copy',
        });
        expect(heroFor({ ...input, orgs: [{ ...uat, status: 'expired' }] })).toMatchObject({
          kind: 'reconnect',
        });
        expect(heroFor({ ...input, afterRefresh: [refreshed('org-uat')] })).toMatchObject({
          kind: 'afterRefresh',
        });
      }
    });
  });

  describe('rule 6: production orgs alone', () => {
    it('asks for the sandbox to fill, which Forge copies the production’s records into', () => {
      expect(heroFor({ orgs: [prod], selectedOrgId: 'org-prod' })).toEqual({
        kind: 'addSandbox',
        orgId: 'org-prod',
        alias: 'PROD',
      });
    });

    it('names the selected production, else the first connected', () => {
      expect(heroFor({ orgs: [prod, prodEu], selectedOrgId: 'org-prod-eu' })).toMatchObject({
        orgId: 'org-prod-eu',
      });
      expect(heroFor({ orgs: [prod, prodEu], selectedOrgId: null })).toMatchObject({
        orgId: 'org-prod',
      });
    });
  });
});

describe('fillIntentOf', () => {
  it('asks Seed to fill the org named, which then reads its own objects, rather than naming a page of Seed', () => {
    expect(fillIntentOf('org-uat')).toEqual({ seedMode: 'fill', targetOrgId: 'org-uat' });
  });

  it('says a fill again, which Seed opens on its gallery', () => {
    expect(fillIntentOf('org-uat', true)).toEqual({
      seedMode: 'fill',
      targetOrgId: 'org-uat',
      fillAgain: true,
    });
  });
});

describe('afterRefreshOf', () => {
  it('reads the list the extension sends on sidebar:afterRefresh', () => {
    const list = [refreshed('org-uat'), refreshed('org-qa', { done: 0, total: 10 })];
    expect(afterRefreshOf(list)).toEqual(list);
    expect(afterRefreshOf([])).toEqual([]);
  });

  it('refuses anything else whole, so the launcher keeps what it had', () => {
    expect(afterRefreshOf(undefined)).toBeUndefined();
    expect(afterRefreshOf({ orgId: 'org-uat' })).toBeUndefined();
    expect(afterRefreshOf([refreshed('org-uat'), { orgId: 'org-qa' }])).toBeUndefined();
    expect(afterRefreshOf([refreshed('org-uat', { done: -1 })])).toBeUndefined();
    expect(afterRefreshOf([refreshed('org-uat', { total: 2.5 })])).toBeUndefined();
    expect(afterRefreshOf([{ ...refreshed('org-uat'), alias: 3 }])).toBeUndefined();
  });

  it('keeps no more than the fields it reads', () => {
    expect(afterRefreshOf([{ ...refreshed('org-uat'), token: 'x' }])).toEqual([
      refreshed('org-uat'),
    ]);
  });
});

describe('the file the launcher bundles', () => {
  it('reads with neither zod nor a store: the launcher’s bundle carries neither', () => {
    const source = readFileSync(join(__dirname, 'heroFor.ts'), 'utf8');
    const imports = [...source.matchAll(/^import (type )?[^;]*?from '([^']+)';/gm)]
      .filter(([, typeOnly]) => typeOnly === undefined)
      .map(([, , from]) => from);
    expect(imports.filter((from) => from === 'zod' || from.includes('stores/'))).toEqual([]);
  });
});
