# Monitor

Track your Salesforce org health, read when the dashboard opens, on each refresh, or every 30 seconds with auto-refresh on. Monitor shows API limits consumption, active jobs, storage usage, alerts, trend analysis, and predictive analytics -- all in a single dashboard.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.monitor in packages/webview/src/i18n/locales/en.json -->

## How to

1. If the page shows Select an org to monitor, click the org you want to watch.
2. Read the Health Score, then the Org Health Check panel below: the four signals it averages.
3. In Recent Apex Jobs, click Failed to keep only the failed jobs, grouped by Apex class.
4. Click the arrow beside Governor Limits to list every limit, the most used first.
5. Click the clock button, Auto-refresh, to read the org again every 30 seconds.

**Tip:** Trends stays empty until SandForge has kept two snapshots of the limits; it keeps at most one per 15 minutes, for 7 days.

<!-- how-to:end -->

## Quick Start

1. Navigate to **Monitor** from the sidebar
2. Click the card of a connected org in the empty state; once an org is shown,
   the org picker in the header switches to another one, whose figures are read
   before any is shown: none of the last org's stays on screen under its name,
   and an org that cannot be read says so with a Retry
3. The dashboard loads with KPIs, trends, jobs, and governor limits; the header
   says how long ago the data was read, in the interface language, and past two
   minutes a badge says it again with Refresh now
4. Click the refresh button to pull the latest data, or enable auto-refresh for continuous monitoring.
   A refresh re-reads the KPIs, trends, jobs, limits, live operations and the
   org health check. The storage, API usage, deployments, error logs and
   sandbox refresh panels read their data when the page opens and when another
   org is selected, not on a refresh

## Features

### KPI Overview

The top row shows five key metrics at a glance:

- **Health Score** -- the score of the Org Health Check (see below), out of
  100, on a radial gauge in the colour and under the name of its status:
  healthy, degraded or critical. When none of its signals could be read, the
  tile says Not read instead of drawing a score. Home's health card and
  `sandforge monitor` show the same score.
- **API calls, last 24 h** -- The API requests the org has used of its allocation, with a progress bar. Salesforce counts them over a rolling 24-hour window, so no hour of the day resets them, and the card says so. Includes a prediction warning when approaching the limit.
- **Data Storage** -- Storage used vs. allocated, in MB for a small org and in GB for the others, with usage percentage.
- **File Storage** -- File storage used vs. allocated, in the same units, with usage percentage.
- **Alerts** -- Active alert count with severity-based coloring.

### Org Info Panel

A compact panel below the KPIs showing:

- Org name, ID, edition, instance, and API version
- Release name and upcoming release info
- User count, custom object count, Apex class count, and Flow count
- Namespace prefix, creation date, pod name, and datacenter. The creation date
  is left out on a sandbox: the date a sandbox answers with is not its own — a
  refresh copies it, and two sandboxes of one production org answer the same
  instant
- Hyperforce indicator badge

### Live Operations

When a run that writes to an org is in progress — Seed, Sync, a Forge clone
or the removal of the records one of them created, a record clone, a CSV
import, a Frozen Dataset load or removal, an Autopilot run, a DataOps backup, restore, masking run,
cleanup delete or erasure, a pipeline run, a real-time session — a Live
Operations panel lists it, showing (a Sync simulation and a Forge rehearsal
are listed too):

- Each run's module, progress bar and current step, and its records and
  records per second where it counts them: a Frozen load goes by phases and
  shows none while it runs
- What each run is called and the step it is at, those of a simulation, a
  rehearsal and a removal included, in the language of the panel; the log and
  the audit trail keep them in English. A step says all its line does: what was
  written, refused and not sent, why records were held back, left out or written
  without a value, why an object was skipped, and how a load ended. What an org
  answered stays in its own words
- A Cancel control, which stops the run, scheduled syncs included. When the
  extension cannot find the run, a notification says so
- How a run ended — succeeded, partial, failed with its error, or cancelled —
  written on its row for a short while after it ends, with the last step it was
  at and the records it handled: written, read or deleted, refused, or found in
  the org and kept, out of those it had when it did not reach its end and knows
  how many. A simulation, and a run that stopped on an error before it could
  count, keep the count of their last progress, and a pipeline counts its steps.
  Partial is a run that ended with part of its work not done, as its results
  say: records the org refused, a backup stopped at its cap, a pipeline that
  carried on past a failed step. Home and the side panel list it the same way.
  A Seed, a CSV import, a clone or a Sync that stops by itself, because the
  disk refused a line of the run's file, is partial, or failed when it had
  changed nothing in the org, with that reason and what to do before the next
  run: only a run someone stopped is cancelled. A call sent whose answer never
  came back counts as a change, as the org may hold its records. The run's
  results and its History say the same

