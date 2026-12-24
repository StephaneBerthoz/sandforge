# Contributing to SandForge

Thanks for the interest. SandForge is a VS Code extension shipped to the
marketplace. Patches are welcome. Please follow the conventions below so
review stays fast.

## Prerequisites

- **Node** 24+ (a `.nvmrc` is committed; run `nvm use` or `fnm use`).
- **pnpm** 11, pinned via the `packageManager` field in the root
  `package.json`. With Corepack enabled
  (`corepack enable`) the right version is selected automatically.
  `pnpm-workspace.yaml` uses pnpm ≥ 10 settings (`allowBuilds`,
  `overrides`, `catalog`), so older pnpm versions will not install
  correctly.
- **VS Code** 1.95+ if you want to test the extension host locally.

## Setup

```bash
git clone https://github.com/StephaneBerthoz/sandforge.git
cd sandforge
pnpm install          # also installs the git pre-commit hook (prepare script)
(cd packages/webview && npx playwright install chromium)
                      # the browser `validate` and `package` open the built pages in,
                      # and the E2E suite runs in
pnpm validate         # the gates CI runs, bar the Playwright E2E suite and mutation testing
                      # (the list is the `validate` script in package.json)
```

## Workspace layout

```
packages/
  shared/          # @sandforge/shared — protocol types, zod schemas, utils
  extension/       # VS Code extension host (esbuild → dist/extension.js)
  webview/         # React 19 + Vite + Tailwind + Zustand UI
  cli/             # the `sandforge` npm package: its version and README; scripts/npm-package.mjs builds it
docs/              # module guides and ADR/ (standing decisions)
scripts/           # repo-wide tooling (audit-disposables, soak-test, hooks)
```

The webview talks to the extension host through a typed `postMessage` broker; every
message is validated by Zod schemas at the boundary.

