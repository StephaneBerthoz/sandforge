/**
 * Gate for what a newcomer reads before the first click: the two READMEs, the
 * FAQ, the Autopilot guide, the command-line table and the Marketplace listing.
 *
 * The product is the answer to an empty dev org, and the pages read first
 * said otherwise. The README's only quick start asked for a record of a UAT
 * sandbox and a second org to clone it into; Quick Seed, which fills one empty
 * Developer Edition from a template with no AI key, was named nowhere a reader
 * starts. The Seed row led with AI personas. Autopilot was sold as
 * "zero-config sandbox seeding" while it copies whole tables, unmasked unless
 * asked, with no way to take a run back. The FAQ never said how to undo a run,
 * though undo differs by module, nor what SandForge keeps on disk. The ten
 * command-line scripts were linked from nowhere, and their table listed a
 * fraction of the flags each script's own help gives.
 *
 * Each rule reads the code that makes the sentence true, so the sentence goes
 * stale loudly: the template the gallery puts first, the handlers that keep
 * what a run created, the stores that write to disk, the scripts' HELP text.
 *
 *   node --test docs/first-run-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveNls } from './claims-surfaces.mjs';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');
const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const readJson = (...parts) => JSON.parse(read(...parts));

const READMES = ['README.md', 'packages/extension/README.md'];
const EXT = ['packages', 'extension'];
const EXT_SRC = [...EXT, 'src'];
const WEBVIEW_SRC = ['packages', 'webview', 'src'];

/** The English catalogue: the labels the panel shows. */
const en = () => readJson(...WEBVIEW_SRC, 'i18n', 'locales', 'en.json');

/** A dotted key of the English catalogue, which must exist. */
function label(key) {
  const value = key.split('.').reduce((node, part) => node?.[part], en());
  assert.equal(typeof value, 'string', `en.json has no ${key} — re-point this gate`);
  return value;
}

/** The body of a `## ` (or deeper) section, up to the next heading of its level or above. */
function section(text, heading) {
  const level = /^#+/.exec(heading)[0].length;
  const start = text.indexOf(`${heading}\n`);
  assert.notEqual(start, -1, `"${heading}" is missing`);
  const rest = text.slice(start + heading.length);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

/** The table row of a section whose first or second cell names `name`. */
function row(body, name) {
  // The module is named in the first cell of the undo table, the second of the
  // table that says which tool copies what.
  const line = body.split('\n').find(
    (l) =>
      l.startsWith('|') &&
      l
        .split('|')
        .slice(1, 3)
        .some((cell) => cell.includes(name)),
  );
  assert.ok(line, `no row for ${name}`);
  return line;
}

// ── the empty org comes first ─────────────────────────────────────────────

/**
 * The template the gallery lists first and marks, by its catalogue label,
 * after checking that it needs no AI key: a template whose rules call the
 * model would make "no AI key" false the day it became the first.
 */
function firstTemplate() {
  const gallery = read(...WEBVIEW_SRC, 'pages', 'Seed', 'useTemplateGallery.ts');
  const id = /const FIRST_SEED_TEMPLATE_ID = '([^']+)'/.exec(gallery)?.[1];
  assert.ok(id, 'FIRST_SEED_TEMPLATE_ID is gone — re-point this gate');
  const templates = read('packages', 'shared', 'src', 'constants', 'seed-templates.ts');
  assert.doesNotMatch(
    templates,
    /ai_generate/,
    'a built-in template calls the model now: "no AI key" is not true of every one',
  );
  const block = new RegExp(`id: '${id}',\\s*name: '([^']+)'`).exec(templates);
  assert.ok(block, `the template ${id} is gone from seed-templates.ts`);
  return label(block[1]);
}

test('anchor: the template the gallery puts first writes with no AI key', () => {
  assert.equal(firstTemplate(), 'CRM Starter');
});

test('both READMEs open with filling one empty org, before the clone that needs two', () => {
  const template = firstTemplate();
  const labels = [
    label('sidePanel.firstOrg.title'),
    label('seed.gallery.useThis'),
    label('seed.quickSeed.startSeeding'),
    label('seed.removal.historyTitle'),
    template,
  ];
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.match(headings[0], /empty org/i, `${relPath}: the first section is not the empty org`);
    assert.ok(
      headings.indexOf(headings[0]) < headings.indexOf('Your first clone in 2 minutes'),
      `${relPath}: the two-org clone comes before the empty org`,
    );
    const body = section(text, `## ${headings[0]}`);
    for (const name of labels) {
      assert.ok(
        body.includes(`**${name}**`),
        `${relPath}: the quick start does not name **${name}**`,
      );
    }
    assert.ok(
      body.includes(`**${template}**, marked _${label('seed.gallery.recommended')}_`),
      `${relPath}: the quick start does not point at the template the gallery marks`,
    );
    assert.match(body, /no AI key/i, `${relPath}: say that no AI key is needed`);
    assert.match(body, /seed\.png\)/, `${relPath}: the gallery's screenshot goes with it`);
  }
});

test('the Seed rows of both READMEs lead with the templates, AI optional', () => {
  for (const relPath of READMES) {
    const seed = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith('| **Seed**'));
    assert.ok(seed, `${relPath}: the Seed row is gone`);
    assert.match(seed, /no AI key/, `${relPath}: the Seed row does not say no AI key is needed`);
    assert.ok(
      seed.indexOf('template') !== -1 && seed.indexOf('template') < seed.search(/\bAI\b/),
      `${relPath}: the Seed row leads with AI again`,
    );
  }
});

// ── what a run keeps, and how it is taken back ────────────────────────────

/**
 * Which ways of writing keep what a run created, read from the code: only a
 * run that keeps it can be taken back.
 */