A Sync run, started from its page or by a schedule, a Forge clone or its
simulation, and an Autopilot run also offer Pause and Resume here, the ones of
their page: Pause holds the run before its next object or batch, and it is
listed as paused until it is resumed, from either place, its page open or
closed; each place says what the other did. Its Cancel still stops it. No other
run can be paused here, and neither can a Sync simulation, which offers Cancel
alone.
The list follows the runs as they go: the extension sends it again whenever it
changes — a run that starts, its progress, its end — at most twice a second,
without asking the org anything, so a run started after the Monitor opened is
listed, and one that ended no longer offers a Cancel. It is read again too on a
dashboard refresh and after a Cancel, a Pause or a Resume.

Background operations do not survive a reload. The extension keeps the list in
memory only, so after a window reload or an extension host restart the panel
no longer shows a run that was in progress and cannot cancel it.

### Records by Object

Record counts per object, not megabytes, and not data storage:

- The 20 objects that hold the most records, largest first, read from the
  org's Record Count API (`/limits/recordCount`, labels from
  `EntityDefinition`), with how many objects hold records in all
- Every object the org counts is in the list, setup and log objects included
  (object and field permissions, login history, the setup audit trail), and
  these often lead it; the panel says so. What uses data storage is the Data
  Storage tile
- A donut chart of the ten largest and a table of all of them, each with its
  share of the records counted
- The same list feeds the anomaly scan's object dropdown

### Trends and Charts

- Trend charts for the key limits: daily API requests, data and file storage,
  daily Bulk API batches, Bulk API 2.0 query jobs and async Apex executions,
  each named in the interface language; a limit SandForge does not name keeps
  the API name Salesforce gives it
- One snapshot of those limits every 15 minutes while the dashboard refreshes,
  kept for 7 days; the chart shows the last 24 hours or the whole week
- Direction, change and the predictions tile read the last 24 hours only, since
  most of those limits are daily counters that reset every day

### Jobs Table

Titled Recent Apex Jobs, with how many are active and **Export as CSV**:

- Active Apex jobs, Bulk API jobs, and scheduled tasks
- Status badges (running, completed, failed)
- Job type, object type, record counts, and timing
- A job created within the last day shows how long ago, in the interface
  language, with the exact date and time in a tooltip on that time; an older job
  shows its date and time
- The Created column header sorts the rows of every class group, newest or
  oldest first, and announces that order to screen readers
- While the dashboard is re-reading an org whose previous read found no jobs,
  the table shows placeholder rows rather than "No recent jobs", which would
  claim the org has none
- A stalled batch job links to the org's Setup › Apex Jobs page in Salesforce,
  where it can be aborted; SandForge does not abort jobs itself

### Governor Limits

An expandable section listing all Salesforce governor limits:

- Sorted by usage percentage (highest first)
- The limits Monitor keeps a trend of are named in your language, such as
  **Daily API requests** or **Data storage**, as its predictions name them, with
  the name Salesforce gives each on hover; the others keep that name
- Color-coded progress bars (green/amber/red)
- Critical limit badges highlighted at the top
- Anomaly scan button: statistical outliers, future dates, negative amounts,
  bursts where most of a date field's values fall less than a minute apart (a
  sign of bulk or automated creation), near-empty fields and duplicate names or
  emails over a sample of up to 500 records of one object. The dropdown next to
  the button chooses that object -- it starts on Account, then lists up to 20
  of the org's objects that hold records, largest first. Its last choice,
  **Other object…**, opens a field for any other object's API name, such as
  `Invoice__c`: the scan button stays disabled until the name starts with a
  letter and holds only letters, digits and underscores, 80 characters at most,
  and says why under the button when it does not. Selecting another org puts
  it back on Account, clears the name typed and drops the previous report. What
  a scan finds is listed under the button, folded limits or not, each finding
  with its field, its kind and its severity; a scan that finds nothing, or that
  fails, says so there too. A finished
  scan says how many records it read and the most a scan reads: 500, or 200 on
  an object with too many fields to name them all in the query. What it found,
  or did not, is about those records, not the whole object. Rules only -- no
  model, no key, and it works with AI off

### API Usage Breakdown

Sixteen API-related limits from the org's `/limits` endpoint, as far as the org
returns them: REST and Bulk API requests, Bulk API 2.0 query jobs and their
file storage, streaming events, async Apex executions, async report runs,
time-based workflow, SOQL queries, workflow, mass and single emails, published
platform events and standard-volume platform messages. Each row shows used
against maximum and the percentage used, most used first, with a warning badge
from 80% and a critical one from 95%. A `/limits` answer the dashboard read
less than 30 seconds earlier is reused.

### Recent Deployments

The 20 most recent deployments to the org, newest first, read from
`DeployRequest` through the Tooling API: who started each one, how many
components it carried, its status with the number of component errors, and
when it started.

### Error Logs

