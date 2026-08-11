import { defineConfig } from 'vitest/config';

// DB-free unit suite: `npm run test:unit`, also the fast inner loop run by
// `python3 -B scripts/agent/check.py --profile task`.
// No globalSetup / setupFiles here, so it never needs Docker or Postgres.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
});
