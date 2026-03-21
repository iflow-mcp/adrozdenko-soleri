/**
 * BrainIntelligence — colocated tests (Phase 5, Wave 1A).
 *
 * Tests the intelligence.ts facade: session lifecycle, extraction rules,
 * proposals, strength scoring delegation, build intelligence, export/import.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAgentRuntime } from '../runtime/runtime.js';
import type { AgentRuntime } from '../runtime/types.js';
import type { BrainExportData } from './types.js';

describe('BrainIntelligence (colocated)', () => {
  let runtime: AgentRuntime;
  let plannerDir: string;

  beforeEach(() => {
    plannerDir = join(tmpdir(), 'intel-coloc-' + Date.now());
    mkdirSync(plannerDir, { recursive: true });
    runtime = createAgentRuntime({
      agentId: 'test-intel-coloc',
      vaultPath: ':memory:',
      plansPath: join(plannerDir, 'plans.json'),
    });
  });

  afterEach(() => {
    runtime.close();
    rmSync(plannerDir, { recursive: true, force: true });
  });

  // ─── Session Lifecycle ────────────────────────────────────────

  it('starts and ends a session', () => {
    const started = runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'se-1',
      domain: 'test',
    });
    expect(started.endedAt).toBeNull();

    const ended = runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'se-1',
      toolsUsed: ['edit'],
    });
    expect(ended.endedAt).not.toBeNull();
  });

  it('auto-extracts on session end with signal', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'ae-1',
      toolsUsed: ['a', 'a', 'a'],
    });
    const session = runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'ae-1',
    });
    expect(session.extractedAt).not.toBeNull();
  });

  it('skips auto-extract when no signal', () => {
    runtime.brainIntelligence.lifecycle({ action: 'start', sessionId: 'ae-2' });
    const session = runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'ae-2',
    });
    expect(session.extractedAt).toBeNull();
  });

  // ─── Knowledge Extraction Rules ───────────────────────────────

  it('applies repeated_tool_usage rule', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'rule-1',
      toolsUsed: ['x', 'x', 'x'],
    });
    runtime.brainIntelligence.lifecycle({ action: 'end', sessionId: 'rule-1' });
    const result = runtime.brainIntelligence.extractKnowledge('rule-1');
    expect(result.rulesApplied).toContain('repeated_tool_usage');
  });

  it('applies multi_file_edit rule', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'rule-2',
      filesModified: ['a.ts', 'b.ts', 'c.ts'],
    });
    runtime.brainIntelligence.lifecycle({ action: 'end', sessionId: 'rule-2' });
    const result = runtime.brainIntelligence.extractKnowledge('rule-2');
    expect(result.rulesApplied).toContain('multi_file_edit');
  });

  it('applies plan_completed rule', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'rule-3',
      planId: 'p1',
    });
    runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'rule-3',
      planOutcome: 'completed',
    });
    const result = runtime.brainIntelligence.extractKnowledge('rule-3');
    expect(result.rulesApplied).toContain('plan_completed');
  });

  it('applies plan_abandoned rule', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'rule-4',
      planId: 'p2',
    });
    runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'rule-4',
      planOutcome: 'abandoned',
    });
    const result = runtime.brainIntelligence.extractKnowledge('rule-4');
    expect(result.rulesApplied).toContain('plan_abandoned');
  });

  // ─── Proposals ────────────────────────────────────────────────

  it('lists proposals filtered by session', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'pr-1',
      toolsUsed: ['x', 'x', 'x'],
    });
    runtime.brainIntelligence.lifecycle({ action: 'end', sessionId: 'pr-1' });
    runtime.brainIntelligence.extractKnowledge('pr-1');

    const proposals = runtime.brainIntelligence.getProposals({ sessionId: 'pr-1' });
    expect(proposals.length).toBeGreaterThan(0);
    expect(proposals.every((p) => p.sessionId === 'pr-1')).toBe(true);
  });

  it('promotes proposals to vault', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'promo-1',
      planId: 'pp1',
    });
    runtime.brainIntelligence.lifecycle({
      action: 'end',
      sessionId: 'promo-1',
      planOutcome: 'completed',
    });
    const proposals = runtime.brainIntelligence.getProposals({
      sessionId: 'promo-1',
      promoted: false,
    });
    expect(proposals.length).toBeGreaterThan(0);

    const result = runtime.brainIntelligence.promoteProposals([proposals[0].id]);
    expect(result.promoted).toBe(1);
  });

  // ─── Strength Scoring (delegated) ─────────────────────────────

  it('computes strengths from feedback', () => {
    runtime.vault.seed([
      {
        id: 'ss-1',
        type: 'pattern',
        domain: 'test',
        title: 'Strength test',
        severity: 'warning',
        description: 'D',
        tags: [],
      },
    ]);
    runtime.brain.recordFeedback('q', 'ss-1', 'accepted');
    const strengths = runtime.brainIntelligence.computeStrengths();
    expect(strengths.length).toBe(1);
    expect(strengths[0].strength).toBeGreaterThan(0);
  });

  // ─── Build Intelligence ───────────────────────────────────────

  it('builds intelligence pipeline', () => {
    runtime.vault.seed([
      {
        id: 'bi-1',
        type: 'pattern',
        domain: 'd1',
        title: 'Build test',
        severity: 'warning',
        description: 'D',
        tags: [],
      },
    ]);
    runtime.brain.recordFeedback('q', 'bi-1', 'accepted');
    const result = runtime.brainIntelligence.buildIntelligence();
    expect(result.strengthsComputed).toBe(1);
    expect(result.globalPatterns).toBe(1);
    expect(result.domainProfiles).toBe(1);
  });

  // ─── Export / Import ──────────────────────────────────────────

  it('exports and imports data roundtrip', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'exp-1',
      domain: 'test',
    });
    runtime.brainIntelligence.lifecycle({ action: 'end', sessionId: 'exp-1' });

    const data = runtime.brainIntelligence.exportData();
    expect(data.sessions.length).toBe(1);
    expect(data.exportedAt).toBeDefined();

    // Import into fresh runtime
    const dir2 = join(tmpdir(), 'import-test-' + Date.now());
    mkdirSync(dir2, { recursive: true });
    const rt2 = createAgentRuntime({
      agentId: 'test-import',
      vaultPath: ':memory:',
      plansPath: join(dir2, 'plans.json'),
    });

    const result = rt2.brainIntelligence.importData(data);
    expect(result.imported.sessions).toBe(1);

    rt2.close();
    rmSync(dir2, { recursive: true, force: true });
  });

  // ─── Stats ────────────────────────────────────────────────────

  it('returns complete stats', () => {
    const stats = runtime.brainIntelligence.getStats();
    expect(stats).toHaveProperty('strengths');
    expect(stats).toHaveProperty('sessions');
    expect(stats).toHaveProperty('activeSessions');
    expect(stats).toHaveProperty('proposals');
    expect(stats).toHaveProperty('globalPatterns');
    expect(stats).toHaveProperty('domainProfiles');
  });

  // ─── Session Query Delegation ─────────────────────────────────

  it('gets session by plan ID', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'plan-s1',
      planId: 'the-plan',
    });
    const session = runtime.brainIntelligence.getSessionByPlanId('the-plan');
    expect(session).not.toBeNull();
    expect(session!.planId).toBe('the-plan');
  });

  it('lists sessions with filters', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'ls-1',
      domain: 'alpha',
    });
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 'ls-2',
      domain: 'beta',
    });
    const alpha = runtime.brainIntelligence.listSessions({ domain: 'alpha' });
    expect(alpha.length).toBe(1);
  });

  it('resets extracted status', () => {
    runtime.brainIntelligence.lifecycle({
      action: 'start',
      sessionId: 're-1',
      toolsUsed: ['x', 'x', 'x'],
    });
    runtime.brainIntelligence.lifecycle({ action: 'end', sessionId: 're-1' });
    runtime.brainIntelligence.extractKnowledge('re-1');

    const result = runtime.brainIntelligence.resetExtracted({ sessionId: 're-1' });
    expect(result.reset).toBe(1);
  });
});
