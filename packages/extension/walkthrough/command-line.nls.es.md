## Ejecute el mismo relleno desde un terminal

Lo que ejecuta el panel, `npx sandforge` lo ejecuta sin el editor: en un terminal, un script o un job de CI. La línea siguiente rellena una org con el **Kit inicial de CRM**, como hizo el panel. `npx` necesita Node.js 20.19 o posterior, y la org se nombra por su alias en la Salesforce CLI (`sf alias list` los lista).

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. Pegue la línea en un terminal, con el alias de la org en lugar de `<alias>`: como simulación, no escribe nada y dice lo que escribiría.
2. Ejecútela de nuevo sin `--dry-run`: escribe, e **Informes** lista la ejecución junto a las del panel.
3. Los resultados de Forge dan la línea de su clonación de la misma forma: **Copiar la línea de comandos**.

[Abrir Informes](command:sandforge.openReports)

> Este paso está hecho en cuanto una ejecución iniciada fuera del editor ha terminado bien en esta máquina; una simulación, que no escribe nada, no cuenta.
