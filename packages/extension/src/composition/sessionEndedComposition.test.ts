import { describe, expect, it } from 'vitest';
import { OrgSafetyTier, type BaseMessage, type SalesforceOrg } from '@sandforge/shared';
import { OrgManager } from '../core/connection/OrgManager';
import { wireSessionEndedOffer } from './sessionEndedComposition';

function anOrg(id: string): SalesforceOrg {
  return {
    id,
    alias: id.toUpperCase(),
    username: `${id}@example.invalid`,
    instanceUrl: `https://${id}.example.invalid`,
    orgId: `00D${id}`,
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '66.0', edition: '' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00.000Z',
    tags: [],
  };
}

function wired(): { orgs: OrgManager; posted: BaseMessage[]; stop: () => void } {
  const orgs = new OrgManager();
  orgs.addOrg(anOrg('src'));
  orgs.addOrg(anOrg('dev'));
  const posted: BaseMessage[] = [];
  const { dispose } = wireSessionEndedOffer(orgs, {
    broker: { postToWebview: (message: BaseMessage) => posted.push(message) } as never,
    nextId: () => String(posted.length),
    log: () => undefined,
  });
  return { orgs, posted, stop: dispose };
}

describe('wireSessionEndedOffer', () => {
  it('offers the Reconnect of the org that refused its session, by its name, once for the calls it refuses', () => {
    const { orgs, posted } = wired();

    orgs.endSession('dev');
    orgs.endSession('dev');

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      type: 'notification',
      payload: {
        level: 'warning',
        message: 'The session with DEV has expired. Reconnect it to go on.',
        code: 'ORG_SESSION_ENDED',
        params: { orgId: 'dev', org: 'DEV' },
      },
    });
    // It stays until it is dismissed, or the org is reconnected.
    expect(posted[0]).not.toHaveProperty('payload.autoDismissMs');
  });

  it('offers it again of an org reconnected since', () => {
    const { orgs, posted } = wired();

    orgs.endSession('dev');
    orgs.updateStatus('dev', 'connected');
    orgs.endSession('dev');

    expect(posted).toHaveLength(2);
  });

  it('says nothing of an org found expired as the panels open, nor once stopped', () => {
    const { orgs, posted, stop } = wired();

    orgs.updateStatus('src', 'expired');
    stop();
    orgs.endSession('dev');

    expect(posted).toEqual([]);
  });
});
