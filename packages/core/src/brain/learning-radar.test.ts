/**
 * Learning Radar — colocated contract tests (Phase 3, Wave 1A).
 *
 * Tests the LearningRadar class contract: signal analysis with confidence
 * classification, candidate management, approve/dismiss, flush, and stats.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Vault } from '../vault/vault.js';
import { Brain } from './brain.js';
import { LearningRadar } from './learning-radar.js';
import type { RadarSignal } from './learning-radar.js';

describe('LearningRadar (contract)', () => {
  let vault: Vault;
  let brain: Brain;
  let radar: LearningRadar;

  beforeEach(() => {
    vault = new Vault(':memory:');
    brain = new Brain(vault);
    radar = new LearningRadar(vault, brain);
  });

  afterEach(() => {
    vault.close();
  });

  // ─── Analyze Contract ─────────────────────────────────────────

  describe('analyze', () => {
    it('auto-captures high confidence signals (>= 0.8)', () => {
      const candidate = radar.analyze({
        type: 'explicit_capture',
        title: 'High confidence signal',
        description: 'This should be auto-captured.',
        confidence: 0.95,
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.status).toBe('captured');
    });

    it('queues medium confidence signals (0.4-0.8) as pending', () => {
      const candidate = radar.analyze({
        type: 'correction',
        title: 'Medium confidence signal',
        description: 'This should be queued.',
        confidence: 0.6,
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.status).toBe('pending');
    });

    it('logs low confidence signals (< 0.4) as logged', () => {
      const candidate = radar.analyze({
        type: 'pattern_success',
        title: 'Low confidence signal',
        description: 'This should be logged only.',
        confidence: 0.2,
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.status).toBe('logged');
    });

    it('uses default confidence from signal type when not provided', () => {
      const candidate = radar.analyze({
        type: 'correction', // default confidence 0.75 — should be pending
        title: 'Default confidence',
        description: 'Uses type default.',
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.confidence).toBe(0.75);
      expect(candidate!.status).toBe('pending');
    });

    it('infers suggested type from signal type', () => {
      const candidate = radar.analyze({
        type: 'correction',
        title: 'Anti-pattern signal',
        description: 'Corrections map to anti-pattern.',
      });
      expect(candidate!.suggestedType).toBe('anti-pattern');
    });

    it('stores source query and context', () => {
      const candidate = radar.analyze({
        type: 'search_miss',
        title: 'Search miss',
        description: 'Nothing found.',
        sourceQuery: 'vault pattern',
        context: 'User was looking for vault patterns.',
      });
      expect(candidate!.sourceQuery).toBe('vault pattern');
      expect(candidate!.context).toBe('User was looking for vault patterns.');
    });
  });

  // ─── Candidate Management Contract ────────────────────────────

  describe('getCandidates / getCandidate', () => {
    it('returns pending candidates sorted by confidence DESC', () => {
      radar.analyze({ type: 'correction', title: 'A', description: 'A', confidence: 0.5 });
      radar.analyze({ type: 'correction', title: 'B', description: 'B', confidence: 0.7 });
      radar.analyze({ type: 'correction', title: 'C', description: 'C', confidence: 0.6 });

      const candidates = radar.getCandidates();
      expect(candidates.length).toBe(3);
      expect(candidates[0].confidence).toBeGreaterThanOrEqual(candidates[1].confidence);
      expect(candidates[1].confidence).toBeGreaterThanOrEqual(candidates[2].confidence);
    });

    it('gets single candidate by ID', () => {
      const created = radar.analyze({
        type: 'correction',
        title: 'Single',
        description: 'Get by ID.',
        confidence: 0.5,
      });
      const fetched = radar.getCandidate(created!.id);
      expect(fetched).not.toBeNull();
      expect(fetched!.title).toBe('Single');
    });

    it('returns null for nonexistent candidate', () => {
      expect(radar.getCandidate(999999)).toBeNull();
    });
  });

  // ─── Approve / Dismiss Contract ───────────────────────────────

  describe('approve', () => {
    it('captures pending candidate to vault', () => {
      const candidate = radar.analyze({
        type: 'correction',
        title: 'Approve me',
        description: 'Should be captured.',
        confidence: 0.5,
      });
      const result = radar.approve(candidate!.id);
      expect(result.captured).toBe(true);
      expect(result.entryId).toBeDefined();
    });

    it('returns false for non-pending candidate', () => {
      const result = radar.approve(999999);
      expect(result.captured).toBe(false);
    });

    it('returns false for already-captured candidate', () => {
      const candidate = radar.analyze({
        type: 'explicit_capture',
        title: 'Already captured',
        description: 'Auto-captured at 0.95.',
        confidence: 0.95,
      });
      const result = radar.approve(candidate!.id);
      expect(result.captured).toBe(false); // already captured
    });
  });

  describe('dismiss', () => {
    it('marks pending candidate as dismissed', () => {
      const candidate = radar.analyze({
        type: 'correction',
        title: 'Dismiss me',
        description: 'Should be dismissed.',
        confidence: 0.5,
      });
      const result = radar.dismiss(candidate!.id);
      expect(result.dismissed).toBe(true);
    });

    it('returns false for non-pending candidate', () => {
      const result = radar.dismiss(999999);
      expect(result.dismissed).toBe(false);
    });
  });

  // ─── Flush Contract ───────────────────────────────────────────

  describe('flush', () => {
    it('auto-captures pending candidates above threshold', () => {
      radar.analyze({ type: 'correction', title: 'A', description: 'A', confidence: 0.5 });
      radar.analyze({ type: 'correction', title: 'B', description: 'B', confidence: 0.45 });

      const result = radar.flush(0.45);
      expect(result.captured).toBe(2);
      expect(result.capturedIds.length).toBe(2);
    });

    it('returns zero when no candidates above threshold', () => {
      radar.analyze({ type: 'correction', title: 'Low', description: 'Low', confidence: 0.5 });
      const result = radar.flush(0.9);
      expect(result.captured).toBe(0);
    });
  });

  // ─── Stats Contract ───────────────────────────────────────────

  describe('getStats', () => {
    it('returns zero stats when empty', () => {
      const stats = radar.getStats();
      expect(stats.totalAnalyzed).toBe(0);
      expect(stats.autoCaptured).toBe(0);
      expect(stats.queued).toBe(0);
    });

    it('counts by status correctly', () => {
      radar.analyze({ type: 'explicit_capture', title: 'A', description: 'A', confidence: 0.95 }); // captured
      radar.analyze({ type: 'correction', title: 'B', description: 'B', confidence: 0.5 }); // pending
      radar.analyze({ type: 'pattern_success', title: 'C', description: 'C', confidence: 0.2 }); // logged

      const stats = radar.getStats();
      expect(stats.totalAnalyzed).toBe(3);
      expect(stats.autoCaptured).toBe(1);
      expect(stats.queued).toBe(1);
      expect(stats.logged).toBe(1);
    });

    it('counts knowledge gaps (search_miss + repeated_question)', () => {
      radar.analyze({ type: 'search_miss', title: 'Gap', description: 'Gap', confidence: 0.5 });
      radar.analyze({ type: 'repeated_question', title: 'Gap2', description: 'Gap2', confidence: 0.5 });
      radar.analyze({ type: 'correction', title: 'Not gap', description: 'Not gap', confidence: 0.5 });

      const stats = radar.getStats();
      expect(stats.knowledgeGaps).toBe(2);
    });
  });
});
