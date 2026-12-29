# Links that open SandForge

A link can open SandForge on the page your guide, your ticket or your post talks about. It opens the page and does nothing more: whoever follows it reads the page and presses the buttons.

Try one: [Seed, on CRM Starter](https://vscode.dev/redirect?url=vscode%3A%2F%2FStephaneBerthoz.sandforge%2Fseed%3Ftemplate%3Dprebuilt-crm-starter).

## Write a link

```text
vscode://StephaneBerthoz.sandforge/<page>
vscode://StephaneBerthoz.sandforge/seed?template=<template>
```

**Copy link**, on each built-in template of Seed's gallery, copies the link of that template, ready to paste: in the `https://` form below from VS Code and VS Code Insiders, in the editor's own scheme from another editor.

`vscode` is the scheme of VS Code. VS Code Insiders answers to `vscode-insiders`, and an editor built on VS Code to a scheme of its own.

GitHub removes a link that does not start with `https://`, and other sites may too. There, write the link through Microsoft's redirect page, encoded in its `url`. It serves VS Code and VS Code Insiders, no other editor:

```text
https://vscode.dev/redirect?url=vscode%3A%2F%2FStephaneBerthoz.sandforge%2Fseed%3Ftemplate%3Dprebuilt-crm-starter
```

### The pages

| Path          | Opens             |
| ------------- | ----------------- |
| `/home`       | Home              |
| `/monitor`    | Monitor           |
| `/seed`       | Seed              |
| `/sync`       | Sync              |
| `/forge`      | Forge             |
| `/checkpoint` | Checkpoints       |
| `/recovery`   | Back into service |
| `/frozen`     | Frozen Dataset    |
| `/autopilot`  | Autopilot         |
| `/compare`    | Compare Org       |
| `/dataops`    | DataOps           |
| `/automation` | Automation        |
| `/migration`  | SFDMU Import      |
| `/ai`         | AI Assistant      |
| `/orgs`       | Organizations     |
| `/reports`    | Reports           |
| `/settings`   | Settings          |
| `/help`       | Help              |

Without a path, the link opens the launcher.

### Seed's templates

| Path                                               | Opens the confirmation of  |
| -------------------------------------------------- | -------------------------- |
| `/seed?template=prebuilt-crm-starter`              | CRM Starter                |
| `/seed?template=prebuilt-sales-cloud-starter`      | Sales Cloud Starter        |
| `/seed?template=prebuilt-service-cloud-starter`    | Service Cloud Starter      |
| `/seed?template=prebuilt-leads-activities-starter` | Leads & Activities Starter |
| `/seed?template=prebuilt-minimal-demo`             | Minimal Demo               |

A template you saved is on your machine alone, so no link opens it: share its file, with **Export…** ([Seed](modules/seed.md)).

## What a link cannot do

A link names a page and a template, nothing else. An org, a record or an option written in it is not read. It signs in to no org, starts no run and writes nothing.

The page opens as it does from the launcher, and reads what it reads then. On a template, Seed proposes the org it would propose from its gallery, and reads what that org runs when records are created. Check the org and the counts; nothing is written before you click **Start seeding**.

## What the reader sees

- **A question first.** VS Code asks before it opens a link in an extension. **Do not ask me again** is undone with **Extensions: Manage Authorized Extension URIs...** in its Command Palette.
- **SandForge is not installed.** VS Code offers to install it, then opens the link.
- **No org is connected.** Seed shows how to connect one, and keeps the template: it opens once an org is connected, or when you go back to Seed from Organizations.
- **Something is open in Seed**: a confirmation, a wizard, a run, a removal under History. It is kept, and Seed says that a link asked for a template. Finish or go back, then open the link again.
- **The panel went on to another page.** A panel can show another page than its own: Checkpoints in Seed's panel, after **Take a checkpoint now**. It stays there, a run under way with its **Stop**, and a notice says what the link asked for. When you are done, go back to the panel's own page from the top of the panel, or to any page from the command palette (`Ctrl+K`), then open the link again.
- **Several windows are open.** The one used last answers. In a window open on WSL, SSH or a container, SandForge has to be installed there.
- **The folder is not trusted.** SandForge does not run in a folder you have not trusted, and VS Code may offer to install it again. Run **Workspaces: Manage Workspace Trust**, trust the folder if you know where it comes from, then open the link again.
- **The link names a page or a template this version does not have.** The launcher or Seed opens, with one sentence that says so.
