<!-- Generated from README.md by scripts/sync-extension-readme.mjs: edit README.md, then run it. -->

**Forge your Salesforce sandboxes.** SandForge fills a sandbox, a scratch org or a Developer Edition org with realistic data: generated from a template, with no AI key, or cloned from a real record of another org, with production guardrails.

[![Video, under two minutes: an empty org filled, one account cloned into another org, the clone deleted](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/demo-video.png)](https://sandforge.fr/en/video/)

- **Fill an org**: one empty org is enough. Seed's **CRM Starter** writes about 300 linked records, with no AI key.
- **Copy between orgs**: with two, Forge clones a record and what hangs on it into the one you fill.
- **Protect and restore**: take a checkpoint before you test, and **Rewind…** returns the org's data to it.

---

## One empty org? Fill it in a minute

A Developer Edition, a Trailhead playground or a fresh scratch org is all you need: no second org, no AI key, no field rule to write.

[![Seed filling an empty org: Connect your first org, Import from Salesforce CLI, Fill with demo data, CRM Starter, Start seeding, What this run created](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/seed-flow.gif)](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/seed-flow.gif)

0. **Install SandForge** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=StephaneBerthoz.sandforge) ([other ways](#installation)).
1. **Connect your org**: click the SandForge icon in the Activity Bar, then **Connect your first org**. It does not connect? [What to check](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/faq.md#cannot-connect-to-org).
2. **Open Seed**: the launcher's **Fill \<alias\> with demo data** opens Seed on that org, on the confirmation of **CRM Starter**, marked _Start here_: about 300 linked accounts, contacts, products, opportunities and cases. An org with custom objects of its own that hold no record opens the **Generate data** wizard on them, ticked, instead.
3. **Another template?** **Other templates** goes back to the gallery, where **Use this** opens any of them.
4. Click **Start seeding**. A seed that would not fit the org's data storage, or the emails it has left today, is refused before its first record.
5. **Delete it** whenever you want, from **What this run created** on the results or **History** under the gallery.

Testing an Agentforce agent? **Test data for an Agentforce agent**, under **Fill an org**, writes customers, their cases and the Knowledge articles that answer them, then the test file `sf agent test create` reads: [the guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/agentforce-test-data.md).

![Seed — the template gallery that fills an empty dev org, CRM Starter first](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/seed.png)

---

## Requirements

| Requirement           | Version            |
| --------------------- | ------------------ |
| Visual Studio Code    | 1.95+              |
| Salesforce CLI (`sf`) | Latest             |
| AI API key (optional) | Anthropic (Claude) |

The [command-line scripts](https://github.com/StephaneBerthoz/sandforge/blob/master/ci-examples/README.md) need neither VS Code nor the extension.

- **From the `sandforge` npm package**, with Node.js 20.19 or later: `npx sandforge --help`.
- **As an sf plugin**, on sf's own Node: `sf plugins trust allowlist add --name sandforge`, `sf plugins install sandforge`, then `sf sandforge --help` ([why the allowlist](https://github.com/StephaneBerthoz/sandforge/blob/master/packages/cli/README.md#as-an-sf-plugin)).

---

## Installation

### From Marketplace (recommended)

In VS Code, open Extensions (`Ctrl+Shift+X`), search for **SandForge**, then click **Install**.

### From VSIX

Download the latest [`sandforge.vsix`](https://github.com/StephaneBerthoz/sandforge/releases/latest/download/sandforge.vsix), then run **Extensions: Install from VSIX...** from the Command Palette.

---

## Why switch from SFDMU or Data Loader?

- **No config file to author.** Paste a record ID: BFS discovery walks the relationship graph for you and lookups are remapped on write (a record type with no active one of the same API name on the target keeps its source Id, and the SandForge log names it).
- **No mandatory CSV round-trip.** Records move org to org over the API. CSV import is still there when you want it.
- **Production Guard on by default.** Forge refuses a production org as a target, and so do a Frozen Dataset load and Checkpoints, which does not even take a checkpoint of one; Seed, Sync, Autopilot and DataOps ask you before every write to one, and DELETE there is blocked outright. A clone from production anonymizes the personal fields it finds unless you untick Anonymize PII.
- **Your SFDMU config comes with you.** The SFDMU Import page imports an `export.json` into a Sync config, each object matched on its `externalId` where Sync can, and names first what Sync will not do as SFDMU would.

Side by side, with sources: [SandForge, SFDMU and Data Loader compared](https://sandforge.fr/en/compare/).

---

## Your first clone in 2 minutes

Two orgs, one holding real records and one to fill? Forge copies a record and everything around it from the first into the second.

[![A Forge clone from start to finish: a record Id, its relationship graph, the automation the target runs, a simulation, the gaps decided, the run, its results, and the removal of what it created](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/forge-flow.gif)](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/forge-flow.gif)

1. **Connect your orgs**: in the launcher's org dropdown, choose **New organization...**, then **Import from Salesforce CLI**.
2. **Open Forge**: click the flame icon in the sidebar.
3. **Paste a root record ID** (an Account works well) and pick the org you fill as the target, then click **Discover Graph**.
4. Click **Continue to Review**: Review says the run in one sentence and what is left to decide, with **Simulate** and **Execute Forge** beside it.

![Forge — the record to clone from one org into another, its live preview and the personal fields it detected](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/forge.png)

---

## First steps, safely

1. **Clone into a Developer sandbox or a scratch org.** Forge writes only to a sandbox, a scratch org or a Developer Edition org; it refuses a production org, and any org whose kind SandForge does not know.
2. **Simulate first.** It takes every record through the write stage and writes nothing, then says what a real run would insert and the gaps it found.
3. **Read the Automation and Gaps rows.** They list what the target runs on the records and what it would refuse, each gap with the decisions it allows; a real run asks you before what fires on insert and update.
4. **Emails and phone numbers are neutralized by default:** written under `.invalid` (or `.test` when the org refuses `.invalid`) and as fictional numbers, so the target's automation reaches no one; past 10,000 distinct numbers in one run, a phone field is left empty. From production, people's names are anonymized too; account names, cities and texts stay.
5. **Rehearse when the target has validation rules or triggers.** The target judges the rows in calls it rolls back, every row when the run creates 200 or fewer; platform events published immediately and callouts already made are not rolled back.
6. **Delete a run from Results.** **Delete the records this run created** deletes them into the target's recycle bin, and keeps what someone changed since; **Checkpoint first** lets you rewind instead.

Every Monday, the code on `master` seeds, clones, masks, syncs and deletes its own records on two Developer Editions kept for it: [the runs](https://github.com/StephaneBerthoz/sandforge/actions/workflows/canary.yml).

---

## From an AI agent

**Use SandForge from your AI agent**, in the launcher and on Home, adds SandForge's [MCP server](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md) to GitHub Copilot in VS Code, or copies the line for Claude Code. In a window open on WSL, SSH, a container or a codespace, Copilot's button is missing: add the server with **MCP: Open Remote User Configuration**. It needs Node.js 20.19 or later and the Salesforce CLI. Without the extension:

```bash
claude mcp add sandforge -- npx -y sandforge mcp
```

Then ask:

- "Fill this scratch org to test the Case flow."
- "Clone the records of this bug from UAT into my dev sandbox."
- "Rewind the org to before the tests."

SandForge refuses every write to production, and asks the agent for a dry run and your yes before any other. An agent can skip them: ending the line with `--write-orgs <alias>` holds its writes to the orgs you name.

---

## Modules

SandForge ships 14 modules, under the five groups of its launcher:

### Fill an org

| Module             | What it does                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Seed**           | Fills an empty org from a template with no AI key, or with generated, CSV or copied records. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/seed.md)            |
| **Frozen Dataset** | Extract once, pseudonymize deterministically, replay identically after every sandbox refresh. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/frozen-dataset.md) |

### Copy between orgs

| Module           | What it does                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Forge**        | Clones a record, a query's records or a whole org, and what hangs on them, into another org. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/forge-quickstart.md)                                         |
| **Sync**         | Source-to-target sync between orgs with field mapping, transforms, and conflict resolution against the target. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/sync.md)                           |
| **Autopilot**    | Copies whole objects in dependency order, emails and phone numbers neutralized by default. `sandforge sync --remove` deletes a run. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/autopilot.md) |
| **SFDMU Import** | Imports an SFDMU `export.json`, with its mapping files, into Sync configs run from Sync. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/migration.md)                                            |

### Protect and restore

| Module                | What it does                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Back into service** | After a sandbox refresh, the ten steps that hand it back to its testers, each with its status. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/recovery.md)                           |
| **Checkpoints**       | Rewinds an org's data to a checkpoint on this machine, and undoes a rewind. Never on a production org. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/checkpoint.md)                 |
| **DataOps**           | Masking you can verify afterwards, personal data requests, cleanup scans, and emptying objects or a whole org, with Undo. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/dataops.md) |

