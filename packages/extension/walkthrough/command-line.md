## Run the same fill from a terminal

What the panel runs, `npx sandforge` runs without the editor: in a terminal, a script or a CI job. The line below fills an org with **CRM Starter**, as the panel did. `npx` needs Node.js 20.19 or later, and the org is named by its alias in the Salesforce CLI (`sf alias list` lists them).

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. Paste the line into a terminal, with the org's alias in place of `<alias>`: as a dry run, it writes nothing and says what it would write.
2. Run it again without `--dry-run`: it writes, and **Reports** lists the run beside those of the panel.
3. Forge's results give the line of their clone the same way: **Copy the command line**.

[Open Reports](command:sandforge.openReports)

> This step is done once a run started outside the editor has succeeded on this machine; a dry run, which writes nothing, does not count.
