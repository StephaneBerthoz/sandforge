# Connecting orgs

Every SandForge panel works on the orgs registered on its Organizations page. [Getting Started](getting-started.md) connects the first one from the launcher; this page has every way in, and what an org's card says once it is there.

## The Organizations page

1. Open **Organizations** from the tools at the foot of the launcher, or pick **New organization...** at the bottom of the org switcher
2. The Organizations page shows a connection banner with its two ways to connect, Username/Password, JWT and Device Flow folded under **More methods** (JWT and Device Flow need a connected app of your own). As the page opens it says when it finds no Salesforce CLI it can run on this machine, or one too slow to answer, which Import from Salesforce CLI and Log in with your browser both run on ([below](#when-the-salesforce-cli-does-not-answer)):
   - **Import from Salesforce CLI** -- Imports orgs already authenticated via Salesforce CLI, listed to tick when it holds more than one (fastest option)
   - **Log in with your browser** -- Asks which kind of org you log in to, then opens Salesforce's login page in your browser: **Sandbox or scratch org**, or **Developer Edition or production**. The alias is optional: without one, the org is named by its own name, or its Organization Id, never by your username. The page waits up to two minutes for you to log in; **Cancel sign-in** stops the wait and the `sf` behind it, and you can start again at once
   - **Username/Password** -- Direct login with username, password, and security token, for older orgs: new sandboxes, scratch orgs and Developer Editions refuse it by default, and the form says so, with a button to log in with your browser instead ([below](#usernamepassword-is-ending))
   - **JWT** -- JWT bearer flow through `sf org login jwt`: the consumer key of a connected app or external client app that holds your certificate, a username pre-authorized on it, and the path of the private key file
   - **Device Flow** -- OAuth device flow: SandForge shows a code, opens the Salesforce page to enter it on, and waits up to ten minutes for your approval. It needs your own external client app with the device flow enabled
3. Click **Import from Salesforce CLI** to import your existing CLI-authenticated orgs. A CLI that holds one org has it imported; one that holds more has them listed to tick, each with its alias, user and host: scratch orgs, sandboxes and Developer Edition orgs start ticked, the others, taken for production, unticked, and only the orgs ticked are imported, each typed by what it says it is. When the CLI holds no org, the page says so and opens the Log in with your browser form instead
4. After the first org connects, a card offers to fill it with demo data (Seed on that org, as the launcher's **Fill** opens it) or to clone a record into it from another org (Forge). After an import of several orgs, it offers to fill the one the import selected, says why, and lets you choose another among the scratch orgs, Developer Edition orgs and sandboxes it can fill: never a production org, a copy of one, or a sandbox whose kind is not read yet. It never offers to fill a Dev Hub, which holds your own work. A Partial Copy, a Full sandbox or one you marked **Staging** is offered **Bring \<alias\> back into service** in place of the demo data
5. Once connected, your org appears as a card with its alias, type badge, and status dot; the card of the current org, the one every panel works on, reads **Current org**, and a sandbox whose refresh SandForge noticed offers **Bring back into service**, which opens Back into service on it. The badge reads PROD, SCRATCH or DEVELOPER (a Developer Edition org), STAGING (a sandbox you marked **Staging** in its **Edit** dialog, where Production Guard asks before every delete), the kind of a sandbox (DEV, DEV PRO, PARTIAL or FULL, or SANDBOX when the kind is not known; read as the sandbox connects and as the first SandForge view of a window checks it, from the list of sandboxes of its production org when that org is connected too, else deduced from its data storage, which the card then says), or, for a sandbox or a Developer Edition org, an environment tag you gave it such as UAT or QA

> **Tip:** Forge refuses to write to a Production org, or to any org it cannot tell is a sandbox, a scratch org or a Developer Edition org; so do a Frozen Dataset load and Checkpoints. The writes of Seed, Sync, Autopilot and DataOps go through Production Guard, which asks for your confirmation before any write to a Production org and blocks DELETE there.

## When the Salesforce CLI does not answer

The page says which of the two it is: no `sf` was found, with a link to Salesforce's installer, or the `sf` found took more than 30 seconds to say its version, which its first start can.

**Check again** asks once more, and the page asks by itself when you come back to it. Just installed the CLI and it is still missing? Quit VS Code completely and open it again: this window started before the install, and keeps the PATH it had then. On Windows, SandForge also looks where Salesforce's installer puts `sf`, so the restart is often not needed.

When a connection still fails, the page links to [what to check](faq.md#cannot-connect-to-org), then to **Report this connection problem**, which opens the bug form on GitHub with the facts that find the cause and three questions to answer. Nothing is published until you submit it. For a CLI that is not found, the links come once you clicked **Check again** and it still is not.

## Reconnecting an org

An org whose session ended says so on its card. **Try Reconnect** there, and **Reconnect \<alias\>** on the launcher and on Home, ask the Salesforce CLI for that org alone: when its login is still good, the org is back at once. When the login has ended, the page says it and opens **Log in with your browser** filled in with the org's own login URL and its alias. A scratch org that Salesforce deleted has no login left: the page says it is gone, and to create a new one. The org keeps its colour, tags and Staging mark.

A session that ends in the middle of an operation, in any module, marks its card at once, and a notification names the org, the source or the target, with a **Reconnect** button. There is one for each org, which goes once the org is connected again. The health readings of **Monitor**, those of a pipeline's Pre-check and a **Real-Time** stream first ask the Salesforce CLI for a new session: the card says expired meanwhile, and the notification comes only when there is none to have.

## Login URL and My Domain

A sandbox or a scratch org logs in at `test.salesforce.com`; a Developer Edition, a Trailhead playground and production log in at `login.salesforce.com`. Log in with your browser has a button for each; Username/Password, JWT and Device Flow have them in **Login URL**. For an org that blocks both, pick **Custom domain (My Domain)…** and type its login URL, as Setup → My Domain shows it (for example `https://yourcompany--uat.sandbox.my.salesforce.com`).

A My Domain host (`*.my.salesforce.com`) and `*.force.com` or `*.cloudforce.com` hosts are accepted, the domain alone, with nothing after it. The page says why it refuses any other address before anything is sent, and the extension checks it again.

## Username/Password is ending

This way in uses Salesforce's SOAP `login()` call. Salesforce turned it off by default in new orgs, sandboxes and scratch orgs included, and removes it in Summer '27 for the API versions that still have it (31.0 to 64.0). A refusal does not mean that your password is wrong. Use **Log in with your browser**: the Salesforce CLI then keeps the session and refreshes it, and no password is typed in SandForge.

## JWT and Device Flow

JWT and Device Flow leave the session with the Salesforce CLI, as Import from Salesforce CLI does: SandForge adds the one org you signed in to, and the CLI refreshes its session from then on. For JWT, SandForge passes the path of the private key file to `sf org login jwt` and never opens the file; the path must be absolute.

The Salesforce CLI has had no device command since 2.119.8, and Salesforce blocks the device flow for the CLI's own connected app, so SandForge asks Salesforce for the code itself, then hands the approved session to the CLI with `sf org login sfdx-url`. The app must grant the `refresh_token` scope and accept the refresh token without the consumer secret, since the CLI refreshes the session with the consumer key alone.

Salesforce no longer lets a connected app enable the device flow, and from 30 November 2026 accepts it only from a local external client app with a localhost callback URL. **Cancel sign-in** stops the wait.

## An org on another Salesforce cloud

An org on another Salesforce cloud (for example Government Cloud Plus, on `salesforce.mil`) is added in two steps: authenticate it with `sf org login web --instance-url <url>`, then click **Import from Salesforce CLI**.
