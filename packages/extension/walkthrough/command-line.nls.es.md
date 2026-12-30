## Ejecute el mismo relleno desde una terminal

Lo que ejecuta el panel, `npx sandforge` lo ejecuta sin el editor: en una terminal, un script o un job de CI. Los resultados de Seed dan la línea de la ejecución que muestran, con el alias de su org y su plantilla: **Copiar la línea de comandos**. `npx` necesita Node.js 20.19 o posterior, y la org se nombra por su alias en la Salesforce CLI (`sf alias list` los lista). Con el **Kit inicial de CRM**, por ejemplo, la línea es:

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. En los resultados de Seed, **Copiar la línea de comandos**, y péguela en una terminal: como simulación, no escribe nada y dice lo que escribiría.
2. Ejecútela de nuevo sin `--dry-run`: escribe, e **Informes** lista la ejecución junto a las del panel.
3. Los resultados de Forge dan la línea de su clonación de la misma forma: **Copiar la línea de comandos**.

[Abrir Informes](command:sandforge.openReports)

> Este paso está hecho en cuanto una ejecución iniciada fuera del editor ha terminado bien en este equipo; una simulación, que no escribe nada, no cuenta.
