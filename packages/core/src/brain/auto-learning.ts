/**
 * Auto-Learning — auto-promote proposals, auto-build intelligence, plan linking.
 *
 * Extracted from intelligence.ts (Phase 1, Wave 1A, Issue #277).
 * Responsible for: autoExtractIfReady, autoPromoteProposals,
 * maybeAutoBuildIntelligence, getSessionByPlanId, brain_metadata table.
 */

import type { Brain } from './brain.js';
import type { PersistenceProvider } from '../persistence/types.js';
import type { BrainSession, KnowledgeProposal, ExtractionResult } from './types.js';

// ─── Constants ──────────────────────────────────────────────────────

const AUTO_PROMOTE_THRESHOLD = 0.8;
const AUTO_PROMOTE_PENDING_MIN = 0.4;
const AUTO_BUILD_EVERY_N_SESSIONS = 3;

// ─── Class ──────────────────────────────────────────────────────────

export class AutoLearning {
  private provider: PersistenceProvider;
  private brain: Brain;

  /** Injected by BrainIntelligence after construction to break circular dep. */
  extractKnowledge!: (sessionId: string) => ExtractionResult;
  buildIntelligence!: () => void;

  constructor(provider: PersistenceProvider, brain: Brain) {
    this.provider = provider;
    this.brain = brain;
  }

  /**
   * Attempt auto-extraction after session end if the session has enough signal.
   * Gate: at least 1 tool used OR 1 file modified OR a plan was associated.
   */
  autoExtractIfReady(session: BrainSession): void {
    if (!session.endedAt) return;
    if (session.extractedAt) return;
    if (!hasSignal(session)) return;

    try {
      const result = this.extractKnowledge(session.id);
      this.autoPromoteProposals(result.proposals);
    } catch {
      // Non-critical — don't break session end
    }

    if (session.planOutcome === 'completed') {
      this.maybeAutoBuildIntelligence();
    }
  }

  /**
   * Auto-promote high-confidence proposals via enrichAndCapture().
   * Dedup in enrichAndCapture() handles novelty gating.
   */
  autoPromoteProposals(proposals: KnowledgeProposal[]): void {
    for (const p of proposals) {
      if (p.confidence < AUTO_PROMOTE_THRESHOLD) continue;
      this.promoteHighConfidence(p);
    }
  }

  /**
   * Track completed sessions and auto-trigger buildIntelligence() every N sessions.
   */
  maybeAutoBuildIntelligence(): void {
    try {
      const current = this.getSessionsSinceLastBuild();
      const next = current + 1;

      if (next >= AUTO_BUILD_EVERY_N_SESSIONS) {
        this.buildIntelligence();
        this.setSessionsSinceLastBuild(0);
      } else {
        this.setSessionsSinceLastBuild(next);
      }
    } catch {
      // Non-critical — don't break session end
    }
  }

  // ─── Private ────────────────────────────────────────────────────

  private promoteHighConfidence(p: KnowledgeProposal): void {
    try {
      const vaultType: 'pattern' | 'anti-pattern' | 'rule' =
        p.type === 'anti-pattern' ? 'anti-pattern' : 'pattern';
      const result = this.brain.enrichAndCapture({
        id: `proposal-${p.id}`,
        type: vaultType,
        domain: 'brain-intelligence',
        title: p.title,
        severity: 'suggestion',
        description: p.description,
        tags: ['auto-extracted', 'auto-promoted', p.rule],
      });
      if (result.captured) {
        this.provider.run('UPDATE brain_proposals SET promoted = 1 WHERE id = ?', [p.id]);
      }
    } catch {
      // Non-critical — proposal stays as pending
    }
  }

  private getSessionsSinceLastBuild(): number {
    const row = this.provider.get<{ value: string }>(
      "SELECT value FROM brain_metadata WHERE key = 'sessions_since_last_build'",
    );
    return row ? parseInt(row.value, 10) : 0;
  }

  private setSessionsSinceLastBuild(count: number): void {
    this.provider.run(
      `INSERT OR REPLACE INTO brain_metadata (key, value, updated_at)
       VALUES ('sessions_since_last_build', ?, datetime('now'))`,
      [String(count)],
    );
  }
}

// ─── Helpers ────────────────────────────────────────────────────────

function hasSignal(session: BrainSession): boolean {
  return (
    session.toolsUsed.length > 0 ||
    session.filesModified.length > 0 ||
    session.planId !== null
  );
}