### Watch and compare

| Module          | What it does                                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Monitor**     | API limits, jobs, storage and a health score, with threshold alerts, and the runs under way in Live Operations. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/monitor.md) |
| **Compare Org** | Metadata diff, permission set and profile presence, and five Organization settings, compared between two orgs. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/compare.md)  |
| **Reports**     | Run reports, success rates, an audit trail of every run that writes to an org, and data lineage. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/reports.md)                |

### Automate

| Module           | What it does                                                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Automation**   | Pipelines of `backup`, `checkpoint`, `compare`, `precheck`, `notification`, `delay`, `condition`, `approval`, `sync`, `seed`, `anonymize` and `rewind` steps. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/automation.md) |
| **AI Assistant** | Chat, NL2SOQL, and failed runs sent for a fix unless `sandforge.ai.errorResolution` is off; known codes answer with AI off. [Guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/ai-assistant.md)                                 |

**Organizations**, at the foot of the launcher, connects your orgs and colors each by its tier; when SandForge first opens a view in a window, expired sessions are refreshed through the sf CLI.

---

## Which tool copies my data?

[The FAQ](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/faq.md#which-tool-copies-my-data) says which module fits what the org needs, and how each run is undone.

---

## Rewind an org to a checkpoint

Before a test session or a demo, take a checkpoint of the org; afterwards, Rewind returns its data to that moment, whoever changed it since — you, your testers, flows or integrations — when the user SandForge connects as has View All Data and Modify All Data.

**Take a checkpoint** keeps the records' values on this machine, unencrypted, readable by you alone; **Rewind…** shows first what it would change.

**Undo this rewind**, offered on the org's last rewind for 15 days, returns the org to how it was before the rewind and keeps what anyone changed since. What the rewind deleted comes back while the recycle bin holds it, and the preview names first what Undo could not bring back.

Checkpoints never takes a checkpoint of a production org nor rewinds one. It rewinds data, the files attached to the records it holds among them, not metadata, users or the content of files: [the guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/checkpoint.md) says what a rewind leaves as it is.

[`npx sandforge checkpoint`](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/checkpoint.md#from-the-command-line) takes, previews, rewinds and undoes the same way, without the editor.

![Checkpoints — an org's checkpoints, one about to expire, one kept until deleted, and a rewind that can still be undone](https://raw.githubusercontent.com/StephaneBerthoz/sandforge/master/assets/screenshots/checkpoints.png)

---

## Test data as code, for the command line & CI

A `sandforge.yaml` committed with your tests says the data they need. `init` writes a first one, six lines that ask for Seed's CRM Starter:

```yaml
version: 1
name: demo-data
resources:
  crm:
    kind: seed
    template: prebuilt-crm-starter
```

```bash
npx sandforge env init --org <alias>
npx sandforge env plan --org <alias>
npx sandforge env apply --org <alias>
npx sandforge env destroy --org <alias>
```

`plan` says what `apply` would write, and writes nothing. `apply` asks you to type the org's alias and, applied again, writes nothing. `destroy` deletes what it created, into the recycle bin, but never unmasks what it masked. A production org is refused before anything is read.

A sandbox is written to only once the file lists it: `init` lists the one you name. In CI nothing is asked: `apply` takes `--yes`, and on an org that is not a scratch org `--accept-no-state` the first time.

A resource can also clone records from another org, load a Frozen Dataset, mask what a sandbox copied from production, hand its users back or replay a checkpoint: [the guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/environments.md) has each. [After a sandbox refresh](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/environments.md#after-a-sandbox-refresh) hands a refreshed sandbox back in one command, and says what no refreshed sandbox has proven yet.

The scripts run from npm or as an sf plugin ([Requirements](#requirements)), and an AI agent reaches them as the tools of an [MCP server](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md). For CI: [examples](https://github.com/StephaneBerthoz/sandforge/blob/master/ci-examples/README.md), and [a GitHub Action](https://github.com/marketplace/actions/sandforge-scratch-org) giving each pull request a scratch org.

**In the editor**, with Red Hat's [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml) installed, VS Code checks `sandforge.yaml` and `sandforge.yml` against a schema generated from the one `sandforge env validate` reads the file with; hovering a key says, in English, what it holds, its default and what it refuses. The YAML extension is what reads that schema; without it, the editor checks nothing. `validate` checks the rest, offline -- each resource against its module's own rules, the order of the resources, the variables the file names.

---

## FAQ

- **Does my data leave my machine?** Only to the orgs you connect, until you turn the AI Assistant on (it is off by default) and store your own key. From then on, its features send what they need to Anthropic, and a failed run's error message goes too, unless `sandforge.ai.errorResolution` is off; [the FAQ](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/faq.md#is-my-data-sent-to-external-services) lists what each feature sends.
- **Can I point it at production?** To read, yes, except with Checkpoints: it refuses a production org outright, even to take a checkpoint or preview a rewind. Forge and a Frozen Dataset load never write to one, and a Forge clone from one anonymizes personal fields unless you untick Anonymize PII or give `--no-anonymize` (always through MCP). The writes of Seed, Sync, Autopilot and DataOps go through the Production Guard: a confirmation before each, and DELETE is blocked outright.
- **Is this an SFDMU replacement?** For moving data between orgs, yes: from your editor without the config file, and in CI with the `export.json` you have, through `npx sandforge sync --sfdmu export.json --source <alias> --target <alias>`. SFDMU keeps the edge for CSV files, which it reads and writes in place of an org; SandForge's sixteen [command-line scripts](https://github.com/StephaneBerthoz/sandforge/blob/master/ci-examples/README.md) run with `npx sandforge`.
- **Can I undo a run?** Forge, Seed, Sync and Frozen Dataset each delete what a run created, and `sandforge sync --remove` Autopilot's; a checkpoint taken before any run, on a sandbox, a scratch org or a Developer Edition, rewinds the org to it.
- **Is it free?** Yes — MIT licensed, no account, no paid tier.

---

## Documentation

| Guide                                                                                                              | Description                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| [Getting Started](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/getting-started.md)                | Install, connect an org and fill it                                                                                   |
| [Forge: Dev Sandbox Quickstart](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/forge-quickstart.md) | Clone a record graph into your dev sandbox                                                                            |
| [Forge: Reference](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/forge-reference.md)               | Every check, decision and file of a run                                                                               |
| [Checkpoint & Rewind](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/modules/checkpoint.md)         | Take a checkpoint, preview a rewind, rewind, undo it                                                                  |
| [Environments as code](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/environments.md)              | `sandforge.yaml`, its resources, and a sandbox handed back after a refresh                                            |
| [Command line & CI](https://github.com/StephaneBerthoz/sandforge/blob/master/ci-examples/README.md)                | Sixteen scripts: seed, clone, sync, mask, rewind and undo the rewind, apply a `sandforge.yaml`; and four CI pipelines |
| [MCP server](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md)                                 | The tools an AI agent reaches                                                                                         |
| [Configuration](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/configuration.md)                    | Every setting, the keyboard shortcuts and the languages                                                               |
| [FAQ & Troubleshooting](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/faq.md)                      | Common questions and issues                                                                                           |
| [Upgrading](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/upgrading.md)                            | What a script or a CI job has to change                                                                               |

---

## Support

- [Website and guides: sandforge.fr](https://sandforge.fr/en/) · [en français](https://sandforge.fr/)
- [Report an issue](https://github.com/StephaneBerthoz/sandforge/issues) · [Request a feature](https://github.com/StephaneBerthoz/sandforge/issues/new?template=feature_request.yml)
- [Ask a question (Q&A)](https://github.com/StephaneBerthoz/sandforge/discussions/new?category=q-a)
- [Changelog](https://github.com/StephaneBerthoz/sandforge/blob/master/changelog.md)
- [Security policy](https://github.com/StephaneBerthoz/sandforge/blob/master/SECURITY.md)

## Author

**Stephane Berthoz**

## License

[MIT](https://github.com/StephaneBerthoz/sandforge/blob/master/LICENSE)
