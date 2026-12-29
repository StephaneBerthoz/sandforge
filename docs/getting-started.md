# Getting Started with SandForge

Install SandForge, connect an org, fill it with demo data and take it back, in ten minutes. A second org adds the clone.

## Before you start

- **Visual Studio Code** 1.95 or later
- **The Salesforce CLI** (`sf`), which the import and the browser login run on
- **A sandbox, a scratch org or a Developer Edition org**: none yet? [A Developer Edition is free](https://developer.salesforce.com/signup)

## Installation

Open Extensions (`Ctrl+Shift+X`), search for **SandForge**, then click **Install**; or run `code --install-extension StephaneBerthoz.sandforge`. Without the Marketplace, download [`sandforge.vsix`](https://github.com/StephaneBerthoz/sandforge/releases/latest/download/sandforge.vsix) and run **Extensions: Install from VSIX...**.

## Connect Your Org

Click the SandForge flame in the Activity Bar to open the launcher. Its **Connect your first org** card offers to import the orgs `sf` already holds, or to **Log in with your browser**, on the Organizations page.

With a scratch org or a Developer Edition in `sf`, **Import and fill \<name\>** comes first: that org alone, then Seed on it.

Other ways in: [Connecting orgs](connecting-orgs.md). Part by part: [The launcher and Home](launcher-and-home.md).

## One empty org: fill it with Seed

No second org, no AI key, no field rule.

1. Click **Fill \<alias\> with demo data** at the top of the launcher. Seed opens on the confirmation of **CRM Starter**, marked _Start here_, or on **Generate data** when custom objects of the org's own hold no record.
2. CRM Starter writes 295 records, about 0.6 MB of a Developer Edition's 5 MB. **Other templates** opens the gallery.
3. Check the counts and the org: the confirmation says what the org's automation runs and the emails it would send. Click **Start seeding**; nothing is written before.
4. The results count the records per object and group what the org refused by cause.
5. Once the seed has succeeded, the launcher and Home offer **Take a checkpoint of \<alias\> before you test**; once taken, **Checkpoint of \<alias\> taken \<age\>**, with **Rewind…** and **Fill again**.

![Seed — the template gallery that fills an empty dev org, CRM Starter first](../assets/screenshots/seed.png)

Your own rules, a CSV file, a copy from another org: [Seed guide](modules/seed.md).

## Open a page from a link

[This link](https://vscode.dev/redirect?url=vscode%3A%2F%2FStephaneBerthoz.sandforge%2Fseed%3Ftemplate%3Dprebuilt-crm-starter) opens Seed on CRM Starter, and starts nothing. Write yours: [Links that open SandForge](links.md).

## Take it back

- **One run.** **What this run created**, on Seed's results or later under **History**, removes what the run created.
- **The whole org.** **Rewind…** previews what it will change, then, once you confirm, puts the org's data back as the checkpoint holds it: [Checkpoints](modules/checkpoint.md).
- **What is left.** Reports → **In this org** lists what this machine's runs left there and how to take it back, as `npx sandforge audit --org <alias> --left` does.

## Two orgs? Clone a record with Forge

With a second org connected, the launcher leads with **Forge**:

1. On the **Record** tab, paste a record ID, pick the **Source Org** and the **Target Org**, then click **Discover Graph**.
2. Click **Continue to Review**: its **Automation** row lists what the target runs on the records, its **Gaps** row what it would refuse.
3. Click **Simulate**: every record goes through the write stage, and nothing is written.
4. Click **Execute Forge**. Records land with their IDs remapped; a record type with no active one of the same API name on the target keeps its source Id, and the SandForge log names it.

![Forge Review — the Gaps row with two gaps decided and one still refusing rows, above the Automation row](../assets/screenshots/forge-review.png)

**Remove the records this run created**, on the results or under **History**, takes the run back.

Forge refuses a Production org, or any org it cannot tell is a sandbox, scratch org or Developer Edition org; so do a Frozen Dataset load and Checkpoints. Seed, Sync, Autopilot and DataOps ask before every write to one.

## Without the editor

The `sandforge` npm package runs sixteen command-line scripts with Node.js 20.19 or later: `npx sandforge --help`. From a checkout, after `pnpm install` and `pnpm build:shared`, use `pnpm exec tsx`: [Command line & CI](../ci-examples/README.md).

`npx sandforge doctor` says what this machine lacks, and the first line to run. With SandForge installed as an sf plugin, `sf doctor` says it too.

A scratch org, filled from your `sandforge.yaml`:

```bash
sf org create scratch --definition-file config/project-scratch-def.json --alias <alias> && npx sandforge env apply --org <alias>
```

`env apply` plans, then asks you to type the alias before it writes ([Environments as code](environments.md)).

No file yet: `npx sandforge env init --org <alias>` writes one, a sandbox listed in it. In CI, `apply` takes `--yes`, and `--accept-no-state` the first time outside a scratch org.

For an AI agent, the [MCP server](mcp.md): `--write-orgs` names the orgs it may write to.

## Where next

- **Fill an org** -- [Seed](modules/seed.md), [Frozen Dataset](modules/frozen-dataset.md), [Agentforce test data](agentforce-test-data.md)
- **Copy between orgs** -- [Forge](forge-quickstart.md), [Sync](modules/sync.md), [Autopilot](modules/autopilot.md), [SFDMU Import](modules/migration.md)
- **Protect and restore** -- [Back into service](modules/recovery.md), [Checkpoints](modules/checkpoint.md), [DataOps](modules/dataops.md)
- **Watch and compare** -- [Monitor](modules/monitor.md), [Compare Org](modules/compare.md), [Reports](modules/reports.md)
- **Automate** -- [Automation](modules/automation.md), [AI Assistant](modules/ai-assistant.md), [SandForge for AI agents](mcp.md)
- **Questions** -- [FAQ](faq.md)
