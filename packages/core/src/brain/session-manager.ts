/**
 * Session Manager — brain session lifecycle, queries, and quality scoring.
 *
 * Extracted from intelligence.ts (Phase 1, Wave 1A).
 * Responsible for: lifecycle, listSessions, getSessionById, getSessionByPlanId,
 * computeSessionQuality, replaySession, getSessionContext, archiveSessions.
 */

import { randomUUID } from 'node:crypto';
import type { PersistenceProvider } from '../persistence/types.js';
import type {
  BrainSession,
  SessionLifecycleInput,
  SessionListQuery,
  SessionQuality,
  SessionReplay,
  KnowledgeProposal,
  SessionContext,
} from './types.js';

// ─── Row Type ───────────────────────────────────────────────────────

interface SessionRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  domain: string | null;
  context: string | null;
  tools_used: string;
  files_modified: string;
  plan_id: string | null;
  plan_outcome: string | null;
  extracted_at: string | null;
}

function rowToSession(row: SessionRow): BrainSession {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    domain: row.domain,
    context: row.context,
    toolsUsed: JSON.parse(row.tools_used) as string[],
    filesModified: JSON.parse(row.files_modified) as string[],
    planId: row.plan_id,
    planOutcome: row.plan_outcome,
    extractedAt: row.extracted_at,
  };
}

// ─── Class ──────────────────────────────────────────────────────────

export class SessionManager {
  private provider: PersistenceProvider;

  constructor(provider: PersistenceProvider) {
    this.provider = provider;
  }

  lifecycle(input: SessionLifecycleInput): BrainSession {
    if (input.action === 'start') return this.startSession(input);
    return this.endSession(input);
  }

  getSession(id: string): BrainSession | null {
    const row = this.provider.get<SessionRow>(
      'SELECT * FROM brain_sessions WHERE id = ?',
      [id],
    );
    if (!row) return null;
    return rowToSession(row);
  }

  getSessionByPlanId(planId: string): BrainSession | null {
    const row = this.provider.get<SessionRow>(
      'SELECT * FROM brain_sessions WHERE plan_id = ? ORDER BY started_at DESC LIMIT 1',
      [planId],
    );
    if (!row) return null;
    return rowToSession(row);
  }

  listSessions(query?: SessionListQuery): BrainSession[] {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query?.domain) {
      conditions.push('domain = ?');
      values.push(query.domain);
    }
    if (query?.active === true) {
      conditions.push('ended_at IS NULL');
    } else if (query?.active === false) {
      conditions.push('ended_at IS NOT NULL');
    }
    if (query?.extracted === true) {
      conditions.push('extracted_at IS NOT NULL');
    } else if (query?.extracted === false) {
      conditions.push('extracted_at IS NULL');
    }

    const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
    const limit = query?.limit ?? 50;
    const offset = query?.offset ?? 0;
    values.push(limit, offset);

    const rows = this.provider.all<SessionRow>(
      `SELECT * FROM brain_sessions ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`,
      values,
    );

