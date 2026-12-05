## Relancez le même remplissage depuis un terminal

Ce que lance le panneau, `npx sandforge` le lance sans l'éditeur : dans un terminal, un script ou un job de CI. Les résultats de Seed donnent la ligne de l'exécution qu'ils montrent, avec l'alias de son org et son modèle : **Copier la ligne de commande**. `npx` nécessite Node.js 20.19 ou une version ultérieure, et l'org est désignée par son alias dans la Salesforce CLI (`sf alias list` les liste). Avec le **Kit de démarrage CRM**, par exemple, la ligne s'écrit :

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. Dans les résultats de Seed, **Copier la ligne de commande**, puis collez-la dans un terminal : en simulation, elle n'écrit rien et dit ce qu'elle écrirait.
2. Relancez-la sans `--dry-run` : elle écrit, et **Rapports** liste l'exécution à côté de celles du panneau.
3. Les résultats de Forge donnent de la même façon la ligne de leur clonage : **Copier la ligne de commande**.

[Ouvrir les Rapports](command:sandforge.openReports)

> Cette étape est faite dès qu'une exécution lancée hors de l'éditeur a réussi sur cette machine ; une simulation, qui n'écrit rien, ne compte pas.
