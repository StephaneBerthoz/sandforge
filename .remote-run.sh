cd packages/extension && npx vitest run --exclude 'src/bridge/handlerErrorChannels*.test.ts' --shard=1/2 2>&1 | grep -vE "^ ✓|^stderr|^stdout|^$" | tail -120; exit ${PIPESTATUS[0]}
