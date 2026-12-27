/**
 * Gate: the `sandforge` npm package builds, holds what it should and nothing
 * else, and runs.
 *
 * The package is the scripts of `packages/extension/cli/` bundled, run by
 * people who have no checkout and often an older Node than the repository's.
 * Its tests are the checks `node scripts/npm-package.mjs check` runs before a
 * publish, on a package this file builds in a folder of its own: the
 * manifest, the files npm packs, no source map and no path of this machine,
 * no client name, each command's help by both its names, a refused flag on 2,
 * the MCP server's handshake and a tool call that starts a packaged script,
 * and the refusal of a Node older than the package's floor. A test that only
 * read the sources would pass on a package that cannot start.
 *
 * The same package is a plugin of the Salesforce CLI: where an sf is found,
 * the package is installed into a world of its own (its home, its sf folders
 * in a scratch folder, never the machine's) and run through it, as
 * `node scripts/npm-package.mjs check-sf` does; with no sf, those tests say
 * so and are skipped.
 *
 * SANDFORGE_BIN_NODE=<node> runs the package under another Node than this one.
 * SANDFORGE_SF=<sf> names the sf to check the plugin with (the PATH's by default).
 *
 * Run: node --test scripts/npm-package.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CHECKS,
  NODE_FLOOR,
  REDIRECT_CHECKS,
  REDIRECT_EXIT,
  SF_CHECKS,
  build,
  buildRedirects,
  manifest,
  nodeVersionOf,
  packageVersion,
  redirectMessage,
  runBin,
  scratchFolder,
  sfOnPath,
  sfWorld,
  tarballUrl,
  toolNames,
} from './npm-package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.env.SANDFORGE_BIN_NODE ?? process.execPath;

let folder;
let built;
let redirects;
/** The sf the plugin is checked with, or null: none on this machine. */
const sf = process.env.SANDFORGE_SF ?? sfOnPath();
let world;

before(async () => {
  folder = scratchFolder();
  built = await build(join(folder, 'package'));
  redirects = buildRedirects(join(folder, 'redirects'));
  if (sf !== null) world = sfWorld(built.out, node, sf);
});

after(() => {
  world?.dispose();
  rmSync(folder, { recursive: true, force: true });
});

test(`the package runs under the Node it is checked with (${nodeVersionOf(node)})`, () => {
  const [major, minor] = nodeVersionOf(node).split('.').map(Number);
  const [floorMajor, floorMinor] = NODE_FLOOR.split('.').map(Number);
  assert.ok(
    major > floorMajor || (major === floorMajor && minor >= floorMinor),
    `Node ${nodeVersionOf(node)} is older than the package's floor, ${NODE_FLOOR}`,
  );
});

for (const check of CHECKS) {
  test(check.name, async () => {
    await check.run({ out: built.out, node, requireNames: false });
  });
}

for (const check of SF_CHECKS) {
  test(`as an sf plugin: ${check.name}`, async (t) => {
    if (world === undefined) {
      t.skip('no sf: neither SANDFORGE_SF nor an sf on the PATH');
      return;
    }
    if (check.localOnly && process.env.CI === 'true') {
      t.skip('a CI runner has no sf of its own to keep');
      return;
    }
    await check.run({ out: built.out, node, world });
  });
}

test('sf is given the tarball by an address it reads as one on every system, never as the name of a package', () => {
  assert.equal(tarballUrl('/tmp/x/sandforge-1.2.3.tgz'), 'file:/tmp/x/sandforge-1.2.3.tgz');
  assert.equal(
    tarballUrl('C:\\Users\\me\\Temp\\sandforge-1.2.3.tgz'),
    'file:C:/Users/me/Temp/sandforge-1.2.3.tgz',
  );
});

for (const check of REDIRECT_CHECKS) {
  test(`the redirects: ${check.name}`, async () => {
    await check.run({ out: redirects.out, node, requireNames: false });
  });
}

test('the package is listed as an sf plugin on npm, and opens on what it does for whoever reads it', () => {
  const { keywords, description } = manifest(packageVersion());
  // How npmjs.com and its search list the plugins of the Salesforce CLI.
  for (const word of ['sf-plugin', 'sfdx-plugin']) {
    assert.ok(keywords.includes(word), `the keywords miss "${word}"`);
  }
  assert.equal(new Set(keywords).size, keywords.length, 'a keyword is given twice');
  // A list of packages shows the first words alone: the verbs, before any name.
  assert.match(description.slice(0, 50), /^Fill, clone, mask and rewind data in Salesforce/);
});

