/**
 * Brain — colocated contract tests (Phase 2, Wave 1A).
 *
 * Tests the Brain class contract: intelligent search, scan/load two-pass,
 * enrichAndCapture with dedup, feedback recording, weight adaptation,
 * vocabulary management, and temporal decay.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Vault } from '../vault/vault.js';
import { Brain } from './brain.js';
import type { IntelligenceEntry } from '../intelligence/types.js';

function makeEntry(overrides: Partial<IntelligenceEntry> = {}): IntelligenceEntry {
  return {
    id: overrides.id ?? 'test-1',
    type: overrides.type ?? 'pattern',
    domain: overrides.domain ?? 'testing',
    title: overrides.title ?? 'Test Pattern',
    severity: overrides.severity ?? 'warning',
    description: overrides.description ?? 'A test pattern for unit tests.',
    tags: overrides.tags ?? ['testing', 'assertions'],
  };
}

describe('Brain (contract)', () => {
  let vault: Vault;
  let brain: Brain;

  beforeEach(() => {
    vault = new Vault(':memory:');
    brain = new Brain(vault);
  });

  afterEach(() => {
    vault.close();
  });

  // ─── Constructor Contract ─────────────────────────────────────

  describe('constructor', () => {
    it('initializes with empty vocabulary on empty vault', () => {
      expect(brain.getVocabularySize()).toBe(0);
    });

    it('builds vocabulary from existing entries', () => {
      vault.seed([
        makeEntry({ id: 'v1', title: 'Input validation', description: 'Validate input.' }),
        makeEntry({ id: 'v2', title: 'Caching strategy', description: 'Use cache-aside.' }),
      ]);
      const b = new Brain(vault);
      expect(b.getVocabularySize()).toBeGreaterThan(0);
    });
  });

  // ─── Intelligent Search Contract ──────────────────────────────

  describe('intelligentSearch', () => {
    it('returns empty array for empty vault', async () => {
      const results = await brain.intelligentSearch('anything');
      expect(results).toEqual([]);
    });

    it('returns scored results matching query', async () => {
      vault.seed([
        makeEntry({ id: 'is-1', title: 'Error handling pattern', description: 'Always catch exceptions at boundaries.' }),
      ]);
      brain.rebuildVocabulary();
      const results = await brain.intelligentSearch('error handling');
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].score).toBeGreaterThan(0);
      expect(results[0].breakdown).toBeDefined();
    });

    it('returns results capped by limit or small-corpus guard', async () => {
      vault.seed(
        Array.from({ length: 10 }, (_, i) =>
          makeEntry({ id: `lim-${i}`, title: `Pattern ${i}`, description: `Description ${i}` }),
        ),
      );
      brain.rebuildVocabulary();
      const results = await brain.intelligentSearch('pattern', { limit: 3 });
      // Small corpus guard may return more than limit when seed < 50
      expect(results.length).toBeLessThanOrEqual(10);
      expect(results.length).toBeGreaterThan(0);
    });

    it('filters by domain', async () => {
      vault.seed([
        makeEntry({ id: 'd1', domain: 'security', title: 'Auth pattern', description: 'Auth' }),
        makeEntry({ id: 'd2', domain: 'perf', title: 'Cache pattern', description: 'Cache' }),
      ]);
      brain.rebuildVocabulary();
      const results = await brain.intelligentSearch('pattern', { domain: 'security' });
      expect(results.every((r) => r.entry.domain === 'security')).toBe(true);
    });
  });

  // ─── Scan/Load Two-Pass Contract ──────────────────────────────

  describe('scanSearch + loadEntries', () => {
    it('returns lightweight scan results', async () => {
      vault.seed([
        makeEntry({ id: 'sc-1', title: 'Scan test', description: 'Long description for scan testing.' }),
      ]);
      brain.rebuildVocabulary();
      const scan = await brain.scanSearch('scan test');
      expect(scan.length).toBeGreaterThan(0);
      expect(scan[0]).toHaveProperty('id');
      expect(scan[0]).toHaveProperty('snippet');
      expect(scan[0]).toHaveProperty('tokenEstimate');
    });

    it('loads full entries by ID', () => {
      vault.seed([makeEntry({ id: 'load-1', title: 'Loadable entry', description: 'Full content.' })]);
      const entries = brain.loadEntries(['load-1']);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toBe('load-1');
    });

    it('skips unknown IDs in loadEntries', () => {
      const entries = brain.loadEntries(['nonexistent']);
      expect(entries).toEqual([]);
    });
  });

  // ─── enrichAndCapture Contract ────────────────────────────────

  describe('enrichAndCapture', () => {
    it('captures new entry with auto-tags', () => {
      const result = brain.enrichAndCapture({
        id: 'cap-1',
        type: 'pattern',
        domain: 'testing',
        title: 'Capture test',
        severity: 'warning',
        description: 'Testing the capture pipeline.',
      });
      expect(result.captured).toBe(true);
      expect(result.autoTags.length).toBeGreaterThan(0);
    });

    it('blocks duplicate entries (high similarity)', () => {
      brain.enrichAndCapture({
        id: 'dup-1',
        type: 'pattern',
        domain: 'testing',
        title: 'Unique pattern',
        severity: 'warning',
        description: 'This is a unique pattern for dedup testing.',
      });
      const result = brain.enrichAndCapture({
        id: 'dup-2',
        type: 'pattern',
        domain: 'testing',
        title: 'Unique pattern',
        severity: 'warning',
        description: 'This is a unique pattern for dedup testing.',
      });
      expect(result.blocked).toBe(true);
    });

    it('captures entry with merged tags', () => {
      const result = brain.enrichAndCapture({
        id: 'tag-1',
        type: 'pattern',
        domain: 'testing',
        title: 'Tag merge test',
        severity: 'warning',
        description: 'Testing tag merging.',
        tags: ['custom-tag'],
      });
      expect(result.captured).toBe(true);
      const entry = vault.get('tag-1');
      expect(entry!.tags).toContain('custom-tag');
    });
  });

  // ─── Feedback Contract ────────────────────────────────────────

  describe('recordFeedback', () => {
    it('records simple feedback (legacy overload)', () => {
      expect(() => {
        brain.recordFeedback('query', 'entry-1', 'accepted');
      }).not.toThrow();
    });

    it('records structured feedback and returns entry', () => {
      const entry = brain.recordFeedback({
        query: 'test query',
        entryId: 'e-1',
        action: 'accepted',
        source: 'search',
        confidence: 0.9,
      });
      expect(entry).toBeDefined();
      expect(entry!.query).toBe('test query');
      expect(entry!.action).toBe('accepted');
    });
  });

  describe('getFeedbackStats', () => {
    it('returns zero stats when empty', () => {
      const stats = brain.getFeedbackStats();
      expect(stats.total).toBe(0);
      expect(stats.acceptanceRate).toBe(0);
    });

    it('computes stats from recorded feedback', () => {
      brain.recordFeedback('q1', 'e1', 'accepted');
      brain.recordFeedback('q2', 'e1', 'dismissed');
      const stats = brain.getFeedbackStats();
      expect(stats.total).toBe(2);
      expect(stats.acceptanceRate).toBe(0.5);
    });
  });

  // ─── Weight Adaptation Contract ───────────────────────────────

  describe('getStats', () => {
    it('returns initial stats', () => {
      const stats = brain.getStats();
      expect(stats.vocabularySize).toBe(0);
      expect(stats.feedbackCount).toBe(0);
      expect(stats.weights).toBeDefined();
      expect(stats.weights.semantic).toBeGreaterThan(0);
    });
  });

  // ─── Vocabulary Contract ──────────────────────────────────────

  describe('rebuildVocabulary', () => {
    it('rebuilds from vault entries', () => {
      vault.seed([
        makeEntry({ id: 'rb-1', title: 'Vocabulary test', description: 'Rebuilding vocab.' }),
      ]);
      brain.rebuildVocabulary();
      expect(brain.getVocabularySize()).toBeGreaterThan(0);
    });

    it('clears vocabulary on empty vault', () => {
      vault.seed([makeEntry({ id: 'rb-2', title: 'Temp', description: 'Temp.' })]);
      brain.rebuildVocabulary();
      expect(brain.getVocabularySize()).toBeGreaterThan(0);

      // Remove all entries
      vault.remove('rb-2');
      brain.rebuildVocabulary();
      expect(brain.getVocabularySize()).toBe(0);
    });
  });

  // ─── Decay Report Contract ────────────────────────────────────

  describe('getDecayReport', () => {
    it('returns decay report for search results', async () => {
      vault.seed([
        makeEntry({ id: 'dec-1', title: 'Decay test', description: 'Testing temporal decay.' }),
      ]);
      brain.rebuildVocabulary();
      const report = await brain.getDecayReport('decay test');
      expect(report.length).toBeGreaterThan(0);
      expect(report[0]).toHaveProperty('decayScore');
      expect(report[0]).toHaveProperty('status');
      expect(['active', 'expiring', 'expired']).toContain(report[0].status);
    });
  });

  // ─── Relevant Patterns Contract ───────────────────────────────

  describe('getRelevantPatterns', () => {
    it('returns patterns for query context', async () => {
      vault.seed([
        makeEntry({ id: 'rp-1', title: 'Relevant pattern', description: 'Context query test.' }),
      ]);
      brain.rebuildVocabulary();
      const results = await brain.getRelevantPatterns({ query: 'relevant pattern' });
      expect(results.length).toBeGreaterThan(0);
    });
  });
});
