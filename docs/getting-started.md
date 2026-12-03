# Getting Started with SandForge

This guide walks you through installing SandForge, connecting your first Salesforce org, and running your first data operation.

---

## Prerequisites

Before you begin, make sure you have:

- **Visual Studio Code** 1.95 or later
- **Salesforce CLI** (`sf`) installed and authenticated with at least one org
- **A Salesforce sandbox or scratch org** to work with (Developer Edition works fine)
- _(Optional)_ An Anthropic (Claude) API key for AI-powered data generation

Verify your Salesforce CLI setup:

```bash
sf org list
```

You should see at least one authenticated org in the output.

---

## Installation

### From the VSCode Marketplace (recommended)

1. Open VSCode
2. Go to Extensions (`Ctrl+Shift+X`)
3. Search for **SandForge**
4. Click **Install**
5. Reload VSCode when prompted

### From a VSIX file

1. Download the latest `sandforge.vsix` from the [Releases page](https://github.com/StephaneBerthoz/sandforge/releases)
2. In VSCode, open the Command Palette (`Ctrl+Shift+P`) and run **Extensions: Install from VSIX...**
3. Select the downloaded file

---

## First Launch

After installation, VS Code shows SandForge's **launcher** in the side bar — a narrow sidebar view, not a dashboard — beside the Get Started walkthrough. From then on, a click on the SandForge flame in the VSCode Activity Bar (left edge) brings the launcher back and opens **Home** in an editor tab. A window opens nothing of SandForge as it starts, except the first one after an update to a new minor version, which opens the launcher and Home on What's New (the `sandforge.showWhatsNew` setting turns that off). Everything starts here, and each module you pick opens in its own editor tab.

Top to bottom, the launcher gives you:

- **Home** -- Beside the SandForge mark: opens Home in a full editor tab.
- **Org switcher** -- The current org with a live status dot and its type badge (PROD, SANDBOX, SCRATCH...). Open it to list every registered org, jump to one in a browser, or pick **New organization...** at the bottom to go to Organizations.
- **Connect your first org** -- Shown while no org is registered, in place of the hero: **Import up to N orgs from Salesforce CLI**, N being the orgs the CLI holds an authorization for (the import keeps those whose session still holds), and **Log in with your browser**. Each opens Organizations and starts that way of connecting. When the CLI holds no org, the browser login comes first.
- **Hero** -- The one thing to do first. Once SandForge has noticed the refresh of a registered sandbox, **Bring \<alias\> back into service**, with when it was refreshed and how many of its steps are done, opens Back into service on it, until every step is done; the selected sandbox comes first, else the one refreshed last. When the selected org's session has ended, or no org is connected, **Reconnect \<alias\>** opens Organizations. With one sandbox, scratch org or Developer Edition org connected, and no other, **Fill \<alias\> with demo data** opens Seed on it: on **Generate data** with the org's own custom objects that hold no record ticked, when it has any, else on its template gallery; when that sandbox holds production's data -- a Partial Copy, a Full sandbox, or one you marked **Staging** --, **\<alias\> holds production's data** opens Back into service on it instead, which masks it before anything is filled or tested there. From two connected orgs it is the orange **Forge** button, straight into the record-scoped clone journey, which copies from one org into another. With production orgs alone, **Add the sandbox to fill** opens Organizations on the browser login: Forge copies a production org's records into a sandbox, and never writes to production.
- **Favorites** -- Only shown once you star something. Every module in the groups below has a star button.

The modules come next, in five groups named by what they are for, always in this order and never folded. Hovering a module says what it does.

- **Fill an org** -- Seed, Frozen Dataset. Under them, **Test data for an Agentforce agent** opens Seed on its scenario packs.
- **Copy between orgs** -- Forge, Sync, Autopilot, SFDMU Import. While fewer than two orgs are connected, **Needs a second org** under them opens Organizations.
- **Protect and restore** -- Back into service, listed once a sandbox is registered, then Checkpoints and DataOps.
- **Watch and compare** -- Monitor, Compare Org, Reports.
- **Automate** -- Automation, AI Assistant. Under them, **Use SandForge from your AI agent** opens in place on the line that adds SandForge's [MCP server](mcp.md) to Claude Code and the entry of a project's `.mcp.json`, each with a button that copies it.

At the foot:

- **Activity** -- The operation in flight, or else the last one to finish: its module, how it ended and when, on one line. A click opens its module, where a failed run says why.
- **Tools** -- Organizations, Settings, Help, side by side.

![Launcher — the SandForge mark and Home, the current org, the hero, and the modules in five groups by what they are for, in the VS Code sidebar](../assets/screenshots/launcher.png)

> **Note:** the **Home** dashboard — the recommended next step for the selected org, the runs of the week that wrote to it as this machine recorded them, from the panel, the command line, an MCP tool or a pipeline — a verification, a take of a checkpoint or a run stopped before it wrote is none, and a sandbox refreshed since it was registered keeps its runs from before and after —, and **Org health**, which opens Monitor, connected orgs, recent operations, the runs in flight in this window said apart from the org's, **Use SandForge from your AI agent**, as the launcher gives it under **Automate**, and **All modules** in the launcher's five groups, each with what it does — opens with **Home**, beside the launcher's mark, with a click on the SandForge item of the status bar once an org is registered (Organizations before that), and with **SandForge: Open Home** in the VS Code palette. Inside a SandForge panel, the `G` then `H` chord and the SandForge command palette on `Ctrl+K` (`Cmd+K` on macOS) reach it too. That palette is SandForge's own, distinct from the VSCode palette on `Ctrl+Shift+P`. Its first tile follows the rule of the launcher's hero: **Getting started**, with **Import from Salesforce CLI** and **Log in with your browser**, while no org is registered; **Bring \<alias\> back into service**, with the step it is at, after a sandbox's refresh; **Reconnect \<alias\>** once its session has ended; **Fill \<alias\> with demo data** while one sandbox, scratch org or Developer Edition org is connected alone; **\<alias\> holds production's data**, which opens Back into service, when that sandbox is a Partial Copy, a Full or one marked Staging; Forge from two orgs on, one of them to fill; **Add the sandbox to fill** while production orgs alone are connected. Its recommendation offers **Fill \<alias\> with demo data** to a sandbox, scratch org or Developer Edition org holding fewer than 50 accounts, contacts, opportunities, cases and leads each, and fewer than 50 records of each of its own custom objects, which is the case of a new Developer Edition and its sample data, and, with no clone or sync to offer, to one some of whose own custom objects hold no record at all, whatever the others hold; its **?** says what it counted in each org, the org's own objects among it. A click on a recent operation opens its module. When the open workspace holds a `sandforge.yaml` (outside `node_modules`), a tile gives the line that plans it on the selected org, `npx sandforge env plan --org <alias>`, the file at the root first, `--file` naming one that is not at the root, or that validates it when no org is selected: the plan reads the org and writes nothing, and SandForge never reads nor writes the file itself ([Environments as code](environments.md)).

![Home — the dashboard the launcher's Home button opens](../assets/screenshots/home.png)

---

## Connect Your Org

1. Open **Organizations** from the tools at the foot of the launcher, or pick **New organization...** at the bottom of the org switcher
2. The Organizations page shows a connection banner with its two ways to connect, Username/Password, JWT and Device Flow folded under **More methods** (JWT and Device Flow need a connected app of your own). As the page opens it says whether the Salesforce CLI answers on this machine, which Import from Salesforce CLI and Log in with your browser both run on:
   - **Import from Salesforce CLI** -- Imports orgs already authenticated via Salesforce CLI (fastest option)
   - **Log in with your browser** -- Opens a browser window for the standard OAuth web flow. The alias is optional: without one, the org is named by its own name, or its Organization Id, never by your username
   - **Username/Password** -- Direct login with username, password, and security token
   - **JWT** -- JWT bearer flow through `sf org login jwt`: the consumer key of a connected app or external client app that holds your certificate, a username pre-authorized on it, and the path of the private key file
   - **Device Flow** -- OAuth device flow: SandForge shows a code, opens the Salesforce page to enter it on, and waits up to ten minutes for your approval. It needs your own external client app with the device flow enabled
3. Click **Import from Salesforce CLI** to import your existing CLI-authenticated orgs automatically. When the CLI holds no org, the page says so and opens the Log in with your browser form instead
4. After the first org connects, a card offers to fill it with demo data (Seed on that org, as the launcher's **Fill** opens it) or to clone a record into it from another org (Forge). A Partial Copy, a Full sandbox or one you marked **Staging** is offered **Bring \<alias\> back into service** in place of the demo data
5. Once connected, your org appears as a card with its alias, type badge, and status dot; the card of the current org, the one every panel works on, reads **Current org**, and a sandbox whose refresh SandForge noticed offers **Bring back into service**, which opens Back into service on it. The badge reads PROD, SCRATCH or DEVELOPER (a Developer Edition org), STAGING (a sandbox you marked **Staging** in its **Edit** dialog, where Production Guard asks before every delete), the kind of a sandbox (DEV, DEV PRO, PARTIAL or FULL, or SANDBOX when the kind is not known; read as the sandbox connects and as the first SandForge view of a window checks it, from the list of sandboxes of its production org when that org is connected too, else deduced from its data storage, which the card then says), or, for a sandbox or a Developer Edition org, an environment tag you gave it such as UAT or QA

Log in with your browser, Username/Password, JWT and Device Flow log in through `login.salesforce.com` or `test.salesforce.com`, picked in **Login URL**. For an org that blocks both, pick **Custom domain (My Domain)…** and type its login URL, as Setup → My Domain shows it (for example `https://yourcompany--uat.sandbox.my.salesforce.com`). A My Domain host (`*.my.salesforce.com`) and `*.force.com` or `*.cloudforce.com` hosts are accepted, the domain alone, with nothing after it; the page says why it refuses any other address before anything is sent, and the extension checks it again.

JWT and Device Flow leave the session with the Salesforce CLI, as Import from Salesforce CLI does: SandForge adds the one org you signed in to, and the CLI refreshes its session from then on. For JWT, SandForge passes the path of the private key file to `sf org login jwt` and never opens the file; the path must be absolute. The Salesforce CLI has had no device command since 2.119.8, and Salesforce blocks the device flow for the CLI's own connected app, so SandForge asks Salesforce for the code itself, then hands the approved session to the CLI with `sf org login sfdx-url`. The app must grant the `refresh_token` scope and accept the refresh token without the consumer secret, since the CLI refreshes the session with the consumer key alone. Salesforce no longer lets a connected app enable the device flow, and from 30 November 2026 accepts it only from a local external client app with a localhost callback URL. **Cancel sign-in** stops the wait.

An org on another Salesforce cloud (for example Government Cloud Plus, on `salesforce.mil`) is added in two steps: authenticate it with `sf org login web --instance-url <url>`, then click **Import from Salesforce CLI**.

> **Tip:** Forge refuses to write to a Production org, or to any org it cannot tell is a sandbox, a scratch org or a Developer Edition org. The other modules go through Production Guard, which asks for your confirmation before any write to a Production org and blocks DELETE there.

---

## Your First Operation

### One empty org: fill it with Seed

A new Developer Edition, a Trailhead playground or a fresh scratch org holds a few sample records at most. Seed fills it from a built-in template: no second org, no AI key, no field rule to write.

1. With one sandbox, scratch org or Developer Edition org connected, click **Fill \<alias\> with demo data** at the top of the launcher, or **Seed** in its **Fill an org** group: Seed opens on its template gallery, **Quick Seed from Template** -- or, from **Fill**, on **Generate data** when the org has objects of its own that hold no record, as below
2. **CRM Starter**, marked _Start here_, comes first: accounts with their contacts, products priced in the standard price book, opportunities with their line items, and cases -- 295 records, about 0.6 MB, which a Developer Edition's 5 MB of data storage holds. Click **Use this**
3. Check its record counts, which you can change, and the org, already selected. The confirmation also says what the org's automation runs as the records go in, and the emails it would send. Press **Start seeding**: nothing is written before
4. The results count the records per object, group what the org refused by what refused it, and open a created record in Salesforce. **What this run created** removes them, and so does **History**, under the gallery, at any later time

Under the gallery, Seed offers three other ways: **Generate data** (the objects, record counts and field rules you choose, with Faker or AI), **CSV Upload** (map a file's columns, validate, import) and **Copy records from another org** (real records of objects from another org, once, in dependency order). A CSV import and a clone from another org are kept and taken back as a seed is, from their results or **History**. The [Seed guide](modules/seed.md) has every template and option.

A template writes the standard objects, never the custom objects of the app you build in a Developer Edition or a scratch org. **Fill \<alias\> with demo data** reads those first -- the org's own, a managed package's left out -- and when some hold no record, opens **Generate data** on that org with them ticked, and says so above the list. Untick any, tick the parents they need, set the counts, and run as for any generated data. An org whose own objects all hold records, or that has none, opens on the gallery.

Testing an Agentforce agent? **Test data for an Agentforce agent**, under the templates or under the launcher's **Fill an org**, writes a business scenario -- accounts, contacts, cases with their history, the Knowledge articles that answer them -- with no AI key, then the agent's test file that `sf agent test create` reads. [The guide](agentforce-test-data.md) says what the org needs.

### Two orgs: clone a record with Forge

With an org that holds real records -- a UAT or partial-copy sandbox -- and one to fill, **Forge** copies a record and everything around it:

1. Navigate to **Forge** from the sidebar
2. Paste a root record ID in the **Record** tab (e.g. an Account from your UAT org) and pick the **Source Org** and **Target Org** (your dev sandbox)
3. Click **Discover Graph** — Forge walks the record's relationship graph (Account → Contacts, Opportunities, Cases…)
4. Tune the options: **Depth**, **Records per object**, **Anonymize PII**, excluded objects
5. Click **Continue to Review**, then **Simulate** to see what the run would write and what the target would refuse, without writing anything (see [First Steps, Safely](#first-steps-safely))
6. Click **Execute Forge** — records land in your sandbox with their IDs remapped as they are written; a record type with no active record type of the same API name on the target keeps its source Id, and the SandForge log names it

See the [Forge Quickstart](forge-quickstart.md) for the full walkthrough. It also covers the command-line clone and cleanup: two TypeScript scripts, run with `npx sandforge clone` and `npx sandforge cleanup` from the `sandforge` npm package, or with `pnpm exec tsx` from a checkout of this repository once `pnpm install` and `pnpm build:shared` have run. The eight other scripts -- Seed from a template, Sync, Autopilot, backups, masking, Frozen Dataset, Compare and Monitor -- are listed in [Command line & CI](../ci-examples/README.md).

---

## First Steps, Safely

Before a Forge run writes into an org you care about, in this order:

1. **Clone into a Developer sandbox or a scratch org.** Forge writes only to a sandbox, a scratch org or a Developer Edition org; it refuses a Production org, and any org it cannot tell is one of those.
2. **Simulate first.** On Review, **Simulate** takes every record through the write stage, as **Execute Forge** would, and writes nothing. Its results say _Simulation, nothing was written_, how many records a real run would insert, and how many gaps it found against the target; **Back to Review** takes you to them.
3. **Read the Automation and Gaps rows.**
   - **Automation** lists what the target runs on the records the run writes: flows, processes, workflow rules, Apex triggers, assignment rules and duplicate rules, with what sends an email or a text message marked and, where a flow's start condition leaves out the users who hold a custom permission, that permission. When the user the run writes as does not hold it, the row names the smallest permission set of the target that holds it, when there is one, with the command that assigns it, to copy: SandForge never runs it. The row also says what may refuse a removal of the run's records: a flow before a delete, an Apex trigger on one, records that lock past Draft. It counts what fires on insert. A real run asks you in VS Code to confirm what fires on insert and update before it writes anything.
   - **Gaps** lists what the target would refuse or change in the rows: a picklist value, a field only the target requires, a text longer than its field, a validation rule, and more. Each gap is read from the target's metadata as Review opens, or found by a simulation or a rehearsal, and comes with the decisions it allows among these: map the value or the record type, leave it empty, set a default, cut the text, leave the object out, or leave it as it is. The row counts the gaps that will refuse rows and have no decision yet.
4. **Emails and phone numbers are neutralized by default.** Whether the run anonymizes or not, every email address is written under `.invalid` and every phone number as a fictional one, so that what the target's automation sends to them reaches no one, and a run asks first when the target would deliver its emails to anyone else, the records' owners or an address an alert names. **Keep emails and phone numbers as they are**, on the Forge page, turns that off, with a warning. The results say what was neutralized, field by field.
5. **Rehearse when the target has validation rules or triggers.** A simulation checks the rows against the target's fields; it does not run the target's validation rules or triggers. **Rehearse**, beside **Simulate**, has the target itself judge the rows, in calls it rolls back whole: every row when the run creates 200 or fewer, otherwise one row for each object, record type and set of filled fields. You confirm the calls it costs in VS Code first, and that confirmation names what a rollback cannot take back: platform events published immediately and callouts already made. What the target refused goes to the Gaps row.
6. **Remove a run from Results.** **Remove the records this run created** deletes them from the target, children before their parents, into its recycle bin; its confirmation lists what the target runs as they are deleted. Records the run linked to, which the target already held, are kept, and so is a record that records staying in the target depend on; a record changed since the run is kept unless you include it. The runs under **History**, and under **Older runs** once they leave that list, offer the same removal.

![Forge Review — the Gaps row with two gaps decided and one still refusing rows, above the Automation row](../assets/screenshots/forge-review.png)

---

## What's Next

Now that you are up and running, explore the full capabilities of each module:

- [Forge](forge-quickstart.md) -- Record-scoped clone: populate a sandbox from a real record and its relationship graph; the [Forge reference](forge-reference.md) says what a run checks, writes and keeps
- [Autopilot](modules/autopilot.md) -- Whole objects from one org into another, in dependency order, optionally masked
- [Frozen Dataset](modules/frozen-dataset.md) -- Extract once, pseudonymize, replay the same set after every refresh
- [Seed](modules/seed.md) -- Built-in templates for an empty org, generated data of your own (Faker or AI), CSV import, and org-to-org copy, with dependency resolution
- [Sync](modules/sync.md) -- Org-to-org data synchronization with field mapping and conflict resolution
- [Monitor](modules/monitor.md) -- Real-time org health, API limits, and job tracking
- [Compare](modules/compare.md) -- Metadata diff, permission set and profile presence, and five Organization settings
- [DataOps](modules/dataops.md) -- Backup, restore, anonymization, data subject requests, cleanup and a data-quality scan
- [Back into service](modules/recovery.md) -- After a sandbox refresh, the steps that bring it back into use: its users, the masking of production's data, the checkpoint of before, and what still names production
- [Automation](modules/automation.md) -- Visual pipeline builder: backups, comparisons, checks, notifications, started by hand, on a schedule or on a sandbox refresh
- [AI Assistant](modules/ai-assistant.md) -- Chat, NL2SOQL, pipeline drafts and Seed's AI rules on your own Anthropic key, what each sends, and what works with AI off

Running SandForge from a pipeline? [Command line & CI](../ci-examples/README.md) lists the ten scripts and the CI examples.

Have questions? Check the [FAQ and Troubleshooting](faq.md) guide: which tool copies your data, and how to undo what a run wrote.