The command-line scripts in `packages/extension/cli/` run from a checkout as
TypeScript, from the repository root:
`pnpm exec tsx packages/extension/cli/sandforge-<name>.ts`. There, tsx reads the
root `tsconfig.json`, which points `@sandforge/shared` at its sources as the
extension's bundle does, so a shared build left behind by a pull does not matter.
Started from any other folder (`packages/extension`, or another project giving
the script's path, as an MCP client does), they import the shared package's
build instead: run `pnpm build:shared` after every change to `packages/shared`.

Two modules carry the runs of others. A Seed run keeps what it created as a
Sync run does (`packages/extension/src/modules/sync/SyncRunCreations.ts`) and
is taken back by Sync's removal
(`packages/extension/src/modules/sync/SyncRunRemoval.ts`), which is Forge's
engine (`packages/extension/src/modules/forge/ForgeRunRemoval.ts`): look there
before writing a second one.

The largest files may not grow: `scripts/giant-files.json` holds the most lines
each may have. When `pnpm test:gates` says one is past its ceiling, put what
you add in a module of its own, with its test, and call it from the file.

## Commit conventions

Conventional Commits: `<type>(<scope>): <subject>`. Types:
`feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `style`,
`ci`, `build`. The subject is one sentence that says what changes for whoever
uses SandForge, however long that takes; a body, when there is one, says _why_.

Atomic commits preferred. Don't mix unrelated changes.

A **pre-commit hook** (`scripts/git-hooks/pre-commit`, auto-installed via
`core.hooksPath` by the root `prepare` script) runs on every commit:

1. `pnpm -r typecheck`: the webview's types are the historical blind spot of
   the extension-only vitest runs.
2. A duplicate-top-level-key scan over `packages/webview/src/i18n/locales/*.json`:
   `JSON.parse` silently keeps the second duplicate key, which once wiped
   whole module translations in production.

Bypass with `--no-verify` only if you really have to (don't).

## Branching and pull requests

Contributors are not given push access to this repository: changes come in
from a fork.

1. Fork the repository, then branch off `master` in your fork. The branch name
   should describe the work: `fix/sync-conflict-merge`, `feat/forge-cycle-cap`.
2. Open a pull request against `master`. The code owner
   (`.github/CODEOWNERS`) is asked for a review automatically.
3. CI does not start on its own. GitHub holds the workflow runs of a pull
   request from a fork until the maintainer approves them, on every pull
   request, not only your first one. Workflows shown as awaiting approval have
   not failed, and there is nothing to do on your side. Those runs get a
   read-only token and none of the repository's secrets, so nothing in them
   reaches a Salesforce org or the Marketplace.
4. A merge waits for the required checks (validate on Ubuntu, the format
   check, still named "Prettier check", and the three E2E shards) and for an
   approval from the code owner given after your last push. A new push dismisses
   an earlier approval, so a pull request that changes after review is reviewed
   again.
5. The maintainer merges. Once a commit is on `master` it stays there: force
   pushes to `master` and its deletion are refused for everyone, the
   maintainer included. A merged mistake is undone by a new pull request that
   reverts it, never by rewriting history.

What CI runs: `.github/workflows/ci.yml` runs typecheck and build on
ubuntu/macos/windows, and the unit tests on all three in parts side by side;
lint, the repository gates, coverage and the Playwright E2E suite, in parts
too, run on ubuntu. Another job packages the VSIX and runs
`scripts/pre-publish-check.sh` on it, and a last one scans the history for
secrets. The branch ruleset decides which of these a merge waits for; a red one
also stops a release, which requires a green `ci.yml` run. Format Check and
Knip run from their own workflows. All of them run Node 24, which is what
`engines` promises and what development uses; the repository ran its gates on
22 until 1.25.3 for no reason anyone had written down.

## Tests

- All new logic must have unit tests (`vitest`, colocated `*.test.ts`,
  one test file per source file, next to it).
- Run per package: `pnpm -C packages/shared test`,
  `pnpm -C packages/extension test`, `pnpm -C packages/webview test`.
  Targeted: `pnpm -C packages/extension exec vitest run <pattern>`.
- `pnpm test:correlation`, from the root, when you touch how a handler answers a
  request: it type-checks the whole extension to hold every error a handler
  posts to the request it answers. `pnpm -C packages/extension test` leaves it
  out; CI runs it once, in its lint job, and `pnpm validate` does too.
- Coverage: `pnpm test:coverage` (v8 provider, per package).
- E2E tests live in `packages/webview/e2e/` (Playwright):
  `pnpm --filter @sandforge/webview e2e`. The run builds the panel once
  (`vite build --config vite.config.e2e.ts`) and serves that bundle with
  `vite preview`; `E2E_DEV_SERVER=1` serves the sources from the Vite dev
  server instead, to debug a spec while you edit. Set `E2E_PORT` to a port
  of your own if you keep more than one checkout: two checkouts on the
  default 5173 end up sharing one server, so one checkout's panel answers
  the other one's assertions. With `E2E_PORT` set, the run always starts its
  own server and fails rather than borrowing a busy port.
- Mutation testing with Stryker: `pnpm stryker` mutates `packages/shared`
  (`stryker.conf.json`), `pnpm exec stryker run stryker.extension.conf.json`
  mutates the extension's execution engine. The Stryker workflow runs both
  on every push that changes the code they mutate, and nightly; each run
  fails below its config's `thresholds.break`.
- Smoke suite in a real VS Code: `pnpm -C packages/extension test:smoke`. It
  builds the whole workspace — the extension loads the shared package and the
  webview bundle, so a partial build has nothing to start — compiles
  `src/test/smoke/` through `tsconfig.smoke.json`, downloads a VS Code the
  first time (into `packages/extension/.vscode-test/`, gitignored; on a runner
  outside the checkout, in `RUNNER_TEMP`, where a user's editor is) and starts
  it with the extension installed. It answers what every other suite mocks
  away: the extension activates, every contributed command reaches a handler,
  and the panel opens. On a headless machine, prefix it with `xvfb-run -a`, which is
  what the Smoke workflow does; under WSL it runs as it is. Its two tools are
  devDependencies of `packages/extension`: `@vscode/test-cli`, and
  `@vscode/test-electron`, which the CLI loads without declaring, so knip is
  told to ignore it.
- The full suite is long: run in one job, the unit tests took CI 23 minutes on
  Ubuntu, 25 on macOS and 30 on Windows (14 December 2026), which is why CI
  now splits them into parts. Run the tests of what you change, and let the
  pull request run the rest: it is required green before a merge.

## Code conventions

- **TypeScript strict** everywhere (`tsconfig.base.json`: `strict`,
  `noImplicitReturns`, `noUnusedLocals/Parameters`,
  `noFallthroughCasesInSwitch`).
- **`typescript/no-explicit-any` is an error**: type the boundary
  or use `unknown` + narrowing.
- **i18n**: any user-facing UI string must go through i18next in all
  **6 languages** (`en`, `fr`, `de`, `es`, `ja`, `pt-BR`) in
  `packages/webview/src/i18n/locales/`. Extension-side strings use
  `package.nls.*.json` (`%key%` placeholders).
- **Message contract (zero-drift rule)**: every bridge message literal has
  both a Zod schema entry (`msg('domain:verb')` in
  `packages/shared/src/bridge/messageSchemas.ts`) **and** a TS interface in
  the matching `packages/shared/src/types/messages/<domain>.messages.ts`
  file, wired into a directional union in `index.ts`. The anti-drift
  coverage test (`types/messages/coverage.test.ts`) walks both sides and
  fails on any orphan in either direction. New message = both sides +
  the test stays green. See `docs/ADR/0002-message-contract-zero-drift.md`.
- Shared devDependency versions come from the **pnpm catalog** in
  `pnpm-workspace.yaml` (`"vitest": "catalog:"`), bump them there, once.

## Accessibility

`eslint-plugin-jsx-a11y` runs over `packages/webview/src/**/*.tsx` with its
recommended rules **as errors**. They were warnings while the count came down
from 86 to zero; a gate that fails on its first run is a gate somebody turns
off, and this one no longer fails.

Test files are out of scope: what they render stands in for a real component —
a bare div where a chart goes — and nobody navigates it.

Two rules are configured rather than taken as they come.

- `label-has-associated-control` runs with `depth: 5`. It looks two elements
  deep for the label's text by default, and a label that wraps a radio plus an
  icon, a title and a description puts its text three or four deep.
- `control-has-associated-label` is **off**, because it cannot see what the
  panel does: controls are written as
  `<label><span>{t(key)}</span><input/></label>`, where the accessible name
  comes from the label that wraps the control. That is valid HTML and it is
  what a screen reader reads, but the rule inspects only the control's own
  children, so it reported 58 of them. Following it would have meant an
  `aria-label` on each — a second name, overriding the visible one and drifting
  from it at the next translation.
- `label-has-for` is off because the plugin deprecated it, in favour of
  `label-has-associated-control`.

**What actually checks accessibility** is
`packages/webview/e2e/axe-accessibility.spec.ts`: the WCAG 2.1 AA rule set over
every page in four VS Code themes, plus rendered contrast. Run it before
shipping a change to the UI — `pnpm validate` does not, and an `aria-controls`
pointing at an element that does not exist got through that way once.

A handful of sites carry an `eslint-disable-next-line` with a reason written
next to it, its rule written `a11y/…`. They are all the same shape: a mouse shortcut on a surface whose
keyboard equivalent is elsewhere — Escape on a modal backdrop, focus and blur
on a tooltip wrapper. If you add one, name the keyboard path that makes it a
shortcut rather than the only way in. If you cannot, it is not an exception.

## Linting / formatting

- `pnpm typecheck` runs on `tsrs`, the Rust port of TypeScript 7. `tsc` stays as a
  net under it until `tsrs` has a second release: `pnpm typecheck:tsc` checks the
  same projects, in `pnpm validate` and in CI. `tsc` also emits what is built.
- Oxlint runs via `pnpm lint` (`oxlint.config.mts`); auto-fix with
  `pnpm lint:fix`. It reads types through `tsrs-lint`, which `tsrs` brings.
  A comment that turns a rule off keeps the `eslint-disable` spelling, which
  Oxlint reads.
- Oxfmt runs via `pnpm format` (writes) or `pnpm format:check` (CI-style), on
  `.oxfmtrc.json`.

## README and changelog

Edit `README.md` and `changelog.md` at the root, never their copies in
`packages/extension/`: the Marketplace listing renders
`packages/extension/README.md` and `packages/extension/CHANGELOG.md`, and
`pnpm sync:readme` (`node scripts/sync-extension-readme.mjs`) writes both from
the root files. On the way it drops what sits between
`<!-- github-only:start -->` and `<!-- github-only:end -->`, drops the title and
the badges, which the listing's header already shows, and turns every relative
link and image into an absolute GitHub URL, since the Marketplace would resolve
them against `packages/extension/`. `pnpm test:gates` fails while a copy differs
from what the script makes, and `pnpm package` runs it after
`sync-readme-badges.mjs`.

The README is the landing page of GitHub and of the Marketplace: what a reader
needs to decide and to start. Reference material goes under `docs/`: the
settings, the keyboard shortcuts and the languages in `docs/configuration.md`,
each module's detail in its guide.

## Disposable hygiene

The extension manages many disposables (timers, listeners, panels). The
`pnpm audit:disposables` script (wired into `pnpm validate`) walks every
`setInterval` / `setTimeout` / `addEventListener` / `onDid*` call and
fails the build if the result is not retained somewhere reasonable
(`subscriptions.push`, `Map.set([disp])`, `clearTimeout/Off/Remove`,
`.dispose()` lookup). Adding a new listener? Make sure it has a sink.

## Security

See [SECURITY.md](SECURITY.md) for the responsible disclosure flow.
Do **not** open public issues for security findings; email instead.

When changing code that touches credentials, SOQL/SOQL-like construction,
CSP nonces, or the webview ↔ extension bridge, mention it explicitly in
the PR description so reviewers focus there.

## Release flow

Releases are cut from `master`, from a commit whose CI run is green —
`.github/workflows/release.yml` reads that conclusion and stops before the
bump if it is anything else. It reads `ci.yml` only. The job runs in the
`release` environment: it deploys from `master` only, each run waits for the
maintainer's approval, and the environment holds the Marketplace token and the
deploy key that pushes the release commit and its tag, which CI then runs on.

1. Update `changelog.md` (root), in semver-descending order, then run
   `pnpm sync:readme` to copy it to `packages/extension/CHANGELOG.md`; the
   pre-publish gate refuses a version with no entry in either.
2. Run the workflow from the Actions tab (`workflow_dispatch`) with the
   bump type. It runs `scripts/bump-version.sh`, commits exactly the files
   that script writes plus the lockfile, tags, validates and packages.
3. The GitHub Release is drafted with the VSIX attached before the
   Marketplace publish, and undrafted once the Marketplace serves the new
   version, which opens its announcement in Discussions. A publish that
   fails leaves the draft and the tag in place: re-run the workflow with
   `publish_only` to retry it without a bump.
4. Locally, `pnpm package` builds the same VSIX with `@vscode/vsce`
   (`--no-dependencies`, output `sandforge.vsix`) and
   `SKIP_BUILD_CHECKS=1 bash scripts/pre-publish-check.sh` runs the
   marketplace readiness gates against it — the same pair CI runs on
   every pull request.
5. A GitHub Release made by hand attaches the package as `sandforge.vsix`,
   never under a name with its version: the README downloads
   `releases/latest/download/sandforge.vsix`. Run
   `node scripts/check-release-asset.mjs vX.Y.Z` before
   `gh release edit vX.Y.Z --draft=false`: it says whether the draft carries
   the file, and how to attach it. A published release takes no file, so
   from then on `pnpm check:links` warns until the next release carries it.
6. The tag starts `npm-publish.yml`, which waits for the maintainer's approval.
   `npm-behind.yml` fails on Mondays and Thursdays while npm is behind a
   release more than a day old.
7. For a release that changes the listing's title, description or keywords,
   `node scripts/listing-rank.mjs --json > before.json` before it, then
   `node scripts/listing-rank.mjs --against before.json` a day after it, say
   what each search gained or lost on the Marketplace.

Maintainers handle versioning (SemVer). Only they can create, move or delete a
version tag (`v*`), and a published release is immutable: GitHub refuses any
change to its tag or its VSIX, which is why the VSIX is attached while the
release is still a draft.

## Where to start

- Look at `changelog.md` `## [Unreleased]` for in-flight work.
- `docs/ADR/` records the standing architectural decisions.
- `pnpm audit:disposables` and `pnpm knip` surface low-hanging quality
  improvements.