test('the package names the MCP server its server.json lists, and carries the guide for agents', () => {
  const server = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'server.json'), 'utf8'));
  const published = manifest(packageVersion());
  // The registry takes a package for the server whose name its manifest gives.
  assert.equal(published.mcpName, server.name);
  // A GitHub sign-in publishes under the namespace of the repository's owner.
  const owner = /github\.com\/([^/]+)\//.exec(published.repository.url)?.[1];
  assert.equal(server.name, `io.github.${owner}/sandforge`);
  assert.ok(server.description.length <= 100, 'the registry takes 100 characters at most');
  // Its version is the build's, written into the one in the package's folder.
  assert.equal(server.version, undefined);
  assert.deepEqual(
    server.packages.map((each) => [each.registryType, each.identifier, each.version]),
    [['npm', 'sandforge', undefined]],
  );
  assert.ok(published.files.includes('AGENTS.md'), 'npm would leave the guide out');
});

test('the server.json the build writes holds the version of the package, its server started by mcp', () => {
  const server = JSON.parse(readFileSync(join(built.out, 'server.json'), 'utf8'));
  const version = packageVersion();
  assert.equal(server.version, version);
  assert.deepEqual(server.packages, [
    {
      ...JSON.parse(readFileSync(join(root, 'packages', 'cli', 'server.json'), 'utf8')).packages[0],
      version,
    },
  ]);
  assert.deepEqual(server.packages[0].packageArguments, [{ type: 'positional', value: 'mcp' }]);
  // The variables it names are those the server reads.
  const read = ['mcpWriteOrgs.ts', 'mcpPersonApproves.ts']
    .map((file) => readFileSync(join(root, 'packages', 'extension', 'cli', file), 'utf8'))
    .join('\n');
  for (const { name } of server.packages[0].environmentVariables) {
    assert.match(read, new RegExp(`'${name}'`), `${name} is no variable the server reads`);
  }
});

test('each old name says the command that runs now, in the words a reader types, and runs nothing', () => {
  assert.deepEqual(
    redirects.packages.map((each) => each.tool),
    toolNames(),
  );
  assert.equal(REDIRECT_EXIT, 2);
  assert.equal(
    redirectMessage('checkpoint'),
    'sandforge-checkpoint is now `npx sandforge checkpoint`. Nothing was run.\n',
  );
  for (const { tool, folder: at } of redirects.packages) {
    const bin = readFileSync(join(at, 'bin.mjs'), 'utf8');
    // It hands the line on to nothing: no import, no child process, no require.
    assert.doesNotMatch(
      bin,
      /\b(?:import|require|spawn|exec)\b/,
      `sandforge-${tool} runs something`,
    );
    const readme = readFileSync(join(at, 'README.md'), 'utf8');
    assert.equal(
      readme.trim().split('\n').length,
      1,
      `sandforge-${tool}'s README is more than a line`,
    );
    // The addresses it links, each read whole, its sentence's full stop left out.
    const addresses = [...readme.matchAll(/https:\/\/[^\s)]+/g)].map(([address]) =>
      address.replace(/\.$/, ''),
    );
    assert.ok(
      readme.includes(`npx sandforge ${tool}`) &&
        addresses.some((address) => address === 'https://github.com/StephaneBerthoz/sandforge'),
      `sandforge-${tool}'s README names neither the package's command nor the repository`,
    );
  }
});

test('sandforge users is the sixteenth command: an alias of its own, an sf command made from TOOLS, and a redirect', () => {
  // 1.82.0 adds users to the fifteen of 1.81.0, and 1.87.0 audit, the
  // seventeenth: every list below is made from the scripts of cli/ and the
  // dispatcher's TOOLS, none written by hand.
  const tools = toolNames();
  assert.equal(tools.length, 17, `the commands: ${tools.join(', ')}`);
  assert.ok(tools.includes('users'), 'positive control: 1.82.0 has sandforge users');

  const published = JSON.parse(readFileSync(join(built.out, 'package.json'), 'utf8'));
  assert.deepEqual(
    Object.keys(published.bin).sort(),
    ['sandforge', ...tools.map((tool) => `sandforge-${tool}`)].sort(),
  );
  assert.equal(published.bin['sandforge-users'], 'bin/sandforge-users.mjs');

  const commands = Object.keys(
    JSON.parse(readFileSync(join(built.out, 'oclif.manifest.json'), 'utf8')).commands,
  );
  const ofTools = commands.filter((id) => id !== 'sandforge' && id !== 'sandforge:hardis-commands');
  assert.equal(ofTools.length, 17);
  assert.deepEqual(ofTools.sort(), tools.map((tool) => `sandforge:${tool}`).sort());

  const redirect = redirects.packages.find((each) => each.tool === 'users');
  assert.ok(redirect, 'no redirect keeps sandforge-users');
  const kept = JSON.parse(readFileSync(join(redirect.folder, 'package.json'), 'utf8'));
  assert.equal(kept.name, 'sandforge-users');
  assert.deepEqual(kept.bin, { 'sandforge-users': 'bin.mjs' });
  assert.equal(
    redirectMessage('users'),
    'sandforge-users is now `npx sandforge users`. Nothing was run.\n',
  );
  assert.equal(redirects.packages.length, 17);
});

