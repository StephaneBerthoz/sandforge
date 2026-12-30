# Test data for an Agentforce agent

An Agentforce agent is tested on records: a customer who writes in, the case they opened, the cases they had before and how those were resolved, the Knowledge article that answers them. Seed writes them from a **scenario pack**, records that agree with each other, and the agent's tests that ask about them, in a file the Salesforce CLI creates the tests from. No AI key is needed: the packs SandForge ships, and those you keep in your workspace, are compiled the same way every time, so a test that failed runs again on the data it failed on.

## What you need

- A sandbox, a scratch org or a Developer Edition org. Production Guard asks before the panel writes to a production org, and the command line refuses one.
- For the agent to answer from articles: Lightning Knowledge turned on in the org (Setup > Knowledge Settings), and an agent with a data library on Knowledge. Without Knowledge, or with a user who may not create an article -- it takes **Knowledge User** ticked on that user and Create on Knowledge in a permission set --, the articles are skipped and the rest is written: the confirmation says which of the two it is. The articles are published as the user the seed runs as: a user who may not publish articles leaves them drafts, which the results name.
- For the test file: an Agentforce agent in the org. Without one, the data is written and the file is not: create the agent, then write the file from the run.
- To create and run the tests: the Salesforce CLI's `sf agent test` commands, from a Salesforce DX project. SandForge never runs them.

## In the panel

1. **Seed** > **Test data for an Agentforce agent**, where the launcher's row of that name, under **Fill an org**, opens Seed: pick a pack -- online shop orders, broadband support or software support, in English, or one of your `*.sandforge-scenario.json` files -- and **Review** it. Each topic shows its article, the facts an answer has to say, and what customers say. **Edit as JSON** to change it; an edited pack is saved in the workspace before it is seeded.
2. **Continue**, pick the org: the confirmation says what the run writes there -- 10 accounts, 10 contacts, 30 cases with their comments and 6 articles by default --, the case statuses it writes them with, read from the org, whether the org has Knowledge, and whether your user may create an article in it. The seed's gates hold: data storage, the org's automation and the emails it would send, duplicate rules, then **Seed the scenario**.
3. On the results, **Agentforce test file**: pick the agent, match each topic of the scenario to one of its topics, with the actions it should take, and **Write the test file**. It goes to `specs/<agent>-<pack>-sandforge-testSpec.yaml` (`-ngtTestSpec.yaml` for Agentforce Studio) and never over a file there unless you say so. From a DX project, the page shows the two commands to run:

   ```bash
   sf agent test create --spec specs/<file> --api-name <name> -o <alias>
   sf agent test run --api-name <name> --wait 10 -o <alias>
   ```

4. Later, from **History**: the run's **Agentforce test file** writes the file once the org has an agent.

## From the command line

From the `sandforge` npm package, with Node.js 20.19 or later and no checkout:

```bash
npx sandforge seed --target <alias> --scenario retail-orders --dry-run
npx sandforge seed --target <alias> --scenario retail-orders
npx sandforge seed --test-file <run file> --target <alias> \
  --agent <agent API name> --topic damaged-parcel=<agent topic> --topic refund=<agent topic> ...
```

`--scenario` takes a pack's id -- `retail-orders`, `broadband-support`, `saas-support` -- or a pack file; `--scenario-seed <n>` draws other names, which a second run of the same pack in one org needs, or the URL names of its articles meet. `--test-file` without `--agent` lists the org's agents, their topics and actions. `npx sandforge seed --help` gives every option. From a checkout of this repository, once `pnpm install` and `pnpm build:shared` have run, `pnpm exec tsx packages/extension/cli/sandforge-seed.ts` takes the same options.

## From an AI agent

The [MCP server](mcp.md)'s `seed_run` takes a pack as `scenario`, its id or its file, and `scenarioSeed`, as `--scenario` and `--scenario-seed`: `dryRun: true` first, then the run, with `confirm`, the org's alias. Its answer names the run file the test file is written from, by `sandforge seed --test-file` above. No tool writes the test file, nor runs the tests.

## Drafting a pack from your own text

With AI on and an Anthropic key stored, **Draft from your own text** writes a pack from your description: a plan first, then one call per topic. What is sent: your text, its email addresses and phone numbers masked first -- **Show the text as it will be sent** shows it --, the language, and, for the org and the agent you pick, the Case picklist values and the agent's topic and action names. Never a record. **Stop** interrupts the call in flight; the topics already written are kept, and **Go on with the draft** writes the others. A draft the provider refused, for want of a key or of a network, keeps them too. It goes on while you are on another page: come back to **Draft from your own text** for its topics, or for the review of its pack. Your description and the topics stay until you close the panel. A draft is seeded only once it is whole, reviewed and saved.

## Limits

- **No promise of a pass.** SandForge writes the data and what the agent is expected to do. The verdict depends on the agent's configuration and on a model that varies: a test that fails can come from the agent, not from the data.
- **Credits.** Running the tests spends the org's Agentforce or Einstein credits. SandForge never runs them.
- **Articles.** One language, the pack's, which the org's Knowledge base must have. No data categories. The body goes to a long text or rich text field of `Knowledge__kav`; a Knowledge base turned on afresh has none, and the body goes to `Summary` instead, within its 1,000 characters, every fact of the article kept word for word. Once every record is written, SandForge publishes the articles and links each closed case to the article that answers it; the results say how many, and name any the org refused, left a draft. The agent's data library takes some time to index them. Once published, every internal Knowledge reader of the org sees them; the public channels stay closed.
- **Checkpoints.** A rewind does not delete the articles. Deleting what the seed created does, published or not.
- **The test file goes stale.** It names the cases the run wrote: once what the seed created is deleted, it points at cases that are gone, and the run's card says so; `--test-file` refuses to write it from such a run, exit `2`: seed the scenario again. A test you created in the org from it is yours to delete: `sf project delete source -m AiEvaluationDefinition:<name>`.
- **Emails.** An agent that checks a customer by email sends one during the tests. The contacts' addresses reach nobody, but they count against a Developer Edition's 15 single emails a day.
- **Not in this version.** Emails, messaging sessions, voice calls and chat transcripts: the last three need channels set up.
