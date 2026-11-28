import { z } from 'zod';

export * from './scan.js';

/**
 * Lifecycle of a scan (fetch + deterministic metrics).
 * Kept separate from the report lifecycle so metrics stay available even if the AI step fails.
 */
export const ScanStatusSchema = z.enum(['queued', 'running', 'completed', 'failed']);
export type ScanStatus = z.infer<typeof ScanStatusSchema>;

/** Lifecycle of the AI/rules report generated from a completed scan's metrics. */
export const ReportStatusSchema = z.enum(['pending', 'generating', 'completed', 'failed']);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;
