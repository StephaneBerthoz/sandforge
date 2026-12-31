cd packages/extension && npx vitest run --shard=1/2 2>&1 | grep -E '×|FAIL|Tests |Test Files|rror:' | sort -u | head -80