test('the redirects move with the version of the package, which bump-version.sh moves', () => {
  for (const { folder: at } of redirects.packages) {
    assert.equal(
      JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')).version,
      packageVersion(),
    );
  }
  const other = join(folder, 'other-redirects');
  mkdirSync(join(other, 'notes'), { recursive: true });
  assert.throws(() => buildRedirects(other), /holds notes: no build of the redirects writes these/);
});

test('the third-party notices name every package the bundle holds', () => {
  // The license texts are fenced: a heading of their own (BlueOak's "## No
  // Liability") is not a package.
  const notices = readFileSync(join(built.out, 'THIRD-PARTY-NOTICES.md'), 'utf8').replace(
    /^````\n[\s\S]*?\n````$/gm,
    '',
  );
  const named = new Set([...notices.matchAll(/^## (\S+) \S+$/gm)].map((match) => match[1]));
  assert.deepEqual([...named].sort(), built.bundled);
  // jsforce and zod are the two the scripts cannot run without.
  assert.ok(named.has('jsforce') && named.has('zod'), 'the bundle no longer holds jsforce and zod');
});

test('the version of the package moves with the extension, and the build refuses a gap', () => {
  assert.equal(
    packageVersion(),
    JSON.parse(readFileSync(join(root, 'packages', 'extension', 'package.json'), 'utf8')).version,
  );
  const bump = readFileSync(join(root, 'scripts', 'bump-version.sh'), 'utf8');
  const manifests = bump.match(/^for PKG in (.+); do$/m)?.[1]?.split(/\s+/) ?? [];
  assert.ok(
    manifests.includes('packages/cli/package.json'),
    'bump-version.sh leaves the package behind',
  );

  const gap = join(folder, 'gap');
  mkdirSync(gap);
  writeFileSync(join(gap, 'cli.json'), JSON.stringify({ version: '1.0.0' }));
  writeFileSync(join(gap, 'extension.json'), JSON.stringify({ version: '1.0.1' }));
  assert.throws(
    () => packageVersion(join(gap, 'cli.json'), join(gap, 'extension.json')),
    /packages\/cli\/package\.json is at 1\.0\.0 and the extension at 1\.0\.1/,
  );
});

test('the build empties no folder that holds something other than a build of the package', async () => {
  const other = join(folder, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'notes.txt'), 'kept');
  await assert.rejects(
    () => build(other),
    /holds notes\.txt: no build of the sandforge package writes these/,
  );
  assert.equal(readFileSync(join(other, 'notes.txt'), 'utf8'), 'kept');
});

/** The legs the publishing workflow checks the package on: each its system, its Node and its sf. */
function publishLegs(workflow) {
  return [
    ...workflow.matchAll(/^\s+- \{ os: ([\w-]+), bin-node: '([^']+)', sf: '([^']+)' \}/gm),
  ].map(([, os, binNode, sfVersion]) => ({ os, binNode, sfVersion }));
}

test('the publish workflow checks the package on its Node floor, and publishes with no token', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  const legs = publishLegs(workflow);
  assert.ok(legs.length > 0, 'the workflow has no bin-node legs');
  const nodes = legs.map((leg) => leg.binNode);
  const [floorMajor, floorMinor] = NODE_FLOOR.split('.');
  assert.ok(
    nodes.includes(`${floorMajor}.${floorMinor}`),
    `the matrix does not run the package on its floor, ${floorMajor}.${floorMinor}: ${nodes.join(', ')}`,
  );
  assert.ok(nodes.includes('22'), 'the matrix does not run the package on Node 22');
  // Trusted publishing: an OIDC token of the run, no npm token anywhere.
  assert.match(workflow, /^ {6}id-token: write$/m);
  assert.doesNotMatch(workflow, /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./);
  assert.match(workflow, /npm publish packages\/cli\/dist --provenance --access public/);
  assert.match(workflow, /node scripts\/npm-package\.mjs check packages\/cli\/dist/);
  // The old names, checked on each Node, published after sandforge, the same way.
  assert.match(workflow, /node scripts\/npm-package\.mjs check-redirects/);
  const publishes = workflow.indexOf('npm publish packages/cli/dist ');
  const redirected = workflow.indexOf('npm publish "$folder" --provenance --access public');
  assert.ok(
    publishes !== -1 && redirected > publishes,
    'the redirects are not published after sandforge',
  );
});

/**
 * What a step of the publishing workflow does with npm as `npm` answers here:
 * its script, run as GitHub runs it, in a folder that holds the package, its
 * entry for the registry and three redirects at 1.2.3. `commands` stand in for
 * others the step runs, each a bash script.
 */
function publishStep(t, name, npm, commands = {}) {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  const [, step] = workflow.split(`- name: ${name}\n`);
  assert.ok(step, `npm-publish.yml has no step called ${name}`);
  const block = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(step.split('\n      - ')[0]);
  assert.ok(block, `the step ${name} runs no script`);

  const at = mkdtempSync(join(folder, 'publish-step-'));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  mkdirSync(join(at, 'packages', 'cli', 'dist'), { recursive: true });
  writeFileSync(join(at, 'packages', 'cli', 'dist', 'package.json'), '{"version":"1.2.3"}');
  writeFileSync(
    join(at, 'packages', 'cli', 'dist', 'server.json'),
    '{"version":"1.2.3","packages":[{"identifier":"sandforge","version":"1.2.3"}]}',
  );
  for (const tool of ['one', 'two', 'three']) {
    mkdirSync(join(at, 'dist', 'npm-redirects', `sandforge-${tool}`), { recursive: true });
  }
  mkdirSync(join(at, 'bin'));
  writeFileSync(
    join(at, 'bin', 'npm'),
    `#!/usr/bin/env bash\necho "$*" >> "$NPM_CALLS"\ncase "$*" in\n${npm}\nesac\n`,
    { mode: 0o755 },
  );
  for (const [command, script] of Object.entries(commands)) {
    writeFileSync(join(at, 'bin', command), `#!/usr/bin/env bash\n${script}\n`, { mode: 0o755 });
  }
  writeFileSync(join(at, 'step.sh'), block[1].replace(/^ {10}/gm, ''));
  writeFileSync(join(at, 'calls'), '');
  writeFileSync(join(at, 'output'), '');
  const ran = spawnSync('bash', ['-e', 'step.sh'], {
    cwd: at,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(at, 'bin')}:${process.env.PATH}`,
      NPM_CALLS: join(at, 'calls'),
      GITHUB_OUTPUT: join(at, 'output'),
    },
  });
  const calls = readFileSync(join(at, 'calls'), 'utf8').split('\n');
  return {
    status: ran.status,
    said: ran.stdout + ran.stderr,
    output: readFileSync(join(at, 'output'), 'utf8'),
    calls,
    published: calls
      .filter((call) => call.startsWith('publish '))
      .map((call) => call.split(' ')[1].split('/').at(-1)),
  };
}

/** The steps run on ubuntu; their scripts are played wherever bash is the system's own. */
const noBash = process.platform === 'win32' && 'the steps are bash scripts of an ubuntu runner';
const NOT_THIS_VERSION = `"view "*@1.2.3" version") exit 1 ;;`;

test(
  'a redirect npm refuses stops none of those after it: all are tried, each refused one is named, and the job fails',
  { skip: noBash },
  (t) => {
    const refused = publishStep(
      t,
      'Publish the redirects to npm',
      `${NOT_THIS_VERSION}
"publish dist/npm-redirects/sandforge-one "*) echo "npm error code E404" >&2; exit 1 ;;`,
    );
    assert.deepEqual(refused.published, ['sandforge-one', 'sandforge-three', 'sandforge-two']);
    assert.equal(refused.status, 1, refused.said);
    assert.match(refused.said, /npm error code E404/);
    const [error, ...others] = refused.said.split('\n').filter((line) => /^::error::/.test(line));
    assert.deepEqual(others, [], 'GitHub shows ten errors of a step: one names them all');
    assert.match(error, /1 redirect was not published at 1\.2\.3: sandforge-one\./);
    assert.match(error, /trusted publisher/);
    assert.match(error, /[Rr]e-run/);

    // A registry that does not say whether it holds a name counts among them:
    // not published by this run, and never said to be missing from npm.
    const unread = publishStep(
      t,
      'Publish the redirects to npm',
      `${NOT_THIS_VERSION}
"view sandforge-one name") echo "npm error code E503" >&2; exit 1 ;;
"publish dist/npm-redirects/sandforge-two "*) exit 1 ;;`,
    );
    assert.deepEqual(unread.published, ['sandforge-three', 'sandforge-two']);
    assert.equal(unread.status, 1, unread.said);
    assert.match(unread.said, /npm error code E503/);
    assert.match(
      unread.said,
      /2 redirects were not published at 1\.2\.3: sandforge-one sandforge-two\./,
    );
    assert.doesNotMatch(unread.said, /not on npm/);
  },
);

test(
  'a redirect npm does not hold yet is left to a first publish by hand, and one already at the version is left alone, without failing the job',
  { skip: noBash },
  (t) => {
    const ran = publishStep(
      t,
      'Publish the redirects to npm',
      `"view sandforge-two@1.2.3 version") ;;
