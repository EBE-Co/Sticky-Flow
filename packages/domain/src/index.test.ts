import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { DOMAIN_PACKAGE } from './index.js';

// Smoke test verifying the workspace toolchain (Vitest + fast-check + TS) runs.
describe('@kanban/domain toolchain', () => {
  it('exposes a package marker', () => {
    expect(DOMAIN_PACKAGE).toBe('@kanban/domain');
  });

  it('runs fast-check property checks', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => {
        return a + b === b + a;
      }),
      { numRuns: 100 },
    );
  });
});
