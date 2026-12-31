# The launcher and Home

The launcher is SandForge's way in, in the VS Code side bar; Home is the dashboard it opens in an editor tab. Both lead with the same next step, the hero. [Getting Started](getting-started.md) walks through a first fill; this page says what each part does.

## The launcher

After installation, VS Code shows SandForge's **launcher** in the side bar -- a narrow sidebar view, not a dashboard -- beside the Get Started walkthrough. From then on, a click on the SandForge flame in the VSCode Activity Bar (left edge) brings the launcher back and opens **Home** in an editor tab.

A window opens nothing of SandForge as it starts, except the first one after an update to a new minor version, which opens the launcher and Home on What's New (the `sandforge.showWhatsNew` setting turns that off). Everything starts here, and each module you pick opens in its own editor tab.

Top to bottom, the launcher gives you:

- **Home** -- Beside the SandForge mark: opens Home in a full editor tab.
- **Org switcher** -- The current org with a live status dot and its type badge (PROD, SANDBOX, SCRATCH...). Open it to list every registered org, jump to one in a browser, or pick **New organization...** at the bottom to go to Organizations. The org picked here, or on any page that picks one, is the one the status bar names and the pages open on, in a tab opened later too. When its session has ended, a page still opens on it and says so, and never takes another in its place; once it is removed, a page asks for one. It is kept with the workspace: a window reloaded opens on it. While none was ever picked, SandForge takes the default org of the Salesforce CLI, else the first one connected.
- **Connect your first org** -- Shown while no org is registered, in place of the hero: **Import up to N orgs from Salesforce CLI**, N being the orgs the CLI holds an authorization for (the import keeps those whose session still holds), and **Log in with your browser**. Each opens Organizations and starts that way of connecting. When the CLI holds no org, the browser login comes first. When it holds a scratch org or a Developer Edition org, **Import and fill \<name\>** comes first, with its type badge: it imports that org alone and opens Seed on its fill, as **New in your CLI** does below. A scratch org is offered before a Developer Edition. When the CLI holds none, **Get a free Developer Edition**, under the buttons, opens Salesforce's sign-up page in your browser.
- **New in your CLI** -- Once an org is registered, an org the Salesforce CLI holds and SandForge does not, taken by its file and its host for a scratch org or a Developer Edition org, the newest first, read from the CLI's files without calling any org. A sandbox is never offered there: it may be a copy of production, and Import from Salesforce CLI lists it. Nor is a Dev Hub, which holds your own work. **Import and fill** imports that org alone, selects it and opens Seed on its fill once it says it is a scratch org or a Developer Edition; any other org, or one that does not say, is imported and selected, not filled. **Not now** hides it in this launcher. A scratch org past its date is never shown, and nothing is imported before the click.
- **Hero** -- The one thing to do first, read from the registered orgs and from what the selected org has received: [the hero](#the-hero) says which.
- **Favorites** -- Only shown once you star something. Every module in the groups below has a star button.

The modules come next, in five groups named by what they are for, always in this order and never folded. Hovering a module says what it does.

- **Fill an org** -- Seed, Frozen Dataset. Under them, **Test data for an Agentforce agent** opens Seed on its scenario packs.
- **Copy between orgs** -- Forge, Sync, Autopilot, SFDMU Import. While fewer than two orgs are connected, **Needs a second org** under them opens Organizations.
- **Protect and restore** -- Back into service, listed once a sandbox is registered, then Checkpoints and DataOps.
- **Watch and compare** -- Monitor, Compare Org, Reports.
- **Automate** -- Automation, AI Assistant. Under them, **Use SandForge from your AI agent** opens in place: in VS Code, first **Add to VS Code for GitHub Copilot**, which opens VS Code's own page to add the server; then the line that adds SandForge's [MCP server](mcp.md) to Claude Code and the entry of a project's `.mcp.json`, each with a button that copies it. In a window open on WSL, SSH, a container or a codespace, that button is not there: add the server with **MCP: Open Remote User Configuration** in the Command Palette, as [the guide](mcp.md) says.

At the foot:

- **Activity** -- The operation in flight, or else the last one to finish: its module, with what it did where the module does several things, how it ended and when, on one line. A click opens its module, where a failed run says why.
- **Tools** -- Organizations, Settings, Help, side by side.

![Launcher — the SandForge mark and Home, the current org, the hero, and the modules in five groups by what they are for, in the VS Code sidebar](../assets/screenshots/launcher.png)

## The hero

The launcher, Home and the tour lead with the same step, the first of these that holds:

1. **Bring \<alias\> back into service** -- once SandForge has noticed the refresh of a registered sandbox, with when it was refreshed and how many of its steps are done. It opens Back into service on it, until every step is done; the selected sandbox comes first, else the one refreshed last.
2. **Reconnect \<alias\>** -- when the selected org's session has ended, or no org is connected. It opens Organizations and reconnects that org at once. When its login has ended, the browser sign-in opens there, filled in for the org.
3. **\<alias\> holds production's data** -- when the one org connected is a Partial Copy, a Full sandbox, or one you marked **Staging**. It opens Back into service on it, which masks it before anything is filled or tested there.
4. **Fill \<alias\> with demo data** -- with one sandbox, scratch org or Developer Edition org connected, no other, and no Dev Hub; with several, when the org selected is a scratch org or a Developer Edition no run of SandForge wrote to, and no Dev Hub, which holds your own work. An import of several orgs selects its scratch org, else its Developer Edition, when no org was selected, and never a Dev Hub. Home says why that org comes first and, when several could be filled, lets you choose another before Seed opens. A production org, a copy of production, a Dev Hub and a sandbox whose kind SandForge has not read yet are not in that list; when such a sandbox is the one org connected, its fill says that it may be a copy of production. It opens Seed on it: on **Generate data** with the org's own custom objects that hold no record ticked, when it has any, else on the confirmation of CRM Starter.
5. **Forge** -- from two connected orgs, the orange button, straight into the record-scoped clone journey, which copies from one org into another.
6. **Add the sandbox to fill** -- with production orgs alone, or a Dev Hub alone. It opens Organizations on the browser login: Forge copies that org's records into a sandbox, and never writes to production.

The fill moves on once it is done. The hero reads what the org has received: its last run that wrote, as this machine recorded it, and its latest checkpoint. While that is read, no hero shows.

- Once a fill of that org has succeeded -- its last run that wrote, a Seed or a Frozen Dataset load --, the hero offers **Take a checkpoint of \<alias\> before you test**, which opens Checkpoints on it.
- Once a checkpoint is taken after that fill, it becomes **Checkpoint of \<alias\> taken \<age\>**, with **Rewind…** and **Fill again**. A test, a rewind or a removal of the fill keeps that line while the checkpoint is there; a new fill asks for a checkpoint again.
- With no checkpoint, a removal of the fill brings **Fill \<alias\> with demo data** back.

## Home

Home opens:

- with **Home**, beside the launcher's mark;
- with a click on the SandForge item of the status bar once an org is registered (Organizations before that);
- with **SandForge: Open Home** in the VS Code palette;
- inside a SandForge panel, with the `G` then `H` chord, and from the SandForge command palette on `Ctrl+K` (`Cmd+K` on macOS). That palette is SandForge's own, distinct from the VSCode palette on `Ctrl+Shift+P`.

It shows:

- **The hero**, its first tile, by [the rule above](#the-hero). While no org is registered, it is **Getting started**, alone on the page: **Import from Salesforce CLI**, **Log in with your browser**, **Get a free Developer Edition**, and a line on what comes next. Nothing below it shows until an org is registered.
- The reason, under **Fill \<alias\> with demo data**, and under Forge when the source holds data to clone, with what was counted in each org, its own custom objects among it. The fill is said to a sandbox, scratch org or Developer Edition org holding fewer than 50 accounts, contacts, opportunities, cases and leads each, and fewer than 50 records of each of its own custom objects -- a new Developer Edition and its sample data --, or to one some of whose own custom objects hold no record at all. Under a fill offered to an org that holds more, the counts stand alone.
- **The runs of the week** that wrote to the selected org, under the tiles, once a run of it is on record, as this machine recorded them, from the panel, the command line, an MCP tool or a pipeline. A verification, a take of a checkpoint or a run stopped before it wrote is none, and a sandbox refreshed since it was registered keeps its runs from before and after.
- **Org health**, beside them, which opens Monitor.
- **Connected orgs**.
- **Recent operations**, the runs in flight in this window said apart from the org's, each with its org and what it did where its module does several things: **Masking · DataOps**, **Restore · DataOps**, **Deletion · Forge**. A click on one opens its module.
- **Maskings that stopped**, once one did before its end on any registered org: its objects, its org, how many records it left with their values, and a button that opens Masking on that org, where each has **Resume** and **Abandon**.
- **Checkpoints**: the org's last checkpoint with **Rewind…**, or a word to take one, unless the hero says it already.
- **Use SandForge from your AI agent**, as the launcher gives it under **Automate**.
- **All modules**, in the launcher's five groups, each with what it does.
- **A `sandforge.yaml` tile**, when the open workspace holds one (outside `node_modules`). It gives the line that plans it on the selected org, `npx sandforge env plan --org <alias>`, the file at the root first, `--file` naming one that is not at the root; or the line that validates it, when no org is selected. The plan reads the org and writes nothing, and SandForge never reads nor writes the file itself ([Environments as code](environments.md)).

![Home — the dashboard the launcher's Home button opens](../assets/screenshots/home.png)