${NOT_THIS_VERSION}
"view sandforge-one name") echo "npm error code E404" >&2; exit 1 ;;`,
    );
    assert.equal(ran.status, 0, ran.said);
    assert.deepEqual(ran.published, ['sandforge-three']);
    assert.match(
      ran.said,
      /::warning::sandforge-one is not on npm yet: .*npm publish dist\/npm-redirects\/sandforge-one --access public/,
    );
    assert.match(ran.said, /::notice::sandforge-two 1\.2\.3 is already on npm/);
    assert.doesNotMatch(ran.said, /::error::/);
  },
);

test(
  'the step that publishes sandforge says npm holds it, just published or already there, and says nothing when npm refuses it',
  { skip: noBash },
  (t) => {
    const step = 'Publish to npm';
    const published = publishStep(t, step, NOT_THIS_VERSION);
    assert.equal(published.status, 0, published.said);
    assert.deepEqual(published.published, ['dist']);
    assert.equal(published.output, 'on-npm=true\n');

    const there = publishStep(t, step, '"view sandforge@1.2.3 version") ;;');
    assert.deepEqual(there.published, []);
    assert.equal(there.output, 'on-npm=true\n');

    const refused = publishStep(t, step, `${NOT_THIS_VERSION}\n"publish "*) exit 1 ;;`);
    assert.notEqual(refused.status, 0);
    assert.equal(refused.output, '');
  },
);

test('the publish workflow checks the package as an sf plugin on each leg, with a pinned sf, the oldest one on the Node floor', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  const legs = publishLegs(workflow);
  for (const { binNode, sfVersion } of legs) {
    assert.match(sfVersion, /^\d+\.\d+\.\d+$/, `the leg on Node ${binNode} does not pin its sf`);
  }
  // sf 2.140.6, on oclif 4, runs on Node 18.6 and later, where sf 2.150.5 and
  // later ask for 22: the plugin is proven there on the package's floor.
  const [floorMajor, floorMinor] = NODE_FLOOR.split('.');
  assert.deepEqual(
    legs.find((leg) => leg.binNode === `${floorMajor}.${floorMinor}`)?.sfVersion,
    '2.140.6',
  );
  for (const binNode of ['22', '24']) {
    assert.ok(
      legs.some((leg) => leg.binNode === binNode),
      `no leg runs the plugin on Node ${binNode}`,
    );
  }
  // sf starts a plugin by other ways on Windows, `sf.cmd` and its shell, and
  // reads the address of a tarball otherwise: each system runs the check.
  for (const os of ['ubuntu-latest', 'macos-latest', 'windows-latest']) {
    assert.ok(
      legs.some((leg) => leg.os === os),
      `no leg runs the plugin on ${os}`,
    );
  }
  const job = workflow.slice(workflow.indexOf('\n  bin:'), workflow.indexOf('\n  publish:'));
  const installs = job.indexOf('npm install --global @salesforce/cli@${{ matrix.sf }}');
  const checks = job.indexOf('node scripts/npm-package.mjs check-sf packages/cli/dist');
  assert.match(job, /^ {4}runs-on: \$\{\{ matrix\.os \}\}$/m, 'the bin legs share one system');
  assert.ok(installs !== -1, 'the bin legs do not install the pinned sf');
  assert.ok(checks > installs, 'the bin legs do not check the package as an sf plugin');
  assert.ok(
    job.indexOf('node-version: ${{ matrix.bin-node }}') < installs,
    'sf is installed under the repository’s Node, not the leg’s',
  );
});

/**
 * A clock the step reads with `date` and moves with `sleep`, and npm's page of
 * the version, which answers `before` for `after` seconds, then 200.
 */
const npmServes = ({ after, before }) => ({
  date: 'cat clock 2> /dev/null || echo 0',
  sleep: 'echo "sleep $1" >> "$NPM_CALLS"; echo $(($(date) + $1)) > clock',
  curl: [
    'echo "curl ${*: -1}" >> "$NPM_CALLS"',
    `if [ "$(date)" -ge ${after} ]; then printf 200; exit 0; fi`,
    before,
  ].join('\n'),
});

test(
  'the registry waits for npm to serve the version it accepted, asking every 20 s, and says what is missing after 15 minutes',
  { skip: noBash },
  (t) => {
    const step = 'npm serves this version';
    const page = 'https://registry.npmjs.org/sandforge/1.2.3';
    const waitFor = (npm) => {
      const ran = publishStep(t, step, '', npmServes(npm));
      return {
        ...ran,
        asked: ran.calls.filter((call) => call === `curl ${page}`).length,
        slept: ran.calls.filter((call) => call.startsWith('sleep ')),
      };
    };

    const atOnce = waitFor({ after: 0, before: '' });
    assert.equal(atOnce.status, 0, atOnce.said);
    assert.deepEqual([atOnce.asked, atOnce.slept], [1, []]);

    // Past the 3 min 47 s the publisher waited by itself, with an answer that
    // never came among the refusals.
    const late = waitFor({
      after: 280,
      before: 'if [ "$(date)" -eq 40 ]; then printf 000; exit 28; fi; printf 404',
    });
    assert.equal(late.status, 0, late.said);
    assert.deepEqual([late.asked, late.slept], [15, Array(14).fill('sleep 20')]);
    assert.match(late.said, /npm serves sandforge 1\.2\.3, after 280 s/);
    assert.doesNotMatch(late.said, /::error::/);

    const never = waitFor({ after: 100_000, before: 'printf 404' });
    assert.equal(never.status, 1, never.said);
    assert.equal(never.slept.length * 20, 15 * 60);
    const errors = never.said.split('\n').filter((line) => line.startsWith('::error::'));
    assert.equal(errors.length, 1, never.said);
    assert.match(errors[0], /npm accepted sandforge 1\.2\.3 and still does not serve it/);
    assert.match(errors[0], /15 minutes/);
    assert.match(errors[0], /last answered 404/);
    assert.match(errors[0], /the MCP registry does not list 1\.2\.3/);
    assert.ok(errors[0].includes(page), 'the page to look at is not named');
    assert.match(errors[0], /re-run the failed jobs/);
  },
);

test('the registry job waits before it signs in, and has the time to wait and to publish', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  registry:'));
  const waits = job.indexOf('- name: npm serves this version\n');
  // The sign-in is good for minutes: taken before the wait, it could be spent.
  assert.ok(waits !== -1 && waits < job.indexOf('./mcp-publisher login'), 'signed in first');
  const minutes = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(job)?.[1]);
  assert.ok(minutes >= 15 + 10, `${minutes} minutes: the wait alone may take 15`);
});

test('a run dispatched by hand checks every leg and never publishes: publishing is a tag’s, behind the npm environment', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  assert.match(workflow, /^ {2}workflow_dispatch:\s*$/m, 'the workflow cannot be run by hand');
  assert.doesNotMatch(workflow, /inputs\./, 'a run dispatched by hand can still ask to publish');
  const publish = workflow.slice(workflow.indexOf('\n  publish:'));
  assert.match(
    publish,
    /^ {4}if: \$\{\{ github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\) \}\}$/m,
  );
  assert.match(publish, /^ {4}environment: npm$/m);
  assert.match(publish, /^ {4}needs: bin$/m);
  assert.match(workflow, /^ {2}push:\n {4}tags: \['v\*'\]$/m);
});

test('a release tag lists the server in the MCP registry once npm holds it, by a job of its own that runs no dependency and a pinned, verified publisher', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
  const start = workflow.indexOf('\n  registry:');
  assert.notEqual(start, -1, 'no job lists the server in the MCP registry');
  assert.ok(start > workflow.indexOf('\n  publish:'), 'the registry job comes before npm’s');
  const job = workflow.slice(start);
  // After npm, on the tag only: the registry reads the npm version it names,
  // and a run dispatched by hand publishes nothing.
  assert.match(job, /^ {4}needs: publish$/m);
  assert.match(job, /github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  // It asks for sandforge on npm, and nothing of the redirects: a job that
  // needs a failed one is skipped unless its condition says otherwise.
  assert.match(job, /^ {6}!cancelled\(\) &&$/m);
  assert.match(job, /^ {6}needs\.publish\.outputs\.on-npm == 'true'$/m);
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), start);
  assert.match(publish, /^ {6}on-npm: \$\{\{ steps\.sandforge\.outputs\.on-npm \}\}$/m);
  assert.match(publish, /- name: Publish to npm\n {8}id: sandforge\n/);
  // Out of the environment npm takes its token in: the third party's binary
  // never runs where npm can be published, and a refusal leaves npm's release.
  assert.doesNotMatch(job, /environment:/, 'the publisher runs in the environment of npm');
  assert.match(job, /^ {6}id-token: write$/m);
  assert.doesNotMatch(
    job,
    /pnpm|npm install|npm ci|secrets\./,
    'the registry job installs or reads a secret',
  );
  // The entry alone, at the version of the package, as the build writes it.
  assert.match(job, /node scripts\/npm-package\.mjs server-entry packages\/cli\/dist/);
  // A pinned publisher, verified against the registry's own release workflow.
  const pinned = /^ {6}MCP_PUBLISHER_VERSION: (\S+)$/m.exec(job)?.[1];
  assert.match(pinned ?? '', /^v\d+\.\d+\.\d+$/, 'the publisher is not pinned to a release');
  assert.doesNotMatch(job, /releases\/latest/);
  assert.match(job, /releases\/download\/\$\{MCP_PUBLISHER_VERSION\}/);
  const verified = job.indexOf('cosign verify-blob');
  assert.ok(verified !== -1, 'the publisher is run unverified');
  assert.match(
    job,
    /--certificate-identity "https:\/\/github\.com\/modelcontextprotocol\/registry\/\.github\/workflows\/release\.yml@refs\/tags\/\$\{MCP_PUBLISHER_VERSION\}"/,
  );
  assert.match(job, /--certificate-oidc-issuer "https:\/\/token\.actions\.githubusercontent\.com"/);
  const extracted = job.indexOf('tar xzf');
  const login = job.indexOf('./mcp-publisher login github-oidc');
  const published = job.indexOf('./mcp-publisher publish packages/cli/dist/server.json');
  assert.ok(verified < extracted && extracted < login && login < published, 'out of order');
  // A version already listed ends the job on a notice, and an answer that is
  // neither stops it.
  assert.match(
    job,
    /::notice::\$NAME \$VERSION is already in the MCP registry: nothing to publish/,
  );
  assert.match(job, /404\) echo "listed=false"/);
  assert.match(job, /::error::the MCP registry answered/);
  const steps = job.split('\n      - ').slice(1);
  for (const word of [
    'https://registry.npmjs.org/',
    'cosign-installer',
    'cosign verify-blob',
    'login github-oidc',
    'mcp-publisher publish',
  ]) {
    const step = steps.find((each) => each.includes(word));
    assert.ok(step, `no step runs ${word}`);
    assert.ok(
      step.includes("if: ${{ steps.listed.outputs.listed == 'false' }}"),
      `${word} runs on a version already listed`,
    );
  }
});

test('server-entry writes the entry the build writes, alone, at the version of the package', () => {
  const out = join(folder, 'entry-only');
  const run = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'npm-package.mjs'), 'server-entry', out],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(out), ['server.json']);
  assert.equal(
    readFileSync(join(out, 'server.json'), 'utf8'),
    readFileSync(join(built.out, 'server.json'), 'utf8'),
  );
});

test('the guides give the package first and the checkout second, at the Node the package runs on', () => {
  const read = (...path) => readFileSync(join(root, ...path), 'utf8');
  const sectionOf = (text, heading) => {
    const start = text.indexOf(`\n${heading}\n`);
    assert.notEqual(start, -1, `no "${heading}" section`);
    const end = text.indexOf('\n## ', start + heading.length + 2);
    return text.slice(start, end === -1 ? undefined : end);
  };
  const floor = `Node.js ${NODE_FLOOR.split('.').slice(0, 2).join('.')} or later`;
  const npx = 'claude mcp add sandforge -- npx -y sandforge mcp';
  const checkout =
    'claude mcp add sandforge -- pnpm exec tsx packages/extension/cli/sandforge-mcp.ts';

  const add = sectionOf(read('docs', 'mcp.md'), '## Add it to Claude Code');
  assert.ok(add.includes(floor), `docs/mcp.md does not say the package needs ${floor}`);
  assert.ok(add.includes(npx) && add.includes(checkout), 'docs/mcp.md lost a way to add it');
  assert.ok(add.indexOf(npx) < add.indexOf(checkout), 'docs/mcp.md gives the checkout first');
  // The line the guide gives is the one the packaged server and command print.
  assert.ok(
    runBin(built.out, ['sandforge', 'mcp', '--help'], { node }).stdout.includes(`    ${npx}\n`),
  );
  assert.ok(runBin(built.out, ['sandforge', '--help'], { node }).stdout.includes(`  ${npx}\n`));

  const requirements = sectionOf(read('README.md'), '## Requirements');
  assert.ok(requirements.includes('npx sandforge --help') && requirements.includes(floor));
  const cli = read('ci-examples', 'README.md');
  assert.ok(cli.includes('`npx sandforge <name> ...`') && cli.includes(floor));
  const own = read('packages', 'cli', 'README.md');
  assert.ok(own.includes(floor) && own.includes(npx), 'the package README says otherwise');
});

test('the package README says how to install the sf plugin after npx, what it runs on, what sf records, and every command', async () => {
  const read = (...path) => readFileSync(join(root, ...path), 'utf8');
  const own = read('packages', 'cli', 'README.md');
  const heading = '## As an sf plugin';
  const at = own.indexOf(`\n${heading}\n`);
  assert.notEqual(at, -1, `the package README has no "${heading}" section`);
  const end = own.indexOf('\n## ', at + heading.length + 2);
  const plugin = own.slice(at, end === -1 ? undefined : end);
  const floor = `Node.js ${NODE_FLOOR.split('.').slice(0, 2).join('.')} or later`;
  for (const said of [
    'sf plugins trust allowlist add --name sandforge',
    'sf plugins install sandforge',
    'sf sandforge <command>',
    floor,
    'disable-telemetry',
    'sf plugins uninstall sandforge',
  ]) {
    assert.ok(plugin.includes(said), `the sf plugin section does not say "${said}"`);
  }
  // The menu of sfdx-hardis: each entry the plugin gives it.
  const { HARDIS_MENUS } = await import(pathToFileURL(join(built.out, 'lib', 'sfPlugin.mjs')).href);
  for (const { command } of HARDIS_MENUS.flatMap((menu) => menu.commands)) {
    assert.ok(plugin.includes(`\`${command}\``), `the sf plugin section does not name ${command}`);
  }
  // npx first: it needs nothing installed.
  assert.ok(own.indexOf('npx sandforge') < at, 'the package README gives the plugin before npx');
  const requirements = read('README.md');
  assert.ok(
    requirements.indexOf('npx sandforge --help') <
      requirements.indexOf('sf plugins install sandforge'),
    'the README gives the plugin before npx',
  );
  // The table of the commands names every one.
  for (const tool of toolNames()) {
    assert.match(own, new RegExp(`^\\| \`${tool}\` +\\|`, 'm'), `the table leaves out ${tool}`);
  }
});

