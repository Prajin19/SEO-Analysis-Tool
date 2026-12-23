import {
  CreateScanRequestSchema,
  SCAN_LIST_LIMITS,
  ScanListResponseSchema,
  ScanSchema,
  ScanTrendsQuerySchema,
  ScanTrendsResponseSchema,
  type Scan,
  type ScanSummary,
  type ScanTrendPoint,
} from '@seo/shared';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { authenticatedOwner } from '../middleware/requireAuth.js';
import {
  parseObjectId,
  type ScanDocument,
  type ScanSummaryDocument,
} from '../models/scanRepository.js';
import type { ScanService, ScanTrend } from '../services/scanService.js';
import { parseRequest, sendJson } from './respond.js';

/**
 * HTTP handlers for scans: validate input, call the service, shape and validate the response.
 *
 * Every call passes the logged-in user as owner (these routes sit behind requireAuth), so a
 * user only ever sees and creates their own scans. Another user's scan is a 404.
 *
 * Express 5 forwards errors from async handlers to the error handler automatically.
 */

const ListScansQuerySchema = z.object({
  limit: z.coerce
    .number({ error: 'limit must be a number' })
    .int('limit must be a whole number')
    .min(1, 'limit must be at least 1')
    .max(SCAN_LIST_LIMITS.max, `limit must be at most ${SCAN_LIST_LIMITS.max}`)
    .default(SCAN_LIST_LIMITS.default),
  cursor: z.string().optional(),
  hostname: z.string().trim().toLowerCase().min(1).max(253).optional(),
});

export interface ScansController {
  create: RequestHandler;
  list: RequestHandler;
  trends: RequestHandler;
  get: RequestHandler;
}

export function createScansController(service: ScanService): ScansController {
  return {
    /**
     * POST /api/scans: runs the scan synchronously and returns it. A completed scan comes back
     * with `reportStatus: 'pending'` when reports are enabled; the report is written in the
     * background and appears on GET /api/scans/:id.
     * The scan isn't tied to the connection: if the client disconnects, it still finishes
     * and saves its result, and only the response is skipped.
     */
    async create(req, res) {
      const { url } = parseRequest(CreateScanRequestSchema, req.body);
      const scan = await service.createScan(authenticatedOwner(res), url);
      sendJson(res, 201, ScanSchema, toScan(scan));
    },

    /** GET /api/scans?limit=&cursor=&hostname= : newest first, without results. */
    async list(req, res) {
      const query = parseRequest(ListScansQuerySchema, req.query);
      let cursor;
      if (query.cursor !== undefined) {
        cursor = parseObjectId(query.cursor);
        if (!cursor) throw new AppError('VALIDATION_ERROR', 'cursor is not a valid scan id');
      }
      const page = await service.listScans(authenticatedOwner(res), {
        limit: query.limit,
        cursor,
        hostname: query.hostname,
      });
      sendJson(res, 200, ScanListResponseSchema, {
        items: page.items.map(toScanSummary),
        nextCursor: page.nextCursor?.toHexString() ?? null,
      });
    },

    /** GET /api/scans/trends?from= : completed scans as plottable numbers, newest first. */
    async trends(req, res) {
      const { from } = parseRequest(ScanTrendsQuerySchema, req.query);
      const { items, truncated } = await service.scanTrends(
        authenticatedOwner(res),
        from === undefined ? undefined : new Date(from),
      );
      sendJson(res, 200, ScanTrendsResponseSchema, { items: items.map(toTrendPoint), truncated });
    },

    /** GET /api/scans/:id : a malformed id is treated like an unknown one (404). */
    async get(req, res) {
      const id = parseObjectId(String(req.params.id));
      if (!id) throw new AppError('NOT_FOUND', 'Scan not found');
      const scan = await service.getScan(authenticatedOwner(res), id);
      sendJson(res, 200, ScanSchema, toScan(scan));
    },
  };
}

/** Stored document → API shape (string id, ISO dates, no internal owner field). */
function toScanSummary(doc: ScanSummaryDocument): ScanSummary {
  return {
    id: doc._id.toHexString(),
    url: doc.url,
    hostname: doc.hostname,
    scanStatus: doc.scanStatus,
    scanError: doc.scanError,
    reportStatus: doc.reportStatus,
    createdAt: doc.createdAt.toISOString(),
    startedAt: doc.startedAt.toISOString(),
    completedAt: doc.completedAt?.toISOString() ?? null,
  };
}

function toTrendPoint({ scan, score, sections }: ScanTrend): ScanTrendPoint {
  const { ttfbMs, totalMs, htmlBytes } = scan.result.fetchPerf;
  return {
    id: scan._id.toHexString(),
    url: scan.url,
    hostname: scan.hostname,
    completedAt: scan.completedAt.toISOString(),
    score,
    sections,
    ttfbMs,
    totalMs,
    htmlBytes,
  };
}

function toScan(doc: ScanDocument): Scan {
  const report = doc.report ?? null;
  return {
    ...toScanSummary(doc),
    result: doc.result,
    report: report && { ...report, generatedAt: report.generatedAt.toISOString() },
  };
}
