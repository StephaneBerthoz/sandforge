cd packages/extension && for c in tsconfig.test.json tsconfig.scripts.json tsconfig.smoke.json; do npx tsc --noEmit -p $c; echo "TSC $c $?"; done; npx vitest run src/modules src/bridge