test('the packaged clone says how to copy a sample of the whole org, each flag of it, and refuses one alone on 2', () => {
  const help = runBin(built.out, ['sandforge', 'clone', '--help'], { node });
  assert.equal(help.code, 0, help.stderr);
  for (const flag of [
    '--fit share',
    '--fit-within <MB>',
    '--fit-seed <n>',
    '--fit-draw uniform|recent|oldest',
    '--fit-window created|modified:<from>..<to> | created|modified:<n>d',
    '--fit-where <Object>=<WHERE>',
    '--fit-strata <Field>|<Object>.<Field>',
    '--fit-parents all|required',
    '--fit-children <n>|all',
    '--fit-whole <Object>',
    '--fit-floor <n>',
    '--fit-plan <folder>',
    'SAMPLE_PLAN_GONE',
    'SAMPLE_STORAGE_UNREAD',
  ]) {
    assert.ok(help.stdout.includes(flag), `sandforge clone --help does not say ${flag}`);
  }
  // A flag of a sample without --fit share is refused before any org is reached.
  const alone = runBin(
    built.out,
    ['sandforge', 'clone', '--depth', 'all', '--source', 'S', '--target', 'T', '--fit-seed', '3'],
    { node },
  );
  assert.equal(alone.code, 2, alone.stderr);
  assert.match(alone.stderr, /--fit-seed goes with --depth all --fit share/);
});
