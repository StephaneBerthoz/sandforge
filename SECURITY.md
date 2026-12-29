# Security Policy

SandForge is a VS Code extension that handles Salesforce credentials,
sandbox data, and CI/CD pipelines. Reports of vulnerabilities are taken
seriously.

## Supported versions

Only the latest minor on the marketplace receives security fixes.

| Version | Supported |
| ------- | --------- |
| 1.95.x  | Yes       |
| < 1.95  | No        |

## Reporting a vulnerability

**Do not** open a public GitHub issue for security reports.

Email the maintainer: **stephane.berthoz@gmail.com**

Please include:

- A description of the issue and its security impact
- Reproduction steps (PoC, scripts, sample payloads)
- The version of SandForge / VS Code / Node you reproduced on
- Whether you would like to be credited in the changelog

You can expect:

- An acknowledgement within **5 business days**
- A triage update within **10 business days**
- A coordinated disclosure timeline once the severity is agreed
- A `Security` entry in `CHANGELOG.md` once the fix ships, with credit

## In scope

- Credential exposure (org tokens, secrets stored via the
  `vscode.SecretStorage` adapter)
- SOQL/SOQL-like injection in Forge / Clone / Seed paths
- Path traversal via CLI flags (`sandforge-clone`)
- CSP bypass in webview panels (nonce, sources, sandbox)
- Privilege escalation in pipeline steps (approval gate, conditional router)
- AI prompt injection via record-derived content
- Webview ↔ extension bridge: message spoofing, schema bypass
- The sf plugin of the `sandforge` npm package, its `init` and `sf doctor`
  hooks included

## Out of scope

- Vulnerabilities in upstream dependencies — please report those upstream
  (we will follow up if a fix is required on our side)
- Issues that require write access to the user's machine to reproduce
- Issues affecting unsupported VS Code versions (< 1.95)

## `npx sandforge`

Run `npx sandforge` only in a folder you trust: npx runs what the folder's
own `node_modules/.bin` holds under that name before it looks anywhere else.
Installed globally (`npm install -g sandforge`) or as the sf plugin,
SandForge starts the `sf` of your PATH, never one at the root of the folder
you are in.

## The sf plugin

The `sandforge` npm package installs into the Salesforce CLI as a plugin.
Salesforce does not sign it: sf takes a plugin's signature from Salesforce's
own site only, so it asks before it installs this one, unless its name is on
your allowlist (`sf plugins trust allowlist add --name sandforge`, then
`sf plugins install sandforge`). The allowlist trusts the name, whatever
version sf installs under it later.

What to check instead is where the package was built. From 1.80.0, each
version is published by this repository's `npm-publish.yml` workflow, by
OIDC and with npm provenance, which ties the version to the commit and the
run that built it: `npm view sandforge dist.attestations` shows it, and
`npm audit signatures`, in a folder where the package is installed, verifies
its registry signature and that attestation.

Once the plugin is installed, sf loads its `init` hook before every sf
command, SandForge's or not. The hook reads the command line: when the
command is one of SandForge's and `--help` or `-h` comes before any `--`, it
prints that command's own help, by running the package's
`bin/sandforge.mjs` with the same words, and ends sf on its exit code; for
any other command it does nothing. The commands themselves run in sf's
process, with the guards they have under `npx sandforge`.

`sf doctor` loads a second hook, which runs `bin/sandforge.mjs doctor --json`
and hands its answer to sf. sf writes it in `diagnosis.json`, and
`sf doctor --create-issue` puts its lines in the public issue it prepares:
the answer names no alias, username, URL or Organization Id.

## Webview hardening

- Scripts run only with the nonce generated for each render
  (`script-src 'nonce-…'`).
- Styles are allowed from the webview origin and `'unsafe-inline'`. The
  inline part cannot be dropped today: the dialog scroll lock inserts a
  `<style>` element at runtime, and the sparkline, the graph edge animation
  and one overlay render `<style>` blocks. Without `'unsafe-inline'` the
  policy blocks all four.
- `localResourceRoots` is the packaged `webview-dist` folder only, so a
  webview cannot load any other file shipped with the extension.

## Links into the editor

`vscode://StephaneBerthoz.sandforge/<page>` opens a page of SandForge, and
`/seed?template=<id>` Seed's confirmation of a built-in template
([the format](docs/links.md)). Anyone can write such a link, so it is read as
untrusted:

- The page is one of a closed list, the template one of those the extension
  ships. Anything else in the link is not read: no org, record, option or
  command.
- It runs the command that opens the page, and nothing more: no sign-in, no
  run, no write.
- It never leaves what a panel shows. A panel that went on to another page
  stays on it, with the run under way and its Stop, the key shown once or the
  draft it holds. In Seed, a confirmation, a wizard or a removal open from
  History is not replaced by the link's template. SandForge says what the link
  asked for, without a button to go there.
- Its text is repeated in no log, message or page: the page and the template
  are named by SandForge's own words for them.
- VS Code asks before it hands a link to an extension, until the user ticks
  "Do not ask me again". SandForge does not count on that question.

## Hardening references

- `changelog.md` `### Security` entries — historical security fixes
