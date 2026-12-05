# Getting Started with SandForge

Install SandForge, connect an org, fill it with demo data and take that back, in ten minutes. A second org adds the clone.

## Before you start

- **Visual Studio Code** 1.95 or later
- **The Salesforce CLI** (`sf`), which the import and the browser login run on
- **A sandbox, a scratch org or a Developer Edition org**
- _(Optional)_ An Anthropic API key: nothing below needs one

## Installation

In VS Code, open Extensions (`Ctrl+Shift+X`), search for **SandForge**, then click **Install**. A `sandforge.vsix` from the [Releases page](https://github.com/StephaneBerthoz/sandforge/releases) installs with **Extensions: Install from VSIX...**.

## Connect Your Org

Click the SandForge flame in the Activity Bar: the launcher opens in the side bar. While no org is registered, its **Connect your first org** card offers **Import from Salesforce CLI** -- the orgs `sf` already holds, counted on the button -- and **Log in with your browser**. Each opens the Organizations page and starts that way of connecting.

The other ways in, My Domain and what an org's card says: [Connecting orgs](connecting-orgs.md). Every part of the launcher: [The launcher and Home](launcher-and-home.md).

## One empty org: fill it with Seed

No second org, no AI key, no field rule to write.

1. Click **Fill \<alias\> with demo data** at the top of the launcher. Seed opens on its template gallery, or on **Generate data** when the org has custom objects of its own that hold no record.
2. **CRM Starter**, marked _Start here_, comes first: 295 records, about 0.6 MB of a Developer Edition's 5 MB. Click **Use this**.
3. Check the counts and the org; the confirmation says what the org's automation runs and the emails it would send. Click **Start seeding**: nothing is written before.
4. The results count the records per object and group what the org refused by what refused it.
5. Once the seed has succeeded, the launcher and Home offer **Take a checkpoint of \<alias\> before you test**. Once it is taken, they read **Checkpoint of \<alias\> taken \<age\>**, with **Rewind…** and **Fill again**.

![Seed — the template gallery that fills an empty dev org, CRM Starter first](../assets/screenshots/seed.png)

Seed also generates data from your own rules, imports a CSV file and copies records from another org ([Seed guide](modules/seed.md)). Testing an Agentforce agent? See **Test data for an Agentforce agent**, under **Fill an org** ([guide](agentforce-test-data.md)).

## Take it back

- **One run.** **What this run created**, on Seed's results, or **History** later, removes the records the run created.
- **The whole org.** **Rewind…** shows what it will change, writing nothing, then, once you confirm, puts the org's data back as the checkpoint holds it, whoever changed it since: [Checkpoints](modules/checkpoint.md).
- **What is left.** Reports → **In this org** lists what SandForge's runs left in the org, as this machine keeps it, each with the way to take it back; `npx sandforge audit --org <alias> --left` prints it for the runs of the command line.

## Two orgs? Clone a record with Forge

With an org of real records -- a UAT or partial-copy sandbox -- and one to fill, the launcher leads with **Forge**:

1. On the **Record** tab, paste a record ID, pick the **Source Org** and the **Target Org**, then click **Discover Graph**.
2. Click **Continue to Review**: its **Automation** row lists what the target runs on the records, its **Gaps** row what the target would refuse.
3. Click **Simulate**: every record goes through the write stage, and nothing is written.
4. Click **Execute Forge**. Records land with their IDs remapped; a record type with no active record type of the same API name on the target keeps its source Id, and the SandForge log names it. **Remove the records this run created**, on the results or under **History**, takes the run back.

Forge refuses a Production org, and any org it cannot tell is a sandbox, a scratch org or a Developer Edition org; so do a Frozen Dataset load and Checkpoints. Seed, Sync, Autopilot and DataOps ask before every write to one, and block DELETE there. The [Forge quickstart](forge-quickstart.md) goes on from here.

## Without the editor

The `sandforge` npm package runs sixteen command-line scripts with Node.js 20.19 or later: `npx sandforge --help`. From a checkout of this repository, `pnpm exec tsx` runs them once `pnpm install` and `pnpm build:shared` have run. [Command line & CI](../ci-examples/README.md) lists their flags and the CI examples.

A new scratch org, filled from your project's `sandforge.yaml`:

```bash
sf org create scratch --definition-file config/project-scratch-def.json --alias <alias> && npx sandforge env apply --org <alias>
```

`env apply` plans first, then asks you to type the alias before it writes: [Environments as code](environments.md). An AI agent reaches Seed, Forge, Checkpoints and `sandforge env` through the [MCP server](mcp.md); `--write-orgs` holds it to the orgs it may write to.

## Where next

- **Fill an org** -- [Seed](modules/seed.md), [Frozen Dataset](modules/frozen-dataset.md)
- **Copy between orgs** -- [Forge](forge-quickstart.md), [Sync](modules/sync.md), [Autopilot](modules/autopilot.md), [SFDMU Import](modules/migration.md)
- **Protect and restore** -- [Back into service](modules/recovery.md), [Checkpoints](modules/checkpoint.md), [DataOps](modules/dataops.md)
- **Watch and compare** -- [Monitor](modules/monitor.md), [Compare Org](modules/compare.md), [Reports](modules/reports.md)
- **Automate** -- [Automation](modules/automation.md), [AI Assistant](modules/ai-assistant.md), [SandForge for AI agents](mcp.md)

Questions? The [FAQ](faq.md) says which tool copies your data, and how to undo what a run wrote.
