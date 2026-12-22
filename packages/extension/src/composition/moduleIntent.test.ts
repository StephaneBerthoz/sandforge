import { describe, expect, it } from 'vitest';
import { intentMessageFor, isPageMountedMessage, moduleIntentSchema } from './moduleIntent';

describe('isPageMountedMessage', () => {
  it("takes the page's enveloped route for its mounting, and nothing else", () => {
    expect(
      isPageMountedMessage({ protocolVersion: 1, payload: { type: 'panel:route', id: 'r' } }),
    ).toBe(true);
    expect(
      isPageMountedMessage({ protocolVersion: 1, payload: { type: 'i18n:locale', id: 'l' } }),
    ).toBe(false);
    expect(isPageMountedMessage({ type: 'panel:route' })).toBe(false);
    expect(isPageMountedMessage({ payload: null })).toBe(false);
    expect(isPageMountedMessage(null)).toBe(false);
    expect(isPageMountedMessage('panel:route')).toBe(false);
  });

  it('is self-contained, so a browser test can rebuild it from its source', () => {
    const rebuilt = new Function(`return (${isPageMountedMessage.toString()})`)() as (
      raw: unknown,
    ) => boolean;
    expect(rebuilt({ payload: { type: 'panel:route' } })).toBe(true);
    expect(rebuilt({ payload: { type: 'org:list' } })).toBe(false);
  });
});

describe('intentMessageFor', () => {
  it('hands the page the start it was asked for, named after the page', () => {
    const message = intentMessageFor('orgs', { orgAction: 'import-cli' }, 'intent-1');

    expect(message).toMatchObject({
      id: 'intent-1',
      type: 'navigation:intent',
      payload: { route: 'orgs', orgAction: 'import-cli' },
    });
  });

  it('hands nothing when the command was run without an argument, as the palette runs it', () => {
    expect(intentMessageFor('orgs', undefined, 'intent-2')).toBeUndefined();
  });

  it('refuses an action it does not know, and any other key', () => {
    expect(intentMessageFor('orgs', { orgAction: 'delete-all' }, 'intent-3')).toBeUndefined();
    expect(
      intentMessageFor('orgs', { orgAction: 'login-web', url: 'https://x.invalid' }, 'intent-4'),
    ).toBeUndefined();
    expect(intentMessageFor('orgs', 'login-web', 'intent-5')).toBeUndefined();
  });

  it('lets the browser sign-in through', () => {
    expect(moduleIntentSchema.safeParse({ orgAction: 'login-web' }).success).toBe(true);
  });

  it('hands Organizations the org to reconnect, and refuses none or another key', () => {
    expect(
      intentMessageFor('orgs', { reconnectOrgId: '00DXX0000000001' }, 'intent-14'),
    ).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'orgs', reconnectOrgId: '00DXX0000000001' },
    });
    expect(intentMessageFor('orgs', { reconnectOrgId: '' }, 'intent-15')).toBeUndefined();
    expect(
      intentMessageFor(
        'orgs',
        { reconnectOrgId: '00DXX0000000001', orgAction: 'import-cli' },
        'intent-16',
      ),
    ).toBeUndefined();
  });

  it("hands Seed the fill of the org the launcher's hero names", () => {
    const message = intentMessageFor(
      'seed',
      { seedMode: 'fill', targetOrgId: '00DXX0000000001' },
      'intent-6',
    );

    expect(message).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'seed', seedMode: 'fill', targetOrgId: '00DXX0000000001' },
    });
  });

  it('hands Seed a fill again, which it opens on its gallery, and refuses any other value of it', () => {
    expect(
      intentMessageFor(
        'seed',
        { seedMode: 'fill', targetOrgId: '00DXX0000000001', fillAgain: true },
        'intent-6b',
      ),
    ).toMatchObject({
      payload: { route: 'seed', seedMode: 'fill', targetOrgId: '00DXX0000000001', fillAgain: true },
    });
    expect(
      intentMessageFor(
        'seed',
        { seedMode: 'fill', targetOrgId: '00DXX0000000001', fillAgain: 'yes' },
        'intent-6c',
      ),
    ).toBeUndefined();
  });

  it('refuses a fill with no org, another mode, or any other key', () => {
    expect(intentMessageFor('seed', { seedMode: 'fill' }, 'intent-7')).toBeUndefined();
    expect(
      intentMessageFor('seed', { seedMode: 'csv', targetOrgId: '00DXX0000000001' }, 'intent-8'),
    ).toBeUndefined();
    expect(
      intentMessageFor(
        'seed',
        { seedMode: 'fill', targetOrgId: '00DXX0000000001', seedObjects: ['Invoice__c'] },
        'intent-9',
      ),
    ).toBeUndefined();
    expect(
      intentMessageFor('seed', { seedMode: 'fill', targetOrgId: '' }, 'intent-10'),
    ).toBeUndefined();
  });

  it("hands Seed the part it opens on: the launcher's test data for an Agentforce agent", () => {
    expect(intentMessageFor('seed', { seedSection: 'scenario' }, 'intent-11')).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'seed', seedSection: 'scenario' },
    });
  });

  it('refuses a part of Seed it does not know, and a start that mixes two', () => {
    expect(intentMessageFor('seed', { seedSection: 'csv' }, 'intent-12')).toBeUndefined();
    expect(
      intentMessageFor('seed', { seedSection: 'scenario', orgAction: 'login-web' }, 'intent-13'),
    ).toBeUndefined();
  });
});
