---
name: sandforge
description: Rules and recipes for running SandForge in Salesforce orgs, by its MCP tools or by npx sandforge. Use before a seed, clone, sync, masking, emptying, checkpoint or sandforge.yaml run, and before taking one back.
---

Read the guide whole before the first SandForge command: `${CLAUDE_PLUGIN_ROOT}/AGENTS.md`, the text `npx -y sandforge agents` prints. Its seven rules hold for the MCP tools too: a dry run first, shown to the person; never `--yes`, an `--accept-…` flag or `confirm` without them; every org by its `sf` alias.