function removability() {
  const handlers = [...EXT_SRC, 'bridge', 'handlers'];
  const seedOps = read(...handlers, 'SeedOpsHandler.ts');
  assert.match(
    seedOps,
    /SeedRunCreations/,
    'a Seed template or wizard run no longer keeps what it created',
  );
  // A CSV import and a clone keep what they create as a seed does, and are
  // listed and removed with the seeds.
  for (const file of ['SeedCsvHandler.ts', 'SeedCloneHandler.ts']) {
    assert.match(
      read(...handlers, file),
      /SeedRunCreations/,
      `${file} no longer keeps what it created: the docs say it can be removed`,
    );
  }
  assert.ok(
    existsSync(join(repoRoot, ...handlers, 'SyncRemovalHandler.ts')),
    'Sync lost its removal',
  );
  assert.ok(
    existsSync(join(repoRoot, ...EXT_SRC, 'modules', 'forge', 'ForgeRunRemoval.ts')),
    'Forge lost its removal',
  );
  assert.doesNotMatch(
    read(...handlers, 'AutopilotHandler.ts'),
    /remov|RunCreations/i,
    'the Autopilot page removes what a run created now: the docs say that only a command line does',
  );
  assert.ok(
    !readdirSync(join(repoRoot, ...EXT_SRC, 'modules', 'autopilot')).some((f) => /remov/i.test(f)),
    'the Autopilot module has a removal now',
  );
  assert.equal(en().autopilot.removal, undefined, 'the Autopilot panel offers a removal now');
  return {
    forge: label('forge.history.remove'),
    seed: label('seed.removal.historyTitle'),
    seedResults: label('runRemoval.sync.title'),
    sync: label('runRemoval.sync.remove'),
    frozen: label('frozen.removal.remove'),
    // Seed's copy of real records from another org, as its card names it.
    seedCopy: label('seed.modeSelect.clone'),
  };
}

test('anchor: Forge, every way of Seed — a template, the wizard, CSV Upload, a copy of records from another org — Sync and Frozen keep what they create; Autopilot offers no removal of its own', () => {
  removability();
});

test('the FAQ says which tool copies data, and how each run is taken back, and both READMEs send there', () => {
  const labels = removability();
  // The table left the READMEs to keep them short; the FAQ holds every row
  // they gave, the whole-org clone and the emptying among them.
  const body = section(read('docs', 'faq.md'), '### Which tool copies my data?');
  const where = 'docs/faq.md';
  assert.ok(row(body, 'Forge').includes(`**${labels.forge}**`), `${where}: Forge's removal`);
  assert.ok(row(body, 'Sync').includes(`**${labels.sync}**`), `${where}: Sync's removal`);
  assert.ok(row(body, 'Frozen Dataset').includes(`**${labels.frozen}**`), `${where}: Frozen's`);
  const seed = row(body, 'Seed');
  assert.ok(seed.includes(`**${labels.seed}**`), `${where}: Seed's removal`);
  assert.ok(seed.includes(`**${labels.seedResults}**`), `${where}: Seed's results removal`);
  // Its page deletes nothing of a run: the command line does, by the run's
  // file, and a checkpoint taken before the run goes back to before it.
  const autopilot = row(body, 'Autopilot');
  assert.ok(
    autopilot.includes(
      'Not removable from its page: in a terminal, `sandforge sync --remove <run file>` deletes what it created',
    ),
    `${where}: Autopilot's row does not say what deletes a run`,
  );
  assert.ok(
    autopilot.includes(`**${label('checkpoint.list.rewind')}** to a checkpoint taken before it`),
    `${where}: Autopilot's row does not point to a checkpoint taken before the run`,
  );
  // Neither goes in a production org, which a run of the panel may write to:
  // the command refuses to delete there, and no checkpoint is taken of it.
  assert.ok(
    autopilot.includes('In a production org, neither: delete it in the org itself'),
    `${where}: Autopilot's row promises a removal in a production org`,
  );
  assert.ok(row(body, 'the ALL depth').includes(`**${labels.forge}**`), `${where}: the ALL depth`);
  assert.match(row(body, 'DataOps → Emptying'), /\*\*Undo\*\*/, `${where}: the emptying's Undo`);
  for (const relPath of READMES) {
    const pointer = section(read(...relPath.split('/')), '## Which tool copies my data?');
    assert.match(
      pointer,
      /\]\([^)\s]*docs\/faq\.md#which-tool-copies-my-data\)/,
      `${relPath}: the section no longer sends to the FAQ's table`,
    );
  }
  for (const relPath of READMES) {
    const answer = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith('- **Can I undo a run?**'));
    assert.ok(
      answer?.includes(
        "and `sandforge sync --remove` Autopilot's; a checkpoint taken before any run, on a " +
          'sandbox, a scratch org or a Developer Edition, rewinds the org to it.',
      ),
      `${relPath}: the FAQ line leaves Autopilot with no way back`,
    );
  }
});

test('the FAQ says how to undo a run, module by module, as the code allows', () => {
  const labels = removability();
  const body = section(read('docs', 'faq.md'), '### How do I undo what SandForge wrote?');
  assert.ok(row(body, 'Forge').includes(`**${labels.forge}**`));
  assert.ok(row(body, 'Sync').includes(`**${labels.sync}**`));
  assert.ok(row(body, 'Frozen Dataset').includes(`**${labels.frozen}**`));
  assert.ok(row(body, 'Seed: a template').includes(`**${labels.seed}**`));
  for (const way of ['CSV Upload', labels.seedCopy]) {
    assert.ok(row(body, way).includes(`**${labels.seed}**`), `${way}: Seed's History`);
    assert.ok(row(body, way).includes(`**${labels.seedResults}**`), `${way}: its results`);
    assert.doesNotMatch(row(body, way), /Not removable/);
  }
  assert.match(row(body, 'Autopilot'), /Not removable/);
  // The way out for a run nothing takes back, said with its danger.
  assert.match(body, /`sandforge cleanup` deletes every record your user created/);
  assert.match(body, /--dry-run/);
  assert.match(body, /--objects/);
});

