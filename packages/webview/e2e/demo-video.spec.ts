import { chromium, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  ACCOUNT,
  CLI_ORGS,
  CLONE,
  CLONE_MS,
  CLONE_TOTAL,
  cloneRemoval,
  cloneRun,
  automationOf,
  DEV_ORG,
  FILL,
  FILL_MS,
  FILL_TOTAL,
  GRAPH,
  PLAN,
  recordId,
  SKIPPED,
  TEST_ORG,
  WORDS,
} from './fixtures/demo-video';
import { DemoStage, type StagePanel } from './helpers/demoStage';
import { playwrightFfmpeg, VideoRecorder, webVtt } from './helpers/videoRecorder';

/**
 * The product in under two minutes, without sound: an empty org connected,
 * filled, one account cloned into another org, and the clone taken back.
 *
 * Not a test: it is skipped unless `DEMO_VIDEO` names the folder to write to.
 *
 *   DEMO_VIDEO=/tmp/video npx playwright test e2e/demo-video.spec.ts --workers=1
 *
 * writes, for each language, the video (`sandforge-en.webm`), its captions
 * (`sandforge-en.vtt`) and the still that stands for it (`sandforge-en.png`).
 * The English still is also the first picture of the README, `assets/demo-video.png`.
 *
 * The screens are the app's own, driven by clicks; what the orgs would answer
 * comes from fixtures/demo-video.ts, and the video says so all along. A run
 * shown whole lasts what it lasts on a real org, and a caption says where a
 * wait is cut.
 */

const FOLDER = process.env.DEMO_VIDEO?.trim();

/** SandForge's mark: its icon's drawing, without the tile it stands on. */
function brandMark(): string {
  const icon = readFileSync(
    path.resolve(import.meta.dirname, '../../../resources/icon.svg'),
    'utf8',
  );
  return icon
    .replace(/<rect[^>]*>/, '')
    .replace(/viewBox="[^"]*" width="\d+" height="\d+"/, 'viewBox="60 25 136 206"');
}

/** Answer the launcher with what it reads of the org selected. */
async function tellHistory(launcher: StagePanel, orgId: string, run?: unknown): Promise<void> {
  await launcher.asked('sidebar:requestLastCheckpoint');
  await launcher.asked('sidebar:requestLastRun');
  await launcher.post('sidebar:lastCheckpoint', { orgId });
  await launcher.post('sidebar:lastRun', { orgId, ...(run !== undefined && { run }) });
}