Apex debug logs whose status is not `Success`, read from the org's `ApexLog`
records: up to 50, newest first, from the last 24 hours. Every reading covers
the whole 24 hours again, and when they hold more than 50 logs the panel says
the list stops there. Each row shows when the log started, its status, the
operation that wrote it and the user; the header counts the rows, and the
first three statuses are counted above the table. Only debug logs the org
holds are listed.

### Sandbox Refreshes

The 20 most recent `SandboxProcess` records, one per sandbox creation or
refresh: sandbox name, status, the date the process was created and its
description. A "Refresh in progress" badge shows while a copy is queued,
sampled, built or suspended, waits for an admin to activate it, or is being
activated. A status Salesforce does not document is shown as `Unknown` and is
never taken for a completed refresh. `SandboxProcess` exists only on an org
that manages sandboxes, such as production: on an org that cannot query it,
such as a sandbox, the panel says the org keeps no refresh history to read, and
the org is not asked again in the same session.

A sandbox cannot list its own refreshes, but a refreshed sandbox is a new org:
it answers with another org id under the same username. SandForge reads the org
id each registered sandbox answers with — on every new connection, and from the
`Organization` row when this panel opens or the dashboard refreshes — and keeps
the last one. When it changes, the panel lists the refresh under "Refreshes
SandForge noticed", VS Code shows a warning with a **Bring back into service**
button, which opens Back into service on that sandbox, and SandForge drops what it held
about the old org: the pooled connection, object describes, Forge discovery
graphs, and the Monitor's org info, limits and trend history. A Frozen Dataset
verification refuses to run against a target refreshed since its last load. A
refresh a production org's history shows completing is recorded the same way on
the registered sandbox it names. A saved pipeline whose Sandbox Refresh trigger
names that sandbox is started then (see [Automation](automation.md#triggers)).

The newest refresh noticed carries two buttons: **Bring back into service…**
opens [Back into service](recovery.md) on the sandbox, the steps that make it usable again
(its users, the masking of production's data, the checkpoint to replay); and
**Automate after each refresh…** opens Automation on its Sandbox Refresh
Post-Processing template, a pipeline that runs those steps after each refresh.
An older refresh carries neither: the one after it replaced what it copied.
While that newest refresh was noticed within the last 7 days, a band at the
top of the dashboard says which sandbox was refreshed and when, with the same
two buttons, until its recovery is finished on the Back into service page.

### Org Health Check

Computed by the extension on each dashboard refresh and sent with the rest of
the dashboard: its score is the one the Health Score tile shows. Four signals,
each scored out of 100 from the same bands as its badge: 100 while it is OK,
from 100 down to 50 through its warning band, under 50 once critical:

- API limits: daily API requests used, from `/limits` -- a warning above 60%,
  critical above 80%
- Storage: data storage used, from `/limits` -- a warning above 70%, critical
  above 85%
- Jobs: failed jobs among the 50 most recent `AsyncApexJob` rows the refresh
  reads -- a warning from one, critical above five, 0 from ten
- Recent errors: the `ApexLog` rows of the last 24 hours whose status is not
  Success, counted by the refresh itself -- a warning above three, critical
  above ten, 0 from twenty

The score is the average of the scores of the signals that could be read, and
the badge its status: healthy from 80, degraded from 50, critical below, and
never better than the worst signal read -- one critical signal makes the org
critical, one warning degraded. An org whose four signals are OK scores 100. A signal whose data cannot
be read is left out of the average, and the badge says unknown when none could
be read. Failed Jobs shows the number of failed jobs, with how many of the
latest jobs they were counted among (at most 50); Recent Error Logs shows the
number of error logs. Each says "not read" when its rows cannot be read.

### Alerts Panel

Shown with Time-to-Limit Predictions while an alert is active or acknowledged,
or a prediction exists:

- Built-in alerts at fixed thresholds, checked each time the dashboard reads the
  org's limits: critical from 90% of the limit for daily API requests and async
  Apex executions and from 85% for data and file storage, warning from 80% for
  daily workflow emails. One limit of one org is one alert, at the value last
  read, for as long as it stays over its threshold: it notifies again only after
  15 minutes (API requests, async Apex) or 30 (storage, workflow emails), and no
  more once acknowledged. It is resolved, and leaves the panel, at the first
  read back under the threshold; a dismissed one comes back after the same time
  if the limit is still over. No setting or control changes the thresholds
- Active alerts with timestamps, value and threshold, each with **Dismiss**, and
  **Acknowledge** until it is acknowledged
- Integration with the notification system

## Tips

- Enable auto-refresh (clock icon) during long-running operations to keep the dashboard current
- Expand Governor Limits when troubleshooting API limit errors
- Use **Scan anomalies (Account)**, beside Governor Limits, to catch unusual
  patterns in your org data -- one object per run, so pick the object in the
  dropdown, or choose Other object… and type its API name, before scanning: the
  button then names it
- Critical job insights appear as red banners at the top of the dashboard -- act on those first
- API limit predictions show hours remaining before the daily limit is reached