test('the FAQ answers the person account, currency and empty-org questions', () => {
  const faq = read('docs', 'faq.md');
  for (const heading of [
    '### I have one empty org. Where do I start?',
    '### Does SandForge handle person accounts?',
    '### Does SandForge handle multi-currency orgs?',
  ]) {
    assert.ok(section(faq, heading).trim().length > 200, `${heading} has no answer`);
  }
  assert.ok(
    section(faq, '### I have one empty org. Where do I start?').includes(`**${firstTemplate()}**`),
    'the empty-org answer does not name the template the gallery marks',
  );
});

test("the FAQ's empty-org answer opens the fill on CRM Starter's confirmation, as Seed does", () => {
  // Fill opens the confirmation of the template the gallery marks, on the
  // org (SeedPage's templateToOpen); the answer still sent a newcomer to the
  // gallery first.
  const body = section(read('docs', 'faq.md'), '### I have one empty org. Where do I start?');
  assert.doesNotMatch(body, /Seed opens on its template gallery/);
  assert.match(body, new RegExp(`opens \\*\\*${firstTemplate()}\\*\\*'s confirmation`));
  for (const key of [
    'seed.quickSeed.otherTemplates',
    'seed.gallery.useThis',
    'seed.quickSeed.changeCounts',
    'seed.quickSeed.startSeeding',
  ]) {
    assert.ok(body.includes(`**${label(key)}**`), `the empty-org answer does not name ${key}`);
  }
});

test('no paragraph of the FAQ runs past 1,500 characters', () => {
  const faq = read('docs', 'faq.md').split('\n');
  // Positive control: the answers are read as the long lines they are.
  assert.ok(faq.some((line) => line.length > 1000));
  assert.deepEqual(
    faq.filter((line) => line.length > 1500).map((line) => line.slice(0, 60)),
    [],
    'an answer that long is not read: move the detail to the page it links to',
  );
});

/**
 * What SandForge keeps on disk, each read from the code that writes it: a
 * reader deciding whether to try it on a shared machine is owed the list.
 */
