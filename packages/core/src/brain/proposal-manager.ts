/**
 * Proposal Manager — knowledge proposal CRUD, promotion, and governance gating.
 *
 * Extracted from intelligence.ts (Phase 1, Wave 1A).
 * Responsible for: getProposals, promoteProposals, createProposal, rowToProposal.
 */

import { randomUUID } from 'node:crypto';
import type { Brain } from './brain.js';
import type { PersistenceProvider } from '../persistence/types.js';
import type { KnowledgeProposal } from './types.js';

// ─── Row Type ───────────────────────────────────────────────────────

interface ProposalRow {
  id: string;
  session_id: string;
  rule: string;
  type: string;
  title: string;
  description: string;
  confidence: number;
  promoted: number;
  created_at: string;
}

function rowToProposal(row: ProposalRow): KnowledgeProposal {
  return {
    id: row.id,
    sessionId: row.session_id,
    rule: row.rule,
    type: row.type as 'pattern' | 'anti-pattern' | 'workflow',
    title: row.title,
    description: row.description,
    confidence: row.confidence,
    promoted: row.promoted === 1,
    createdAt: row.created_at,
  };
}

// ─── Governance Gate Interface ──────────────────────────────────────

export interface GovernanceGate {
  evaluateCapture: (
    projectPath: string,
    entry: { type: string; category: string; title?: string },
  ) => { action: string; reason?: string };
  propose: (
    projectPath: string,
    entryData: {
      entryId?: string;
      title: string;
      type: string;
      category: string;
      data?: Record<string, unknown>;
    },
    source?: string,
  ) => number;
}

export interface PromoteResult {
  promoted: number;
  failed: string[];
  gated: Array<{ id: string; action: string; reason?: string }>;
}

// ─── Class ──────────────────────────────────────────────────────────

export class ProposalManager {
  private provider: PersistenceProvider;
  private brain: Brain;

  constructor(provider: PersistenceProvider, brain: Brain) {
    this.provider = provider;
    this.brain = brain;
  }

  getProposals(options?: {
    sessionId?: string;
    promoted?: boolean;
    limit?: number;
  }): KnowledgeProposal[] {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (options?.sessionId) {
      conditions.push('session_id = ?');
      values.push(options.sessionId);
    }
    if (options?.promoted !== undefined && options.promoted !== null) {
      conditions.push('promoted = ?');
      values.push(options.promoted ? 1 : 0);
    }

    const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
    const limit = options?.limit ?? 50;
    values.push(limit);

    const rows = this.provider.all<ProposalRow>(
      `SELECT * FROM brain_proposals ${where} ORDER BY created_at DESC LIMIT ?`,
      values,
    );

    return rows.map(rowToProposal);
  }

  createProposal(
    sessionId: string,
    rule: string,
    type: 'pattern' | 'anti-pattern' | 'workflow',
    data: { title: string; description: string; confidence: number },
  ): KnowledgeProposal {
    const id = randomUUID();
    this.provider.run(
      `INSERT INTO brain_proposals (id, session_id, rule, type, title, description, confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, sessionId, rule, type, data.title, data.description, data.confidence],
    );

    return {
      id,
      sessionId,
      rule,
      type,
      title: data.title,
      description: data.description,
      confidence: data.confidence,
      promoted: false,
      createdAt: new Date().toISOString(),
    };
  }

  promoteProposals(
    proposalIds: string[],
    governanceGate?: GovernanceGate,
    projectPath?: string,
  ): PromoteResult {
    let promoted = 0;
    const failed: string[] = [];
    const gated: Array<{ id: string; action: string; reason?: string }> = [];
    const pp = projectPath ?? '.';

    for (const id of proposalIds) {
      const row = this.provider.get<ProposalRow>(
        'SELECT * FROM brain_proposals WHERE id = ?',
        [id],
      );

      if (!row) {
        failed.push(id);
        continue;
      }

      if (row.promoted) continue;

      const vaultType = mapVaultType(row.type);

      if (governanceGate) {
        const result = this.applyGovernance(governanceGate, pp, id, row, vaultType);
        if (result.gated) {
          gated.push({ id, action: result.action, reason: result.reason });
          continue;
        }
      }

      this.captureToVault(id, row, vaultType);
      promoted++;
    }

    return { promoted, failed, gated };
  }

  markPromoted(proposalId: string): void {
    this.provider.run('UPDATE brain_proposals SET promoted = 1 WHERE id = ?', [proposalId]);
  }

  // ─── Private ────────────────────────────────────────────────────

  private applyGovernance(
    gate: GovernanceGate,
    projectPath: string,
    id: string,
    row: ProposalRow,
    vaultType: 'pattern' | 'anti-pattern' | 'rule',
  ): { gated: boolean; action: string; reason?: string } {
    const decision = gate.evaluateCapture(projectPath, {
      type: vaultType,
      category: 'brain-intelligence',
      title: row.title,
    });

    if (decision.action === 'propose') {
      gate.propose(
        projectPath,
        {
          entryId: `proposal-${id}`,
          title: row.title,
          type: vaultType,
          category: 'brain-intelligence',
          data: {
            severity: 'suggestion',
            description: row.description,
            tags: ['auto-extracted', row.rule],
          },
        },
        'brain-promote',
      );
      return { gated: true, action: 'propose', reason: decision.reason };
    }

    if (decision.action !== 'capture') {
      return { gated: true, action: decision.action, reason: decision.reason };
    }

    return { gated: false, action: 'capture' };
  }

  private captureToVault(
    id: string,
    row: ProposalRow,
    vaultType: 'pattern' | 'anti-pattern' | 'rule',
  ): void {
    this.brain.enrichAndCapture({
      id: `proposal-${id}`,
      type: vaultType,
      domain: 'brain-intelligence',
      title: row.title,
      severity: 'suggestion',
      description: row.description,
      tags: ['auto-extracted', row.rule],
    });

    this.markPromoted(id);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────

function mapVaultType(rawType: string): 'pattern' | 'anti-pattern' | 'rule' {
  return rawType === 'anti-pattern' ? 'anti-pattern' : 'pattern';
}
