# sandforge

The command lines of [SandForge](https://github.com/StephaneBerthoz/sandforge), the [VS Code extension](https://marketplace.visualstudio.com/items?itemName=StephaneBerthoz.sandforge) that moves test data between Salesforce orgs, without the editor and without a checkout: seed an org from a template, clone a record or whole tables, run a Sync, take a checkpoint and rewind to it, mask an org, replay a Frozen Dataset, empty a sandbox, apply a `sandforge.yaml` — and an MCP server that gives these to an AI agent.

These are the scripts of the repository's `packages/extension/cli/`, bundled: the same guards, the same flags, the same exit codes.

## Requirements

- Node.js 20.19 or later.
- The Salesforce CLI (`sf`), logged in to every org you name: each command names an org by its alias (`sf alias list`) and takes its session from `sf`.

## Run

```sh
npx sandforge --help
npx sandforge doctor
npx sandforge clone --help
npx sandforge seed --target DEV --template prebuilt-minimal-demo --dry-run
```

`npx sandforge doctor` says what this machine lacks to run the commands, one line each — Node, the `sf` it finds and how long it takes to answer, the folder the runs keep their files in, the `sandforge.yaml` of the folder, the orgs `sf` holds by kind — and ends on the first line to run. It writes to no org, and reads one only when `--org <alias>` names it. Its aliases show on a terminal only; `--json` holds no alias, username, URL or Organization Id, fit to paste into an issue.

`npx sandforge` alone prints the same help, on 0: it opens on four first steps, each a line that writes nothing — fill an empty org from a template, clone a record into a sandbox, mask a sandbox, apply a `sandforge.yaml`. Each command's `--help` opens on three examples, the one that writes nothing first.

The dry runs of `seed`, `clone`, `sync`, `autopilot`, `dataops anonymize`, `cleanup`, `empty`, `users`, `frozen load` and `checkpoint rewind`, and `env plan`, end on their verdict: nothing was written, what a real run would write, then the line that runs it — the dry run's without `--dry-run`, with the `--seed` a seed drew, or the `--yes` an `empty` takes; for a plan of an environment, `env apply`, or `env apply --plan` of the plan `--out` kept — or each reason a real run would be refused for, under its code, and no line. A dry run, or the `--preview` of a removal, ends `1` as soon as its run, typed with the same line, would be refused, its report whole, `3` when that run is known to leave something it is asked for, how much and why on a last line, and `0` when it would go: `sandforge clone … --dry-run && sandforge clone …` stops where the clone would. A pipeline's plan or dry run ends `2` when refused before its first step, as its run does. `env plan` ends `0` whatever it found, its `--fail-on-…` flags apart. Under `--json` the verdict is the last thing on stderr; run by the MCP server or by an environment, it is not said.

Installed with `npm install --global sandforge`, the command is `sandforge <command>`, and each one answers to its own name too, `sandforge-<command>`. The lines the commands print name them the way that runs anywhere, at the version that printed them, `npx -y sandforge@<version> checkpoint rewind --org DEV …`: npx takes the command installed when it is that version, and that version from the registry otherwise, never a newer one than the run's. On npm, the packages named `sandforge-<command>` run nothing: each says the command to type instead.

## The MCP server

In Claude Code:

```sh
claude mcp add sandforge -- npx -y sandforge mcp
```

Or from a link: [Install in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522sandforge%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522sandforge%2522%252C%2522mcp%2522%255D%257D), for GitHub Copilot, or [Add to Cursor](https://cursor.com/install-mcp?name=sandforge&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInNhbmRmb3JnZSIsIm1jcCJdfQ%3D%3D). Each carries the same command; VS Code opens the server for you to review, and you install it there. In a window open on WSL, SSH or a container, add that command with **MCP: Open Remote User Configuration** in the Command Palette instead: the server runs where it is added, and needs the `sf` signed in to your orgs there.

The tools, the `confirm` rule a write needs, and what each answer carries: [SandForge for AI agents](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md).

`confirm` is the model's to give. To hold the server to the orgs an agent may write to, name them where the client starts it. It holds this server alone, not an agent with a terminal or the right to edit the client's files, which the client's own permissions hold:

```sh
claude mcp add sandforge -- npx -y sandforge mcp --write-orgs DEV,SCRATCH
```

A call that writes to another org is then refused before any script runs, `confirm` or not (`ORG_NOT_ALLOWED`); `--read-only` refuses every write (`READ_ONLY`). Dry runs, previews, plans and reads of any org still run. The variables `SANDFORGE_MCP_WRITE_ORGS` and `SANDFORGE_MCP_READ_ONLY=1` do the same for a client whose configuration sets variables, a project's `.mcp.json` among them, and the strictest setting wins: read-only over any list, and of a list on the line and one in the environment, the orgs both name. More in [the orgs it writes to](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md#the-orgs-it-writes-to). The flags and the variables are read from 1.89.0 on: an older server refuses the flags and does not start, but ignores the variables and writes to any org a call confirms; the line `sandforge mcp: writes to …` it says on stderr as it starts confirms the setting.

The tools whose every call writes, the emptying, the rewind and the clone of a whole org among them, ask the person on every call in Claude Code, whatever its permission mode. A run no one answers, `claude -p`, is denied them: start the server with `--unattended` for it, and `confirm` alone holds a write. The tools that also serve a dry run or a preview are not marked; rules of your own settings ask for each of their writes. Both in [the person approves in their client](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md#the-person-approves-in-their-client).

## For an AI agent

```sh
npx -y sandforge agents
```

prints `AGENTS.md`, which the package carries: the seven rules an agent keeps in an org — a dry run first, read and shown; never `--yes`, an `--accept-…` flag or `confirm` without the person; orgs by alias; JSON on stdout; the exit codes; how each run is undone; the version pinned — and five recipes, each line at the version that prints it.

In Claude Code, the repository is a plugin marketplace too: the plugin starts the MCP server and gives the agent a skill that reads the same guide. As it is enabled, the plugin asks for the sf aliases of the sandboxes the agent may write to, separated by commas, or `none`, and starts the server with them (`--write-orgs`): a write to another org is refused (`ORG_NOT_ALLOWED`), and with `none` every write is (`READ_ONLY`). `/config` changes the answer. The plugin runs the newest `sandforge` npm has; to pin a version, add the server yourself instead: `claude mcp add sandforge -- npx -y sandforge@<version> mcp --write-orgs DEV`.

```sh
/plugin marketplace add StephaneBerthoz/sandforge
/plugin install sandforge@sandforge
```

The skill alone goes into any agent the [skills CLI](https://github.com/vercel-labs/skills) installs to; it adds the skill, not the server:

```sh
npx skills add StephaneBerthoz/sandforge
```

The package's manifest names the server for the MCP registry, `mcpName`, and the build writes its `server.json` beside it, at the version of the package. From 1.92.0, the workflow that publishes a release to npm then lists the server at that version in the [MCP registry](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.StephaneBerthoz/sandforge), as `io.github.StephaneBerthoz/sandforge`, which MCP clients and directories read.

## Commands

| Command      | What it does                                                                             |
| ------------ | ---------------------------------------------------------------------------------------- |
| `audit`      | list the runs of this machine's commands that wrote to an org, and what they left        |
| `autopilot`  | run an Autopilot copy between two orgs                                                   |
| `backup`     | take and restore DataOps snapshots                                                       |
| `checkpoint` | take a checkpoint of an org's data, and rewind the org to it                             |
| `cleanup`    | Bulk delete records you created on a sandbox in a time window                            |
| `clone`      | clone a record, or whole tables, from one org to a sandbox, or delete what a run created |
| `compare`    | compare two orgs the way the Compare page does, and deploy what differs                  |
| `dataops`    | mask an org's records and put them back, verify a masking, list templates                |
| `empty`      | empty objects of a sandbox, or the whole of it                                           |
| `env`        | apply a sandforge.yaml to an org, and delete what it created                             |
| `frozen`     | build and replay a Frozen Dataset                                                        |
| `mcp`        | the MCP server: these scripts as tools for an AI agent, on stdio                         |
| `monitor`    | read an org the way the Monitor page does                                                |
| `pipeline`   | plan and run an Automation pipeline exported from VS Code                                |
| `seed`       | fill an org from a seed template                                                         |
| `sync`       | run a Sync between two orgs                                                              |
| `users`      | set up the users of a sandbox after its refresh, and undo a run                          |

`sandforge <command> --help` gives its options and its exit codes; `-h` prints the same, but for `seed`, `clone`, `sync`, `autopilot` and `dataops`, whose `-h` gives their examples and first options on one screen. `-o` or `--target-org`, typed after the command, stands for its one org flag, as under sf (below). Every command refuses a flag it does not read with exit code `2`, before any org is reached; every command that writes to an org refuses a production one before it writes anything. What each one does, its flags, the exit codes and the pipelines that run them: [Command line & CI](https://github.com/StephaneBerthoz/sandforge/blob/master/ci-examples/README.md).

On GitHub Actions, the [SandForge scratch org](https://github.com/marketplace/actions/sandforge-scratch-org) action gives each pull request a scratch org of its own: your metadata, the data of your `sandforge.yaml`, and the org deleted at the end.

## As an sf plugin

The same package installs into the Salesforce CLI:

```sh
sf plugins trust allowlist add --name sandforge
sf plugins install sandforge
sf sandforge --help
sf sandforge clone --help
```

`sf sandforge <command>` is `npx sandforge <command>`: the same script, run in sf's own process, with the same flags, the same guards, the same exit codes and the same output, `--json` and the MCP server included. `--help` and `-h` print what they print there, word for word. `-o` or `--target-org`, typed, stands for the one org flag of the command, as in sf's own commands: `--org`, or `--target` for `seed`, `empty`, `cleanup`, a checkpoint's `replay`, a `--remove` of `clone` or `sync`, and the `frozen` steps `load`, `verify` and `remove`, or `--source` for its steps `select`, `extract` and `rules`; `sf sandforge monitor -o DEV` is `npx sandforge monitor --org DEV`. A command of two orgs — `clone`, `sync`, `autopilot`, `compare` — refuses it with exit code `2`, before any org is reached, and names `--source` and `--target`; so do `pipeline` and `mcp`, which name their orgs otherwise, and `frozen status`, which reaches none. No command takes sf's default org: an org is named by its alias, typed, as under npx. sf's other flags are not read: a command refuses them with exit code `2`, as any flag it does not take.

**The question at install.** sf takes a plugin's signature from Salesforce's own site only, and Salesforce does not sign this one, so sf asks before it installs it, "sandforge isn't signed by Salesforce. Only install the plugin if you trust its creator. Do you want to continue the installation?", unless its name is on your allowlist. `sf plugins trust allowlist add --name sandforge` puts it there, once; it trusts the name, whatever version sf installs under it. Before you add it, check where the package was built: from 1.80.0, each version is published by the repository's own workflow with npm provenance, which `npm view sandforge dist.attestations` shows, and which `npm audit signatures` verifies in a folder where the package is installed.

**Node.** sf runs the commands on its own Node, and they need Node.js 20.19 or later there too. sf 2.150.5 and later run on Node 22 or later; on an older sf, which can run on an older Node, a Node before 20.19 is refused before anything runs, as `npx sandforge` refuses it.

**Telemetry.** sf records each command it runs, `sf sandforge clone` among them: the command, the plugin and its version, the exit code and the time it took. Of the flags, it records only those a command declares to it, and the plugin declares none: neither a flag of a SandForge command nor its value reaches it. `sf config set disable-telemetry=true`, or `SF_DISABLE_TELEMETRY=true`, turns it off. SandForge adds no telemetry of its own.

**The help hook.** Once installed, the plugin's `init` hook is loaded by every sf command, SandForge's or not. It prints a SandForge command's own help when `--help` or `-h` comes before any `--`, and does nothing for any other command.

**In `sf doctor`.** `sf doctor` runs the checks of `sandforge doctor` beside its own, and `sf doctor --plugin sandforge` those alone. Their answer goes into the `diagnosis.json` sf writes, with no alias, username, URL or Organization Id in it. When they give no answer, `sf doctor` says so and goes on.

The lines the commands print name `npx -y sandforge@<version> …`, the version of the plugin that printed them, the line that deletes what a run created or the launcher of an exported pipeline: they run wherever sf runs, a CI job included, and run the version that wrote the run. `sf plugins uninstall sandforge` removes the plugin.

### In sfdx-hardis's menus

`sf sandforge:hardis-commands --json` gives the VS Code extension of sfdx-hardis a SandForge menu of four entries, each of them read only and none reaching an org:

- `sf sandforge --help`
- `sf sandforge seed --list-templates`
- `sf sandforge env validate`, which checks the `sandforge.yaml` of the folder the command runs in
- `sf sandforge env state`, which lists the environments kept on this machine

sfdx-hardis asks every plugin installed for its menu entries. To list SandForge in its Dependencies panel for everyone who works in a project, add it to the project's `.sfdx-hardis.yml`:

```yaml
customPlugins:
  - name: sandforge
    helpUrl: https://github.com/StephaneBerthoz/sandforge/blob/master/packages/cli/README.md#as-an-sf-plugin
```

From that panel, a click installs the plugin, or updates it, with `echo y|sf plugins:install sandforge@latest`, which answers yes to the question above; that click is not yet proven.

The SandForge menu is proven with sfdx-hardis 8.25.0 on Linux: the first click on an entry asks whether to allow it, and what it prints is in the Output panel, under SFDX Hardis Commands; set `vsCodeSfdxHardis.userInputCommandLineIfLWC` to `terminal` to read it in a terminal instead.

### Where it is proven

Before each release, the package is installed as a plugin, and its commands started, under:

- sf 2.140.6 on Node 20.19, on Linux and Windows
- sf 2.158.7 on Node 22 on Linux, macOS and Windows, and on Node 24 on Linux

These checks reach no org. Against one, the plugin has run on Linux, with sf 2.154 and 2.159 on Node 22. A run against an org with an sf before 2.151, which is on oclif 4, or on macOS or Windows, is not yet proven.

## Versions and license

The package is published with each release of the extension, at the same version. MIT; the notices of the packages it bundles are in `THIRD-PARTY-NOTICES.md`.
