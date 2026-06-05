import { describe, it, expect } from 'vitest';
import { describeServer } from './index.js';

describe('@kanban/server', () => {
  it('links against the shared domain package', () => {
    expect(describeServer()).toContain('@kanban/domain');
  });
});
