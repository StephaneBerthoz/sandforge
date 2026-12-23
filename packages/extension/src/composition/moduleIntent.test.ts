import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';
import { intentMessageFor, isPageMountedMessage, moduleIntentSchema } from './moduleIntent';
import { MODULE_COMMANDS } from './moduleCommands';

/** The extension's folder, which holds its manifest bundles and walkthrough bodies. */
const EXTENSION_DIR = resolve(__dirname, '..', '..');

/**
 * Every `command:` link of the walkthrough's texts that carries an argument —
 * its steps' descriptions in the six manifest bundles, and its bodies — with
 * the file it is in.
 */
function walkthroughCommandLinks(): Array<{ file: string; command: string; query: string }> {
  const files = [
    ...readdirSync(EXTENSION_DIR)
      .filter((name) => /^package\.nls(\.[\w-]+)?\.json$/.test(name))
      .map((name) => join(EXTENSION_DIR, name)),
    ...readdirSync(join(EXTENSION_DIR, 'walkthrough'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => join(EXTENSION_DIR, 'walkthrough', name)),
  ];
  return files.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/\]\(command:([\w.]+)\?([^)\s"]+)\)/g)].map(
      ([, command, query]) => ({ file, command, query }),
    ),
  );
}

describe("the walkthrough's buttons that start something", () => {
  it('hand their page an intent the schema takes, through a command that opens a page', () => {
    // VS Code runs a walkthrough's link as executeCommand(path, ...JSON.parse(decoded
    // query)): an argument the schema refused opened the page on nothing.
    const links = walkthroughCommandLinks();
    const opened = new Set(MODULE_COMMANDS.map((entry) => entry.command));
    expect(links.length).toBeGreaterThanOrEqual(12);
    for (const { file, command, query } of links) {
      const args: unknown = JSON.parse(decodeURIComponent(query));
      expect(Array.isArray(args), `${file}: ${query}`).toBe(true);
      const [intent] = args as unknown[];
      expect(opened.has(command), `${file}: ${command}`).toBe(true);
      expect(moduleIntentSchema.safeParse(intent).success, `${file}: ${query}`).toBe(true);
    }
    const intents = links.map(({ query }) => decodeURIComponent(query));
    expect(new Set(intents)).toEqual(
      new Set(['[{"orgAction":"import-cli"}]', '[{"orgAction":"login-web"}]']),
    );
  });
});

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

  it('says a page is asked by a link, on Seed with a template SandForge ships, and refuses any other id, or an org beside it', () => {
    expect(intentMessageFor('forge', { fromLink: true }, 'intent-16')).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'forge', fromLink: true },
    });
    expect(PREBUILT_SEED_TEMPLATES.length).toBeGreaterThan(3);
    for (const { id } of PREBUILT_SEED_TEMPLATES) {
      const asked = { fromLink: true, seedTemplateId: id };
      expect(intentMessageFor('seed', asked, 'intent-17')).toMatchObject({
        type: 'navigation:intent',
        payload: { route: 'seed', ...asked },
      });
    }
    const [{ id }] = PREBUILT_SEED_TEMPLATES;
    for (const refused of [
      // Without the mark of a link, the page would leave what it shows.
      { seedTemplateId: id },
      { fromLink: false, seedTemplateId: id },
      { fromLink: true, seedTemplateId: 'saved-uat-refresh' },
      { fromLink: true, seedTemplateId: '' },
      { fromLink: true, targetOrgId: '00DXX0000000001' },
      { fromLink: true, seedTemplateId: id, targetOrgId: '00DXX0000000001' },
      { fromLink: true, seedMode: 'fill', targetOrgId: '00DXX0000000001' },
      { fromLink: true, orgAction: 'login-web' },
    ]) {
      expect(intentMessageFor('seed', refused, 'intent-18')).toBeUndefined();
    }
  });

  it('refuses a part of Seed it does not know, and a start that mixes two', () => {
    expect(intentMessageFor('seed', { seedSection: 'csv' }, 'intent-12')).toBeUndefined();
    expect(
      intentMessageFor('seed', { seedSection: 'scenario', orgAction: 'login-web' }, 'intent-13'),
    ).toBeUndefined();
  });
});
