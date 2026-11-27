import { ReportStatusSchema, ScanStatusSchema } from '@seo/shared';
import { describe, expect, it } from 'vitest';

// Proves the workspace wiring: the server can import schemas from the shared package.
describe('@seo/shared status schemas', () => {
  it('accepts the documented scan statuses only', () => {
    expect(ScanStatusSchema.options).toEqual(['queued', 'running', 'completed', 'failed']);
    expect(ScanStatusSchema.safeParse('done').success).toBe(false);
  });

  it('accepts the documented report statuses only', () => {
    expect(ReportStatusSchema.options).toEqual(['pending', 'generating', 'completed', 'failed']);
    expect(ReportStatusSchema.safeParse('running').success).toBe(false);
  });
});