test.describe('Demo video', () => {
  test.skip(!FOLDER, 'DEMO_VIDEO names the folder the video is written to');

  for (const lang of ['en', 'fr'] as const) {
    test(`the product in two minutes, in ${lang}`, async ({ page }) => {
      test.setTimeout(1_200_000);
      // The test's own limit is that of a whole video: a screen that does not come says so sooner.
      page.setDefaultTimeout(15_000);
      const folder = path.resolve(FOLDER ?? '.');
      mkdirSync(folder, { recursive: true });
      const file = (extension: string): string =>
        path.join(folder, `sandforge-${lang}.${extension}`);
      const words = WORDS[lang];
      const { say } = words;
      const locale = JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, `../src/i18n/locales/${lang}.json`), 'utf8'),
      ) as { nav: Record<string, string> };
      const tab = (module: string): string => `SandForge: ${locale.nav[module]}`;
      const orgs = [DEV_ORG, TEST_ORG];

      const video = new VideoRecorder(file('webm'));
      const stage = await DemoStage.open(
        page,
        video,
        words,
        brandMark(),
        lang === 'en' ? undefined : locale,
      );

      // The title, over the launcher of someone who has just installed it.
      const launcher = await stage.load('sidepanel');
      await launcher.asked('sidebar:requestOrgs');
      await launcher.post('org:list:response', { orgs: [], selectedOrgId: null });
      await launcher.at('sidepanel-first-org').waitFor();
      const organizations = await stage.load('orgs', tab('orgs'));
      await organizations.always('org:list', 'org:list:response', { orgs: [] });
      await stage.card(words.opening, { ms: 0, beside: true });
      await stage.poster(file('png'));
      video.caption(say.opening);
      await stage.read(500);

      // 1. Connect: the orgs of the Salesforce CLI, the production org left out.
      await stage.step(0);
      await stage.say(say.import);
      await stage.roll(500);
      await stage.pointAt(launcher.at('sidepanel-first-org-import'));
      await stage.read();
      await stage.click(launcher.at('sidepanel-first-org-import'));
      await organizations.post('navigation:intent', { route: 'orgs', orgAction: 'import-cli' });
      await organizations.asked('org:connect');
      await organizations.frame.waitForSelector('[data-testid="org-auth-sfdx_import"]:disabled');
      await organizations.answer('org:connect', 'org:cli-orgs', { orgs: CLI_ORGS });
      await organizations.at('cli-org-picker').waitFor();
      await stage.show('orgs');
      await stage.card(undefined);
      await stage.say(say.production);
      await stage.pointAt(organizations.at('cli-org-picker-import'));
      await stage.read();
      await stage.click(organizations.at('cli-org-picker-import'));
      await stage.roll(500);
      const [imported] = await organizations.asked('org:connect');
      await organizations.post('org:list:response', { orgs, selectedOrgId: DEV_ORG.id });
      await organizations.post(
        'org:statusChanged',
        { orgId: DEV_ORG.id, status: 'connected' },
        imported.id,
      );
      await launcher.post('org:list:response', { orgs, selectedOrgId: DEV_ORG.id });
      await tellHistory(launcher, DEV_ORG.id);
      await launcher.at('sidepanel-seed-hero').waitFor();
      await stage.roll(900);

      // 2. Fill: CRM Starter, at the pace of a real org.
      await stage.step(1);
      await stage.say(say.empty);
      const seed = await stage.load('seed', tab('seed'));
      await seed.answer('org:list', 'org:list:response', { orgs, selectedOrgId: DEV_ORG.id });
      await stage.click(launcher.at('sidepanel-seed-hero'));
      await seed.answer('seed:template:list', 'seed:template:list:response', { templates: [] });
      await seed.post('navigation:intent', {
        route: 'seed',
        seedMode: 'fill',
        targetOrgId: DEV_ORG.id,
      });
      await seed.answer('seed:own-objects', 'seed:own-objects:response', {
        orgId: DEV_ORG.id,
        objects: [],
      });
      const [asked] = await seed.asked('seed:automation');
      const objects = asked.payload.objects as string[];
      await seed.answer('seed:automation', 'seed:automation:response', {
        orgId: DEV_ORG.id,
        objects,
        preview: {
          org: DEV_ORG.alias,
          objectsRead: objects,
          objects: [],
          emailsPerRecord: [],
          limits: {
            SingleEmail: { max: 15, remaining: 15 },
            DailyWorkflowEmails: { max: 8040, remaining: 8040 },
          },
          alertsAsSingle: false,
          bypasses: [],
          bypassesHeld: [],
          unread: [],
          blinded: false,
          conditionsNotRead: 0,
        },
      });
      await seed.frame.waitForSelector('[data-testid="btn-quick-seed-start"]:enabled');
      await stage.show('seed');
      await stage.roll(400);
      await stage.closeUp(true);
      await stage.say(say.template);
      await stage.roll(1500);
      await stage.scrollTo(seed.at('btn-quick-seed-start'), 0.955);
      await stage.pointAt(seed.at('btn-quick-seed-start'));
      await stage.read();
      await stage.click(seed.at('btn-quick-seed-start'));
      const [fill] = await seed.asked('seed:execute');
      const fillStarted = stage.clock;
      await stage.say(say.filling);
      const steps = FILL.flatMap(([name, count], index) => {
        const before = FILL.slice(0, index).reduce((sum, [, records]) => sum + records, 0);
        return [
          { at: before / FILL_TOTAL, done: before, name },
          { at: (before + count) / FILL_TOTAL, done: before + count, name },
        ];
      });
      for (const { at, done, name } of steps) {
        await stage.roll(fillStarted + FILL_MS * at - stage.clock);
        await seed.post('operation:progress', {
          operationId: fill.id,
          percentage: Math.round(at * 100),
          processedRecords: done,
          totalRecords: FILL_TOTAL,
          currentStep: `Insert ${name}`,
        });
        // Its Stop button comes with the first word of the run.
        if (at === 0) await stage.scrollTo(seed.at('btn-quick-seed-cancel'), 0.955);
      }
      const fillEnded = stage.clock;
      await seed.answer('seed:execute', 'seed:execute:response', {
        templateId: 'prebuilt-crm-starter',
        operationId: fill.id,
        status: 'success',
        objectResults: FILL.map(([objectApiName, recordsCreated]) => ({
          objectApiName,
          recordsCreated,
          recordsFailed: 0,
          createdIds: [],
          errors: [],
        })),
        totalRecordsCreated: FILL_TOTAL,
        totalRecordsFailed: 0,
        duration: fillEnded - fillStarted,
        timestamp: new Date(fillEnded).toISOString(),
      });
      await seed.answer('seed:removal:info', 'seed:removal:info:response', {
        info: {
          runId: fill.id,
          targetOrgId: DEV_ORG.id,
          startedAt: new Date(fillStarted).toISOString(),
          endedAt: new Date(fillEnded).toISOString(),
          created: FILL_TOTAL,
          left: [...FILL].reverse().map(([objectApiName, count]) => ({ objectApiName, count })),
        },
      });
      await seed.at('seed-removal').waitFor();
      await stage.say(say.filled);
      await stage.scrollUp(seed);
      await stage.roll(1200);
      await stage.pointAt(seed.at('seed-removal-remove'));
      await stage.read();
      await tellHistory(launcher, DEV_ORG.id, {
        id: 'audit-1',
        action: 'seed_execute',
        module: 'seed',
        outcome: 'success',
        timestamp: new Date(fillEnded).toISOString(),
      });

      // 3. Clone: one of the accounts just written, into the other org.
      await stage.step(2);
      await stage.closeUp(false);
      await stage.say(say.toForge);
      const forge = await stage.load('forge', tab('forge'));
      await forge.answer('org:list', 'org:list:response', { orgs, selectedOrgId: DEV_ORG.id });
      await forge.at('forge-page').waitFor();
      await stage.click(launcher.at('sidepanel-forge'));
      await stage.show('forge');
      await stage.roll(400);
      await stage.closeUp(true);
      await stage.click(forge.at('forge-target-org'));
      await stage.roll(300);
      await stage.click(forge.at(`forge-target-org-option-${TEST_ORG.id}`));
      await stage.say(say.account);
      await stage.click(forge.at('forge-input-record'));
      await stage.roll(300);
      const account = recordId('001', 7);
      await forge.at('forge-input-record').fill(account);
      await forge.asked('forge:preview');
      await stage.roll(900);
      const fields = Object.entries(ACCOUNT[lang]).map(([name, value]) => ({ name, value }));
      await forge.answer('forge:preview', 'forge:preview:response', {
        objectApiName: 'Account',
        objectLabel: lang === 'fr' ? 'Compte' : 'Account',
        recordId: account,
        fields,
        personalFields: [
          ...['BillingStreet', 'Phone'].map((name) => ({ name })),
          ...['Name', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry'].map(
            (name) => ({ name, everythingOnly: true }),
          ),
        ],
        estimatedRecordCount: 25,
        totalFieldCount: 71,
        estimatedSize: 0.03,
      });
      await forge.at('forge-record-preview').waitFor();
      await stage.read(600);
      await stage.say(say.personal);
      await stage.scrollTo(forge.at('forge-discover-btn'), 0.93);
      await stage.click(forge.at('forge-anonymize-box'));
      await stage.read();
      // The preview marks the city as personal, and the clone copies it: the pointer says which.
      await stage.say(say.kept);
      await stage.pointAt(
        forge.at('forge-record-preview').getByText(ACCOUNT[lang].BillingCity, { exact: false }),
      );
      await stage.read();
      await stage.click(forge.at('forge-discover-btn'));
      const [discover] = await forge.asked('forge:discover');
      await stage.say(say.discover);
      const found = GRAPH.nodes.map((each) => String(each.objectApiName));
      for (const [index, objectApiName] of found.entries()) {
        await forge.post(
          'forge:discover:progress',
          {
            phase: 'object',
            objectApiName,
            discoveredCount: index + 1,
            queueRemaining: found.length - index - 1,
          },
          discover.id,
        );
        await stage.tick();
      }
      await stage.read();
      stage.cut(8_000);
      await forge.answer('forge:discover', 'forge:discover:response', { graph: GRAPH });
      await forge.at('forge-table-view').waitFor();
      await stage.roll(500);
      await stage.say(say.around);
      await stage.scrollTo(forge.at('forge-table-view'));
      await stage.click(forge.at('forge-table-sort-recordCount'));
      await stage.click(forge.at('forge-table-sort-recordCount'));
      await stage.click(forge.at('forge-table-select-Contact'));
      await stage.read();
      await stage.click(forge.at('forge-execute-btn'));
      await forge.at('forge-review').waitFor();
      await forge.asked('forge:gaps:request');
      await forge.post('forge:plan:response', { plan: PLAN });
      await forge.answer('forge:metadata-diff:request', 'forge:metadata-diff:response', {
        diffs: [],
      });
      await forge.answer('forge:automation:request', 'forge:automation:response', {
        automation: automationOf(CLONE.map(([name]) => name)),
      });
      await forge.answer('forge:gaps:request', 'forge:gaps:response', {
        gaps: { gaps: [], unread: [], requests: 7 },
      });
      await forge.answer('forge:classification:request', 'forge:classification:response', {
        objects: [],
        requests: 1,
        refused: [],
      });
      await forge.answer('forge:texts-like-names:request', 'forge:texts-like-names:response', {
        rowsMost: 200,
        objects: CLONE.map(([objectApiName, rows]) => ({ objectApiName, rows, fields: [] })),
        requests: CLONE.length,
        refused: [],
        notRead: [],
      });
      await stage.roll(400);
      await stage.scrollTo(forge.at('forge-review'), { top: 14 });
      await stage.say(say.review);
      await stage.hold(3000);
      await stage.pointAt(forge.at('execute-button'));
      await stage.read();
      await stage.click(forge.at('execute-button'));
      await forge.at('forge-execution').waitFor();
      const [clone] = await forge.asked('forge:execute');
      const cloneStarted = stage.clock;
      await stage.say(say.cloning);
      await stage.scrollTo(forge.at('forge-execution'), { top: 14 });
      const progress = async (
        objectName: string,
        status: string,
        percentage: number,
        more: Record<string, unknown> = {},
      ): Promise<void> => {
        await forge.post(
          'forge:progress',
          { objectName, status, progress: percentage, ...more },
          clone.id,
        );
      };
      for (const [name] of CLONE) await progress(name, 'scanning', 0);
      for (const name of SKIPPED) await progress(name, 'skipped', 100);
      await stage.roll(1200);
      for (const [name, recordCount] of CLONE) {
        await progress(name, 'running', 0, { recordCount });
        await stage.roll(500);
        await progress(name, 'done', 100, { recordCount });
        await stage.roll(300);
      }
      await stage.read();
      stage.cut(CLONE_MS - (stage.clock - cloneStarted));
      const run = cloneRun(stage.clock, stage.clock - cloneStarted);
      await forge.answer('forge:execute', 'forge:execute:response', {
        result: run,
        operationId: 'forge-execute-1',
      });
      await forge.at('forge-results-remove').waitFor();
      // The results, then the removal's dialog, are taller than a close-up.
      await stage.say(say.cloned);
      await stage.closeUp(false);
      await stage.scrollTo(forge.at('org-ribbon'), { top: 14 });
      await stage.read(600);

      // 4. Take it back: the plan, the org's name typed, then nothing left of it.
      await stage.step(3);
      await stage.say(say.remove);
      await stage.click(forge.at('forge-results-remove'));
      await forge.at('forge-removal-plan').waitFor();
      await forge.answer('forge:undo-automation:request', 'forge:undo-automation:response', {
        forgeId: run.forgeId,
        automation: automationOf(CLONE.map(([name]) => name)),
        drafted: [],
      });
      await stage.roll(600);
      await stage.say(say.confirm);
      await stage.scrollTo(forge.at('danger-confirm-btn'), 0.92);
      await stage.click(forge.at('danger-input'));
      await stage.type(TEST_ORG.alias);
      await stage.read();
      await stage.click(forge.at('danger-confirm-btn'));
      const [undo] = await forge.asked('forge:undo');
      await stage.say(say.removing);
      await stage.closeUp(true);
      let gone = 0;
      for (const [name, count] of [...CLONE].reverse()) {
        await forge.post('operation:progress', {
          operationId: undo.id,
          percentage: Math.round((100 * gone) / CLONE_TOTAL),
          processedRecords: gone,
          totalRecords: CLONE_TOTAL,
          currentStep: name,
        });
        await stage.roll(900);
        gone += count;
      }
      const removal = cloneRemoval(String(run.forgeId), stage.clock);
      await forge.answer('forge:undo', 'forge:undo:response', {
        result: removal,
        operationId: undo.id,
      });
      await stage.say(say.removed);
      await stage.pointAt(forge.at('forge-removal-result'));
      await stage.read(1200);

      // The last words.
      await stage.card(words.closing);
      video.caption(say.closing);
      await stage.read(1500);

      await video.finish(playwrightFfmpeg(chromium.executablePath()));
      writeFileSync(file('vtt'), webVtt(video.captions));
    });
  }
});