test('the FAQ says what SandForge keeps on the machine, where the code keeps it', () => {
  const body = section(read('docs', 'faq.md'), '### What does SandForge keep on my machine?');
  const modules = [...EXT_SRC, 'modules'];

  const seedRuns = /export const SEED_RUNS_KEPT = (\d+);/.exec(
    read(...modules, 'seed', 'SeedRunCreations.ts'),
  )?.[1];
  assert.ok(seedRuns, 'SEED_RUNS_KEPT is gone — re-point this gate');
  assert.match(body, new RegExp(`last ${seedRuns} Seed runs`));

  assert.match(
    read(...modules, 'forge', 'ForgeTemplateStore.ts'),
    /path\.join\(deps\.workspacePath, '\.sandforge', 'forge-templates\.json'\)/,
  );
  assert.ok(body.includes('`.sandforge/forge-templates.json`'), 'the Forge templates file');

  assert.match(
    read(...modules, 'forge', 'ForgeRunJournal.ts'),
    /path\.join\(deps\.storagePath, 'forge-runs'\)/,
  );
  assert.ok(body.includes('`forge-runs/`'), 'the Forge journals');

  // The journals name the records each run wrote and the org it wrote them
  // to: made as the umask left them, they were every local user's to read.
  const runStore = read(...modules, 'forge', 'ForgeRunStore.ts');
  assert.match(runStore, /export const RUN_FILE_MODE = 0o600;/);
  assert.match(runStore, /openSync\(filePath, 'a\+', RUN_FILE_MODE\)/);
  const runJournal = read(...modules, 'forge', 'ForgeRunJournal.ts');
  assert.match(runJournal, /const RUNS_DIR_MODE = 0o700;/);
  assert.match(
    runJournal,
    /appendFile\(filePath, content, \{ encoding: 'utf8', mode: RUN_FILE_MODE \}\)/,
  );
  assert.match(runJournal, /mkdir\(dirPath, \{ recursive: true, mode: RUNS_DIR_MODE \}\)/);
  assert.match(runJournal, /chmod\(dirPath, RUNS_DIR_MODE\)/);
  for (const where of ['`forge-runs/`', '`~/.sandforge/forge-runs/`']) {
    assert.ok(
      body.includes(`${where}, readable by your user alone`),
      `the Forge journals in ${where}, their owner's alone`,
    );
  }

  // The run files of Sync, Seed and Autopilot, one store's, the links of a saved configuration and
  // the notes of the storage gates name records and orgs too: made as the
  // umask left them, 755 and 644, every local user read them, and a folder
  // an earlier version made stays so until it is shut.
  const ownerOnly = read(...EXT_SRC, 'core', 'storage', 'ownerOnlyFiles.ts');
  assert.match(ownerOnly, /export const OWNER_ONLY_DIR_MODE = 0o700;/);
  assert.match(ownerOnly, /export const OWNER_ONLY_FILE_MODE = 0o600;/);
  assert.match(ownerOnly, /chmod\(target, mode\)/);
  const autopilotRuns = read(...modules, 'autopilot', 'autopilotRuns.ts');
  assert.match(autopilotRuns, /AUTOPILOT_RUNS_DIR = 'autopilot-runs'/);
  assert.match(autopilotRuns, /return nodeSyncRunCreations\(/);
  for (const store of [
    read(...modules, 'sync', 'SyncRunCreations.ts'),
    read(...modules, 'sync', 'SyncIdMap.ts'),
  ]) {
    assert.match(
      store,
      /appendFile\(filePath, content, \{ encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE \}\)/,
    );
    assert.match(store, /makeOwnerOnlyDir\(dirPath\)/);
    assert.match(store, /shutOwnerOnly\(dirPath, OWNER_ONLY_DIR_MODE\)/);
  }
  assert.match(
    read(...modules, 'forge', 'storageWritten.ts'),
    /makeOwnerOnlyDirSync\(options\.dir \?\? storageWrittenDirOf\(\)\)/,
  );
  for (const [claim, what] of [
    [
      '`sync-runs/`, `seed-runs/` and `autopilot-runs/` beside them, ids and dates, and digests of what a seed writes again, never a value, readable by your user alone',
      'the command line’s run files',
    ],
    [
      'in `sync-links/`, ids and dates, and digests of what a seed writes again, never a value, readable by your user alone',
      'the panel’s run files and links',
    ],
    ['counts and dates only, readable by your user alone', 'the notes of the storage gates'],
  ]) {
    assert.ok(body.includes(claim), `${what}, their owner's alone`);
  }

  assert.match(
    read(...EXT_SRC, 'bridge', 'handlers', 'FrozenDatasetHandler.ts'),
    /path\.join\(os\.homedir\(\), '\.sandforge-sas'\)/,
  );
  assert.ok(body.includes('`~/.sandforge-sas`'), "the Frozen Dataset's working folder");

  assert.match(
    read(...EXT_SRC, 'bridge', 'handlers', 'ai', 'AIChatHandler.ts'),
    /secretVault\.storeSecret\(AI_API_KEY_SECRET/,
  );
  assert.match(
    read(...modules, 'frozendataset', 'FrozenSalt.ts'),
    /secrets\.storeSecret\(FROZEN_SALT_SECRET_KEY/,
  );
  const secrets = body.split('\n').find((line) => line.includes('secret storage'));
  assert.ok(secrets, 'the secret storage line');
  assert.match(secrets, /Anthropic key/);
  assert.match(secrets, /salt/);

  assert.match(body, /DataOps backups, which hold the records' values/);
});

/**
 * The privacy answer, the first thing a client's security review reads, was
 * one line of 3,022 characters, and what SandForge keeps on the machine held a
 * bullet of 2,000: each is a table now, a row per feature and per folder.
 */
test('the FAQ answers what is sent and what is kept in tables, a row each', () => {
  const faq = read('docs', 'faq.md');
  const sent = section(faq, '### Is my data sent to external services?');
  assert.match(sent, /^\| Feature +\| Sent to Anthropic +\| When +\| How to stop it +\|$/m);
  const kept = section(faq, '### What does SandForge keep on my machine?');
  assert.match(kept, /^\| Where +\| What it holds +\| Kept for +\|$/m);
  for (const [heading, body] of [
    ['what is sent', sent],
    ['what is kept', kept],
  ]) {
    // A row is as wide as the table, so it is the cell, not the line, that is bounded.
    const longest = Math.max(
      ...body
        .split('\n')
        .flatMap((line) => (line.startsWith('|') ? line.split('|') : [line]))
        .map((part) => part.trim().length),
    );
    assert.ok(longest < 1000, `${heading}: a cell or a line of ${longest} characters`);
  }
});

/**
 * The FAQ said a CSV import cannot be removed, above its own table saying
 * Earlier seeds removes it; that a Developer sandbox has fewer API calls than
 * a Full one, and to upgrade for more, where every sandbox type gets the same
 * daily API requests and the tiers differ in storage; and pointed to a
 * "schema browser in Seed Step 1" no screen has.
 */
test('the FAQ says what a CSV import leaves to take back, and gives the API budget as Salesforce sets it', () => {
  const faq = read('docs', 'faq.md');
  const csv = section(faq, '### How do I import data from a CSV file?');
  assert.doesNotMatch(csv, /cannot be removed|keeps no list/);
  assert.ok(
    csv.includes(`**${label('seed.removal.historyTitle')}**`),
    'the CSV answer names no way back',
  );

  assert.doesNotMatch(faq, /lower API limits than|for higher API limits|Upgrade your sandbox tier/);
  const sameBudget = faq.match(/API requests per 24 h are the same for every sandbox type/g) ?? [];
  assert.equal(sameBudget.length, 2, 'the two troubleshooting answers on API limits');
  assert.match(
    faq,
    /Developer 200 MB, Developer Pro 1 GB, Partial Copy 5 GB of data, Full as production/,
  );

  assert.doesNotMatch(faq, /schema browser/);
  assert.ok(
    faq.includes(`**${label('seed.modeSelect.generate')}**`),
    "the object search's wizard, by name",
  );
});

// ── Autopilot, as the copy it is ──────────────────────────────────────────

test('both READMEs and the Autopilot guide sell Autopilot as the copy it is', () => {
  removability();
  const store = read(...WEBVIEW_SRC, 'stores', 'useAutopilotStore.ts');
  assert.match(
    store,
    /complianceFramework: 'none' as ComplianceFrameworkType/,
    'Autopilot masks by default now — the guide says masking is off unless picked',
  );
  assert.match(
    store,
    /neutralizeContactPoints: true,/,
    'Autopilot keeps emails and phone numbers by default now — the guide says they are neutralized',
  );
  assert.match(
    read(...EXT_SRC, 'modules', 'autopilot', 'AutopilotExecutor.ts'),
    /options\.keepContactPoints === true \? undefined : new ContactPointNeutralizer\(\)/,
  );

  for (const relPath of READMES) {
    const autopilot = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith('| **Autopilot**'));
    assert.ok(autopilot, `${relPath}: the Autopilot row is gone`);
    assert.doesNotMatch(
      autopilot,
      /seeding|zero-config/i,
      `${relPath}: Autopilot copies, it does not seed`,
    );
    assert.match(autopilot, /whole objects/);
    assert.match(autopilot, /`sandforge sync --remove` deletes a run/);
    assert.match(autopilot, /autopilot\.md\)/, `${relPath}: the Autopilot row links no guide`);
  }
  const guide = read('docs', 'modules', 'autopilot.md');
  assert.match(guide, /copies whole tables/i);
  assert.match(guide, /Masking is off by default/);
  assert.match(guide, /Emails and phone numbers are neutralized/);
  // The default stays None, and the review step says what that leaves in clear:
  // only --anonymize-everything, or the variable, makes it Recognized personal fields.
  assert.match(guide, /\*\*None\*\* is the default, on the review step and on the command line/);
  assert.match(
    read(...EXT, 'cli', 'sandforge-autopilot.ts'),
    /=== 'everything'\s*\?\s*'every_personal_field'\s*:\s*'none'\)/,
    'the command line masks by default now — the guide says None is its default',
  );
  assert.match(
    read(...WEBVIEW_SRC, 'pages', 'Autopilot', 'AutopilotWizard', 'Step4_Review.tsx'),
    /complianceFramework === 'none' && \([\s\S]{0,200}?'autopilot\.step4\.noFrameworkHint'/,
    'the review step no longer says what no framework leaves in clear',
  );
  // What the four frameworks leave in clear, and the plan names: the
  // checkboxes that say something of a person, which only a run that
  // anonymizes everything unticks.
  assert.match(
    guide,
    /A checkbox that says something of a person [^.]*is copied as the source holds it under GDPR, CCPA, HIPAA and PCI-DSS, and the plan names it/,
  );
  assert.match(
    read(...EXT_SRC, 'modules', 'autopilot', 'personalFields.ts'),
    /if \(everything\) \{\s*found\.push\(\s*\.\.\.personalCheckboxesOf\([^)]*\)\s*\.filter\(\(\{ optOut \}\) => !optOut\)/,
    'the guide says only Recognized personal fields unticks a personal checkbox, and none that says what a person chose',
  );
  assert.match(guide, /What a person chose -- [^.]*-- is copied under every framework/);
  assert.match(guide, /A run cannot be removed/);
  assert.ok(
    guide.includes(`**${label('autopilot.step4.contactPoints')}**`),
    'the box, as labelled',
  );
});

// ── the scripts the README never linked ───────────────────────────────────

const CLI_DIR = [...EXT, 'cli'];

/**
 * What sits beside them under the same name and is no command line: the MCP
 * server reads no flag but --help and runs no module once — an AI agent's
 * client starts it, and it serves the scripts to that agent as tools. Its
 * guide, docs/mcp.md, is pinned by docs/mcp.docs.test.ts; the README links it.
 */
const NOT_A_COMMAND_LINE = new Set(['sandforge-mcp']);

/** The command-line scripts, as `sandforge-<name>`. */
const scripts = () =>
  readdirSync(join(repoRoot, ...CLI_DIR))
    .filter((file) => /^sandforge-[a-z]+\.ts$/.test(file))
    .map((file) => file.replace(/\.ts$/, ''))
    .filter((script) => !NOT_A_COMMAND_LINE.has(script))
    .sort();

/** The files a script's HELP is in, other than its own: the clone's sits with the reading of its command line. */
const HELP_FILES = { 'sandforge-clone': ['clone', 'args.ts'] };

/** The source that holds a script's HELP text. */
const helpSourceOf = (script) => read(...CLI_DIR, ...(HELP_FILES[script] ?? [`${script}.ts`]));

/** Every `--flag` a script's HELP text names. */
function helpFlags(script) {
  const source = helpSourceOf(script);
  const help = /const HELP = `([\s\S]*?)`;/.exec(source)?.[1];
  assert.ok(help, `${script}.ts has no HELP text — re-point this gate`);
  const flags = new Set([...help.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((m) => m[0]));
  // The checkpoint's lines are one helper's, put in the HELP by a call: the
  // regex above sees the call and none of the flags it prints.
  if (help.includes('${checkpointFirstHelp(')) {
    const lines = /export function checkpointFirstHelp[\s\S]*?\n}\n/.exec(
      read(...CLI_DIR, 'beforeRunCheckpoint.ts'),
    )?.[0];
    assert.ok(lines, 'beforeRunCheckpoint.ts has no checkpointFirstHelp — re-point this gate');
    for (const [flag] of lines.matchAll(/(?<=' {2})--[a-z][a-z-]*|(?<=` {2})--[a-z][a-z-]*/g)) {
      flags.add(flag);
    }
  }
  // So are the DataOps scripts' flags of the org's automation.
  if (help.includes('${dataOpsAutomationHelp(')) {
    const lines = /export function dataOpsAutomationHelp[\s\S]*?\n}\n/.exec(
      read(...CLI_DIR, 'dataOpsAutomationCli.ts'),
    )?.[0];
    assert.ok(lines, 'dataOpsAutomationCli.ts has no dataOpsAutomationHelp — re-point this gate');
    for (const [flag] of lines.matchAll(/(?<=` {2})--[a-z][a-z-]*|(?<=\n {2})--[a-z][a-z-]*/g)) {
      flags.add(flag);
    }
  }
  // So is the flag that accepts objects whose classification is not read.
  if (help.includes('${ACCEPT_UNREAD_CLASSIFICATION_HELP}')) {
    flags.add('--accept-unread-classification');
  }
  // And the folders whose maskings are told of the values given back.
  if (help.includes('${maskingHelp(')) flags.add('--masking-store');
  return flags;
}

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
];

test('both READMEs link the command-line scripts and say what they run on', () => {
  const count = NUMBER_WORDS[scripts().length];
  assert.ok(count, 'more scripts than this gate can spell — extend NUMBER_WORDS');
  const root = readJson('package.json');
  const node = /\d+/.exec(root.engines.node)[0];
  const pnpm = /^pnpm@(\d+)\./.exec(root.packageManager)[1];
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const docs = section(text, '## Documentation');
    const cli = docs.split('\n').find((line) => line.includes('ci-examples/README.md'));
    assert.ok(cli, `${relPath}: the Documentation table does not link the command-line scripts`);
    assert.ok(cli.toLowerCase().includes(`${count} scripts`), `${relPath}: say how many scripts`);
    // The SFDMU answer counts them too, and said thirteen once a fourteenth shipped.
    const counted = [...text.matchAll(/\b([a-z]+) \[command-line scripts\]/gi)].map((m) =>
      m[1].toLowerCase(),
    );
    assert.ok(counted.length > 0, `${relPath}: no answer counts the command-line scripts`);
    assert.deepEqual(
      counted.filter((word) => NUMBER_WORDS.includes(word) && word !== count),
      [],
      `${relPath}: a sentence counts the scripts otherwise than the ${count} there are`,
    );
    // npx and the sf plugin run them for a reader of the listing. A checkout
    // serves who works on SandForge, and its pnpm is no requirement here.
    const requirements = section(text, '## Requirements');
    assert.match(requirements, /npx sandforge --help/, `${relPath}: npx is not the way given`);
    assert.doesNotMatch(requirements, /pnpm/, `${relPath}: a reader is asked for pnpm`);
  }
  const source = section(read('README.md'), '### From Source');
  assert.match(source, new RegExp(`Node\\.js ${node} and pnpm ${pnpm}`));
  assert.match(source, /\npnpm install\n/);
  assert.ok(
    read('ci-examples', 'README.md').includes(`What runs headless is ${count} TypeScript scripts`),
    'ci-examples/README.md counts the scripts otherwise',
  );
});

/**
 * Getting Started called the clone and the cleanup "two TypeScript scripts",
 * the rest "the eight other scripts", and its last line sent readers to "the
 * ten scripts", while `packages/extension/cli` held sixteen beside the MCP
 * server and the README said sixteen. No gate read the guide's counts. A count
 * of the guide, or of the two pages it sends readers to, is the folder's.
 */
test('Getting Started counts the command-line scripts as packages/extension/cli holds them', () => {
  const total = scripts().length;
  const count = NUMBER_WORDS[total];
  assert.ok(count, 'more scripts than this gate can spell — extend NUMBER_WORDS');
  const COUNTED = /\b([A-Za-z]+|\d+)(?: other)?(?: TypeScript| command-line| headless)? scripts\b/g;
  for (const page of ['getting-started.md', 'launcher-and-home.md', 'connecting-orgs.md']) {
    const counted = [...read('docs', page).matchAll(COUNTED)]
      .map((m) => m[1].toLowerCase())
      .filter((word) => NUMBER_WORDS.includes(word) || /^\d+$/.test(word));
    assert.deepEqual(
      counted.filter((word) => word !== count && word !== String(total)),
      [],
      `docs/${page} counts the scripts otherwise than the ${count} there are`,
    );
  }
  assert.match(
    read('docs', 'getting-started.md'),
    new RegExp(`\\b${count} command-line scripts\\b`),
    'Getting Started does not say how many command-line scripts there are',
  );
});

/**
 * The Forge quickstart and its reference sent readers to "the eight other
 * scripts", and the quickstart named eight, while fourteen stood beside the
 * clone and the cleanup. A count of the others goes stale with each script
 * added: a guide names where they are, not how many.
 */
test('no guide counts the other scripts', () => {
  const pages = guides();
  assert.ok(pages.includes('docs/forge-quickstart.md'), 'the walk misses the Forge quickstart');
  const OTHERS = /\b([A-Za-z]+|\d+) other (?:TypeScript |command-line |headless )?scripts\b/gi;
  const offenders = pages.flatMap((page) =>
    [...read(...page.split('/')).matchAll(OTHERS)]
      .filter((m) => NUMBER_WORDS.includes(m[1].toLowerCase()) || /^\d+$/.test(m[1]))
      .map((m) => `${page}: ${m[0]}`),
  );
  assert.deepEqual(offenders, [], `counts of the other scripts:\n  ${offenders.join('\n  ')}`);
});

test('each script row of ci-examples names every flag its --help lists, and no other', () => {
  const table = read('ci-examples', 'README.md');
  const offenders = [];
  for (const script of scripts()) {
    const line = table
      .split('\n')
      .find((l) => l.startsWith(`| \`packages/extension/cli/${script}.ts\``));
    if (!line) {
      offenders.push(`${script}: no row`);
      continue;
    }
    const documented = new Set([...line.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((m) => m[0]));
    const help = helpFlags(script);
    help.delete('--help');
    for (const flag of help)
      if (!documented.has(flag)) offenders.push(`${script}: ${flag} missing`);
    for (const flag of documented)
      if (!help.has(flag)) offenders.push(`${script}: ${flag} unknown`);
  }
  assert.deepEqual(
    offenders,
    [],
    `the script table and the scripts' help disagree:\n  ${offenders.join('\n  ')}`,
  );
});

/**
 * Compare's and Monitor's help said `npx tsx`, the other eight and the
 * command-line page `pnpm exec tsx`: `npx` may fetch a tsx of its own where
 * the checkout has one installed, and a reader comparing two helps read two
 * ways of running them.
 */
test('the gate of the script rows reads the checkpoint flags a helper prints', () => {
  for (const script of ['sandforge-clone', 'sandforge-frozen']) {
    const help = helpFlags(script);
    for (const flag of ['--checkpoint-first', '--checkpoint-keep-days']) {
      assert.ok(help.has(flag), `${script}: ${flag} not read`);
    }
    assert.ok(help.has('--checkpoint-exclude-object'), `${script}: the exclusion not read`);
  }
});

test('every script’s help runs it the way ci-examples says every script is run', () => {
  const said = /is invoked as `(.+?) packages\/extension\/cli\/sandforge-<name>\.ts \.\.\.`/.exec(
    read('ci-examples', 'README.md'),
  )?.[1];
  assert.equal(said, 'pnpm exec tsx', 'ci-examples no longer says how a script is run');
  const offenders = [];
  for (const script of scripts()) {
    const help = /const HELP = `([\s\S]*?)`;/.exec(helpSourceOf(script))?.[1] ?? '';
    const runs = help.split('\n').filter((line) => line.includes(`cli/${script}.ts`));
    if (runs.length === 0) offenders.push(`${script}: no usage line`);
    for (const line of runs) {
      if (!line.trimStart().startsWith(`${said} packages/extension/cli/${script}.ts`))
        offenders.push(`${script}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `help run otherwise:\n  ${offenders.join('\n  ')}`);
});

test("ci-examples names every refusal of a real clone before it writes, the emails' included", () => {
  assert.match(
    helpSourceOf('sandforge-clone'),
    /writes nothing past them/,
    'the clone no longer refuses past the emails the target has left — re-read this rule',
  );
  const refusals = read('ci-examples', 'README.md')
    .split('\n\n')
    .find((p) => p.startsWith('A dry run says what fires and goes on.'));
  assert.ok(refusals, 'the paragraph of the clone refusals moved — re-point this gate');
  assert.match(refusals, /10 000 records/);
  assert.match(refusals, /data storage/);
  assert.match(refusals, /more emails than it has left today/);
});

/**
 * `sf org display --verbose --json` prints the auth URL as "[REDACTED] Use 'sf
 * org auth show-sfdx-auth-url' to view": the secret the guide had users store
 * was that sentence. The repository's own canary logs in with a JWT.
 */
test('the CI guide gets an auth URL from the command that prints it, and documents the JWT login', () => {
  const guide = read('ci-examples', 'README.md');
  const setup = section(guide, '### 1. Configure credentials');
  assert.match(setup, /sf org auth show-sfdx-auth-url --target-org <alias> --json/);
  assert.match(setup, /result\.sfdxAuthUrl/);
  assert.doesNotMatch(setup, /obtained via `sf org display/);
  assert.match(setup, /sf org login jwt --client-id/);
  assert.match(setup, /https:\/\/test\.salesforce\.com/);
  assert.match(
    read('.github', 'workflows', 'canary.yml'),
    /sf org login jwt/,
    'the canary no longer logs in with a JWT — re-read the guide',
  );
});

// ── DataOps backs up what an anonymization overwrites ─────────────────────

/** The DataOps guide every README row links, its lines joined as they read. */
const DATAOPS_GUIDE = () => read('docs', 'modules', 'dataops.md').replace(/\s+/g, ' ');

test('both READMEs sell the DataOps snapshot as what it is, or leave it to the guide that does', () => {
  assert.match(
    read(...WEBVIEW_SRC, 'pages', 'DataOps', 'BackupCreate.tsx'),
    /the objects it reads follow the templates/,
    'Create backup may pick its objects now — re-read the DataOps rows',
  );
  // The row of twenty words names no snapshot; the guide it links says what
  // one holds.
  assert.ok(
    DATAOPS_GUIDE().includes(
      '**Create backup**, beside the template on the Masking tab, takes a copy of the objects a masking run writes over.',
    ),
    'the DataOps guide no longer says what a backup holds',
  );
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const dataops = text.split('\n').find((line) => line.startsWith('| **DataOps**'));
    assert.ok(dataops, `${relPath}: the DataOps row is gone`);
    assert.match(dataops, /docs\/modules\/dataops\.md\)/, `${relPath}: the row links no guide`);
    assert.doesNotMatch(dataops, /\|\s*Backup and restore/, `${relPath}: no backup of any object`);
    // A row that names the snapshot again says what it holds.
    if (/\b(?:backup|snapshot|restore)/i.test(dataops)) {
      assert.match(dataops, /anonymization writes over/, relPath);
    }
    // The screenshot gallery left the README with 1.83.0; a caption put back
    // must still say what the snapshot is.
    const caption = text.split('\n').find((line) => line.includes('screenshots/dataops.png'));
    if (caption !== undefined) {
      assert.doesNotMatch(caption, /backup history/i);
      assert.match(caption, /anonymization templates mask/);
    }
  }
});

/**
 * Masking reads how the org classifies its fields in Setup, offers to delete
 * the field history of what it masks, and verifies afterwards what the org
 * still holds. The row of twenty words keeps the last, as the panel offers
 * it: a button, never a check said done. The guide it links says the three:
 * a page that outlives one of them sells a gesture no screen shows.
 */
test('both READMEs offer to verify a masking as the panel does, and the DataOps guide says what it reaches and deletes', () => {
  assert.match(
    label('dataops.automatic.unread'),
    /where the org classifies a field/,
    'the automatic template no longer reads the classification — re-read the DataOps rows',
  );
  assert.match(
    label('dataops.history.purge'),
    /delete the field history of what this run masks/,
    'Masking no longer deletes the field history — re-read the DataOps rows',
  );
  assert.match(
    label('maskingVerify.verdict.clean'),
    /No value left/,
    'Verify the masking no longer says no value is left — re-read the DataOps rows',
  );
  assert.equal(
    label('maskingVerify.button'),
    'Verify the masking',
    'the verification is no longer a button of its own — re-read the DataOps rows',
  );
  for (const relPath of READMES) {
    const dataops = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith('| **DataOps**'));
    assert.ok(dataops, `${relPath}: the DataOps row is gone`);
    assert.match(dataops, /\| Masking you can verify afterwards, /, relPath);
    assert.doesNotMatch(
      dataops,
      /\b(?:checked|verified) afterwards/,
      `${relPath}: a verification said done, where the panel offers a button`,
    );
  }
  const guide = DATAOPS_GUIDE();
  for (const said of [
    'and those the org classifies in Setup, whatever their names',
    `**${label('dataops.history.purge')}**`,
    `**${label('maskingVerify.button')}** looks afterwards at what the org holds`,
    '**The verdict**: no value left',
  ]) {
    assert.ok(guide.includes(said), `the DataOps guide no longer says: ${said}`);
  }
});

// ── the orgs a description names ──────────────────────────────────────────

// The words the listing is searched by, its keywords among them, are held in
// `marketplace-claims.test.mjs`.
test('the listing names a scratch org and a Developer Edition in its description, in six languages', () => {
  const SCRATCH = {
    en: /scratch org/,
    fr: /scratch org/,
    de: /Scratch-Org/,
    es: /scratch org/,
    ja: /スクラッチ組織/,
    'pt-br': /scratch org/,
  };
  for (const [locale, text] of Object.entries(
    resolveNls(readJson(...EXT, 'package.json').description),
  )) {
    assert.ok(SCRATCH[locale], `${locale}: no rule written for this locale`);
    assert.match(text, SCRATCH[locale], `${locale}: the description names no scratch org`);
    assert.match(
      text,
      /Developer Edition/,
      `${locale}: the description names no Developer Edition`,
    );
  }
});

// ── a quickstart, not a specification ─────────────────────────────────────

/**
 * The Forge "60-second" quickstart ran to 434 lines, one bullet of 2,390
 * characters on currency conversion, another of 3,332 on the clone's JSON
 * summary. What a run reads, writes and keeps lives in the reference it links.
 */
const LONGEST_QUICKSTART_LINE = 800;

test('the Forge quickstart stays a quickstart, its reference in a page of its own', () => {
  const quickstart = read('docs', 'forge-quickstart.md');
  const long = quickstart
    .split('\n')
    .filter((line) => !line.startsWith('|') && line.length > LONGEST_QUICKSTART_LINE)
    .map((line) => `${line.length}: ${line.slice(0, 80)}`);
  assert.deepEqual(long, [], `prose a newcomer has to wade through:\n  ${long.join('\n  ')}`);
  assert.ok(quickstart.split('\n').length < 250, 'the quickstart has grown back into a reference');
  assert.ok(
    quickstart.includes('](forge-reference.md)'),
    'the quickstart does not link its reference',
  );
  assert.ok(quickstart.includes(`"${label('auth.sfdxImport')}"`), 'the import, as labelled');
});

/**
 * Both READMEs said the launcher and Home add the server to GitHub Copilot,
 * with no condition. In a window open on WSL, SSH, a container or a codespace
 * the extension gives its views no link to build that button on, and it is
 * not there.
 */
test('the READMEs say where the button for GitHub Copilot is not offered, and the way there', () => {
  // Positive control: a remote window is given no scheme for that link.
  assert.match(
    read(...EXT_SRC, 'providers', 'webviewHtml.ts'),
    /return env\.remoteName === undefined \? env\.uriScheme : undefined;/,
    'installSchemeOf moved: re-point this gate',
  );
  for (const readme of READMES) {
    const said = section(read(readme), '## From an AI agent');
    assert.match(said, /GitHub Copilot/, readme);
    assert.match(
      said,
      /In a window open on WSL, SSH, a container or a codespace, Copilot's button is missing: add the server with \*\*MCP: Open Remote User Configuration\*\*/,
      `${readme}: only Copilot's button is missing there, the line for Claude Code is not`,
    );
  }
});

// ── the labels the guides name ────────────────────────────────────────────

/** The guides a reader follows step by step, the archive of withdrawn pages left out. */
function guides() {
  const pages = ['README.md', 'ci-examples/README.md'];
  const walk = (dir) => {
    for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'archive') walk(rel);
      } else if (entry.name.endsWith('.md')) {
        pages.push(rel);
      }
    }
  };
  walk('docs');
  walk('packages/extension/walkthrough');
  return pages;
}

/**
 * Getting Started, the FAQ and the Forge quickstart told readers to click
 * "SFDX Import" in the "Org Manager": the button reads Import from SF CLI, on
 * a page called Organizations, and no screen shows either old name.
 */
test('the guides name the Salesforce CLI import and the Organizations page as the panel labels them', () => {
  const retired = /SFDX Import|Org Manager/;
  const pages = guides();
  assert.ok(pages.length > 20, 'the walk reads too few guides to prove anything');
  const offenders = [];
  for (const page of pages) {
    read(...page.split('/'))
      .split('\n')
      .forEach((line, i) => {
        if (retired.test(line)) offenders.push(`${page}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
  }
  assert.deepEqual(offenders, [], `labels no screen shows:\n  ${offenders.join('\n  ')}`);
  // Getting Started names the launcher's card, whose import counts the orgs
  // on its button; the page's own button is named where its steps are.
  for (const page of ['docs/connecting-orgs.md', 'docs/faq.md']) {
    assert.ok(
      read(...page.split('/')).includes(`**${label('auth.sfdxImport')}**`),
      `${page} does not name the import as the page labels it`,
    );
  }
  // The steps on the page itself moved out of the guide, to the page on connecting orgs.
  assert.ok(read('docs', 'connecting-orgs.md').includes(`The ${label('org.title')} page`));
  assert.ok(read('docs', 'getting-started.md').includes(`the ${label('org.title')} page`));
});

/**
 * A pipeline's Staging refusal and an emptying's refusal sent people to
 * "Org Manager" for the Staging mark, a page no screen shows by that name.
 * Comments may still say it; a line the extension or the command line prints
 * may not.
 */
test('no message the extension or the command line prints names the retired Org Manager', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'dist') walk(path);
      } else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        read(...path.split('/'))
          .split('\n')
          .forEach((line, i) => {
            const code = line.trim();
            if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
            if (/Org Manager/.test(code)) offenders.push(`${path}:${i + 1}: ${code.slice(0, 100)}`);
          });
      }
    }
  };
  walk('packages/extension/src');
  walk('packages/extension/cli');
  assert.deepEqual(
    offenders,
    [],
    `messages that name a page no screen shows:\n  ${offenders.join('\n  ')}`,
  );
});

/**
 * Getting Started and the Seed guide still pointed at Minimal Demo as the
 * template marked Start here, after CRM Starter took its place at the head of
 * the gallery.
 */
test('every guide that says Start here names the template the gallery marks', () => {
  const template = firstTemplate();
  const mark = `_${label('seed.gallery.recommended')}_`;
  const others = Object.values(en().seed.templates)
    .map((entry) => entry?.name)
    .filter((name) => typeof name === 'string' && name !== template);
  assert.ok(others.length >= 4, 'the other template names are not read — re-point this gate');
  const offenders = [];
  let marks = 0;
  for (const page of guides()) {
    const text = read(...page.split('/'));
    for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) {
      marks += 1;
      const before = text.slice(Math.max(0, at - 60), at);
      if (!before.includes(`**${template}**`) || others.some((name) => before.includes(name))) {
        offenders.push(`${page}: …${before.replace(/\n/g, ' ')}${mark}`);
      }
    }
  }
  assert.ok(marks >= 4, `only ${marks} guides say ${mark}`);
  assert.deepEqual(offenders, [], `these mark another template:\n  ${offenders.join('\n  ')}`);
});
