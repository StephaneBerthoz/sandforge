## Führen Sie dieselbe Befüllung in einem Terminal aus

Was das Panel ausführt, führt `npx sandforge` ohne den Editor aus: in einem Terminal, einem Skript oder einem CI-Job. Die Zeile unten füllt eine Org mit **CRM-Starter**, wie es das Panel getan hat. `npx` braucht Node.js 20.19 oder neuer, und die Org wird über ihren Alias in der Salesforce CLI benannt (`sf alias list` listet sie auf).

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. Fügen Sie die Zeile in ein Terminal ein, mit dem Alias der Org anstelle von `<alias>`: Als Probelauf schreibt sie nichts und sagt, was sie schreiben würde.
2. Führen Sie sie ohne `--dry-run` erneut aus: Sie schreibt, und **Berichte** listet den Lauf neben denen des Panels auf.
3. Die Ergebnisse von Forge geben die Zeile ihres Klons auf dieselbe Weise: **Befehlszeile kopieren**.

[Berichte öffnen](command:sandforge.openReports)

> Dieser Schritt ist erledigt, sobald ein außerhalb des Editors gestarteter Lauf auf diesem Rechner erfolgreich war; ein Probelauf, der nichts schreibt, zählt nicht.
