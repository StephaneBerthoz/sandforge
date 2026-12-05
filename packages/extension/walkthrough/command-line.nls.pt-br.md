## Execute o mesmo preenchimento em um terminal

O que o painel executa, o `npx sandforge` executa sem o editor: em um terminal, um script ou um job de CI. Os resultados do Seed dão a linha da execução que mostram, com o alias da org e o modelo dela: **Copiar a linha de comando**. O `npx` exige o Node.js 20.19 ou posterior, e a org é indicada pelo alias dela na Salesforce CLI (`sf alias list` lista os aliases). Com o **Kit inicial de CRM**, por exemplo, a linha fica assim:

```
npx sandforge seed --dry-run --target <alias> --template prebuilt-crm-starter
```

1. Nos resultados do Seed, **Copiar a linha de comando**, e cole-a em um terminal: como simulação, ela não grava nada e diz o que gravaria.
2. Execute-a de novo sem `--dry-run`: ela grava, e **Relatórios** lista a execução ao lado das do painel.
3. Os resultados do Forge dão a linha do clone deles da mesma forma: **Copiar a linha de comando**.

[Abrir Relatórios](command:sandforge.openReports)

> Esta etapa é concluída assim que uma execução iniciada fora do editor tiver sucesso nesta máquina; uma simulação, que não grava nada, não conta.