    return rows.map(rowToSession);
  }

  computeSessionQuality(sessionId: string): SessionQuality {
    const session = this.getSession(sessionId);
    if (!session) throw new Error('Session not found: ' + sessionId);

    const completeness = scoreCompleteness(session);
    const artifactDensity = scoreArtifactDensity(session);
    const toolEngagement = scoreToolEngagement(session);
    const outcomeClarity = scoreOutcomeClarity(session);
    const overall = completeness + artifactDensity + toolEngagement + outcomeClarity;

    return { sessionId, overall, completeness, artifactDensity, toolEngagement, outcomeClarity };
  }

  replaySession(
    sessionId: string,
    getProposals: (opts: { sessionId: string }) => KnowledgeProposal[],
  ): SessionReplay {
    const session = this.getSession(sessionId);
    if (!session) throw new Error('Session not found: ' + sessionId);

    const quality = this.computeSessionQuality(sessionId);
    const proposals = getProposals({ sessionId });
    const durationMinutes = computeDuration(session);

    return { session, quality, proposals, durationMinutes };
  }

  getSessionContext(limit = 10): SessionContext {
    const rows = this.provider.all<SessionRow>(
      'SELECT * FROM brain_sessions ORDER BY started_at DESC LIMIT ?',
      [limit],
    );
    const sessions = rows.map(rowToSession);

    const toolCounts = new Map<string, number>();
    const fileCounts = new Map<string, number>();
    for (const s of sessions) {
      for (const t of s.toolsUsed) {
        toolCounts.set(t, (toolCounts.get(t) ?? 0) + 1);
      }
      for (const f of s.filesModified) {
        fileCounts.set(f, (fileCounts.get(f) ?? 0) + 1);
      }
    }

    const toolFrequency = [...toolCounts.entries()]
      .map(([tool, count]) => ({ tool, count }))
      .sort((a, b) => b.count - a.count);

    const fileFrequency = [...fileCounts.entries()]
      .map(([file, count]) => ({ file, count }))
      .sort((a, b) => b.count - a.count);

    return { recentSessions: sessions, toolFrequency, fileFrequency };
  }

  archiveSessions(olderThanDays = 30): { archived: number } {
    const result = this.provider.run(
      `DELETE FROM brain_sessions
       WHERE ended_at IS NOT NULL
       AND started_at < datetime('now', '-' || ? || ' days')`,
      [olderThanDays],
    );
    return { archived: result.changes };
  }

  markExtracted(sessionId: string): void {
    this.provider.run(
      "UPDATE brain_sessions SET extracted_at = datetime('now') WHERE id = ?",
      [sessionId],
    );
  }

  resetExtracted(options?: {
    sessionId?: string;
    since?: string;
    all?: boolean;
  }): { reset: number } {
    if (options?.sessionId) {
      const info = this.provider.run(
        'UPDATE brain_sessions SET extracted_at = NULL WHERE id = ? AND extracted_at IS NOT NULL',
        [options.sessionId],
      );
      return { reset: info.changes };
    }

    if (options?.since) {
      const info = this.provider.run(
        'UPDATE brain_sessions SET extracted_at = NULL WHERE extracted_at >= ?',
        [options.since],
      );
      return { reset: info.changes };
    }

    if (options?.all) {
      const info = this.provider.run(
        'UPDATE brain_sessions SET extracted_at = NULL WHERE extracted_at IS NOT NULL',
      );
      return { reset: info.changes };
    }

    return { reset: 0 };
  }

  // ─── Private ────────────────────────────────────────────────────

  private startSession(input: SessionLifecycleInput): BrainSession {
    const id = input.sessionId ?? randomUUID();
    this.provider.run(
      `INSERT INTO brain_sessions (id, domain, context, tools_used, files_modified, plan_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.domain ?? null,
        input.context ?? null,
        JSON.stringify(input.toolsUsed ?? []),
        JSON.stringify(input.filesModified ?? []),
        input.planId ?? null,
      ],
    );
    return this.getSession(id)!;
  }

  private endSession(input: SessionLifecycleInput): BrainSession {
    const sessionId = input.sessionId;
    if (!sessionId) throw new Error('sessionId required for end action');

    const updates: string[] = ["ended_at = datetime('now')"];
    const values: unknown[] = [];

    if (input.toolsUsed) {
      updates.push('tools_used = ?');
      values.push(JSON.stringify(input.toolsUsed));
    }
    if (input.filesModified) {
      updates.push('files_modified = ?');
      values.push(JSON.stringify(input.filesModified));
    }
    if (input.planId) {
      updates.push('plan_id = ?');
      values.push(input.planId);
    }
    if (input.planOutcome) {
      updates.push('plan_outcome = ?');
      values.push(input.planOutcome);
    }

    values.push(sessionId);
    this.provider.run(
      `UPDATE brain_sessions SET ${updates.join(', ')} WHERE id = ?`,
      values,
    );

    return this.getSession(sessionId)!;
  }
}

// ─── Quality Score Helpers ──────────────────────────────────────────

function scoreCompleteness(session: BrainSession): number {
  let score = 0;
  if (session.endedAt) score += 10;
  if (session.context) score += 8;
  if (session.domain) score += 7;
  return score;
}

function scoreArtifactDensity(session: BrainSession): number {
  return Math.min(25, session.filesModified.length * 5);
}

function scoreToolEngagement(session: BrainSession): number {
  const uniqueTools = new Set(session.toolsUsed).size;
  return Math.min(25, uniqueTools * 5);
}

function scoreOutcomeClarity(session: BrainSession): number {
  let score = 0;
  if (session.planId) score += 8;
  if (session.planOutcome === 'completed') score += 10;
  else if (session.planOutcome === 'abandoned') score += 5;
  else if (session.planOutcome) score += 7;
  if (session.extractedAt) score += 7;
  return score;
}

function computeDuration(session: BrainSession): number | null {
  if (!session.startedAt || !session.endedAt) return null;
  const ms = new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime();
  return Math.round(ms / 60000);
}
