# Reports

Execution reports and success rates from your Forge and Sync run history, an audit trail of every run that writes to an org, and the data lineage of the records each run carried. Reports reads what SandForge kept on this machine and writes nothing to an org.

The audit trail lists the runs of the panel and those of the command line beside them: every `sandforge` command that writes — a seed, a sync, an Autopilot copy, a clone, an emptying, a cleanup, a Frozen Dataset load, a masking, a rewind, a run of `sandforge users` and its removal, the steps of `sandforge pipeline run` — adds its entry to this machine's trail on disk, in `audit/` of the folder `SANDFORGE_JOURNAL_DIR` names, or of `~/.sandforge`, a JSON line each, its owner's alone to read. Each entry says where its run was started: **VS Code panel**, **Command line**, **MCP tool** for a tool an AI agent called through `sandforge mcp`, or **Pipeline**; the CSV export says it in its last column, **Started from**. `sandforge audit --org <alias>` lists the same lines in a terminal, `--json` as JSON, and exits 1 naming a file of the trail it found and could not read, rather than say no run is recorded. A sandbox refreshed since it was registered keeps its runs together: those the command line filed under its new Organization Id are listed, counted and offered under the org the panel registered. An entry holds counts, names of objects, the orgs and the user as a hash, never a value of a record. A record the org took back itself because of what the run deleted -- the permission set license Salesforce takes back with the last permission set that needs it, as a run of `sandforge users` or its removal takes the set back -- is counted apart, **taken back by the org with what the run deleted** (`goneWithTheRun` in the JSON and the CSV), never among the deleted. Another machine's runs, a teammate's or a CI job's, are on that machine's disk, not here. Under what a run predicted would fire, the entry of a seed, a sync or a clone of the command line, of an MCP tool or of an environment says what the target did after it: **After the run, the target's automation made: Task: 20 · Apex jobs: Queueable: 1 (1 failed)**, or **After the run: not observed**; `sandforge audit` adds it to the run's line (` · after: Task: 20 made by automation, 1 Apex job(s) (1 failed)`). A run of the panel, a Frozen load and a pipeline step run in its own process keep no such read yet, and say nothing of it.

Above its three tabs, Executions, Audit trail and Data lineage, four figures: the runs listed, their success rate, their average duration and the entries the audit trail holds. **See in Reports**, on Sync's History, opens it on Executions, where Sync's runs are listed beside Forge's; on Automation's History, it opens the Audit trail, where the writes of each step are recorded.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.reports in packages/webview/src/i18n/locales/en.json -->

## How to

1. On Executions, click a Forge or Sync run to read its details below the list.
2. Open Audit trail to see every run that writes to an org, newest first.
3. Narrow the list with Filter by action, Filter by module or Filter by org.
4. Press View run on an entry to see on Data lineage where its records came from.
5. Press Export as CSV or Export as JSON to save the trail as filtered.

**Tip:** Reports writes nothing to any org; Export as CSV and Export as JSON save every entry the filters match, not only those shown.

<!-- how-to:end -->
