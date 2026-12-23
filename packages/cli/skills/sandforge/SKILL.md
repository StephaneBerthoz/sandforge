---
name: sandforge
description: Fill Salesforce sandboxes and scratch orgs with test data, copy records between orgs, mask personal data, and take back what its runs created, with SandForge's MCP tools or npx sandforge. TRIGGER when the person asks to fill or seed a scratch org, sandbox or Developer Edition org with realistic related records; copy a record and the records it needs from another org, to reproduce a bug; fill a sandbox with a sample of production that fits it; mask or anonymize personal data in a sandbox; empty objects or a whole sandbox; take a checkpoint before tests or a load, and rewind the org to it; undo what a run of SandForge created; apply a sandforge.yaml. DO NOT TRIGGER for creating, updating or deleting one record, SOQL queries alone, Apex test runs, metadata deploys, or any write to a production org.
---

Read the guide whole before the first SandForge command: run `npx -y sandforge agents`, which prints it for the version it runs. Its seven rules hold for the MCP tools too: a dry run first, shown to the person; never `--yes`, an `--accept-…` flag or `confirm` without them; every org by its `sf` alias.
