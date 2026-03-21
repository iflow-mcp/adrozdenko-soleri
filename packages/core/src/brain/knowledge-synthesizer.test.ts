/**
 * Knowledge Synthesizer — colocated tests (Phase 4, Wave 1A).
 *
 * Tests all synthesis paths: no LLM fallback, no results fallback,
 * LLM synthesis with gap extraction, audience handling, format handling.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Vault } from '../vault/vault.js';
import { Brain } from './brain.js';
import { KnowledgeSynthesizer } from './knowledge-synthesizer.js';
import type { LLMClient } from '../llm/llm-client.js';
import type { SynthesisFormat, Audience } from './knowledge-synthesizer.js';

function makeLLM(text: string): LLMClient {
  return {
    complete: async () => ({ text, usage: { input: 0, output: 0 } }),
  } as unknown as LLMClient;
}

function makeFailingLLM(): LLMClient {
  return {
    complete: async () => { throw new Error('LLM unavailable'); },
  } as unknown as LLMClient;
}

describe('KnowledgeSynthesizer', () => {
  let vault: Vault;
  let brain: Brain;

  beforeEach(() => {
    vault = new Vault(':memory:');
    brain = new Brain(vault);
  });

  afterEach(() => {
    vault.close();
  });

  // ─── No Results Path ──────────────────────────────────────────

  describe('no results', () => {
    it('returns "no entries found" when vault is empty', async () => {
      const synth = new KnowledgeSynthesizer(brain, null);
      const result = await synth.synthesize('anything', { format: 'brief' });
      expect(result.content).toContain('No vault entries found');
      expect(result.sources).toEqual([]);
      expect(result.entriesConsulted).toBe(0);
      expect(result.gaps.length).toBeGreaterThan(0);
    });
  });

  // ─── No LLM Path ─────────────────────────────────────────────

  describe('no LLM (graceful degradation)', () => {
    it('returns raw entries when LLM is null', async () => {
      vault.seed([
        {
          id: 'raw-1',
          type: 'pattern' as const,
          domain: 'testing',
          title: 'Raw Entry',
          severity: 'warning' as const,
          description: 'Testing raw synthesis path.',
          tags: ['test'],
        },
      ]);
      brain.rebuildVocabulary();

      const synth = new KnowledgeSynthesizer(brain, null);
      const result = await synth.synthesize('raw entry', { format: 'brief' });
      expect(result.content).toContain('Raw Entry');
      expect(result.sources.length).toBeGreaterThan(0);
      expect(result.entriesConsulted).toBeGreaterThan(0);
    });
  });

  // ─── LLM Failure Path ────────────────────────────────────────

  describe('LLM failure', () => {
    it('falls back to raw entries when LLM throws', async () => {
      vault.seed([
        {
          id: 'fail-1',
          type: 'pattern' as const,
          domain: 'testing',
          title: 'Fallback Entry',
          severity: 'warning' as const,
          description: 'Testing LLM failure fallback.',
          tags: ['test'],
        },
      ]);
      brain.rebuildVocabulary();

      const synth = new KnowledgeSynthesizer(brain, makeFailingLLM());
      const result = await synth.synthesize('fallback', { format: 'brief' });
      expect(result.content).toContain('Fallback Entry');
      expect(result.gaps).toEqual([]);
    });
  });

  // ─── LLM Synthesis Path ──────────────────────────────────────

  describe('LLM synthesis', () => {
    it('returns LLM-generated content with sources', async () => {
      vault.seed([
        {
          id: 'llm-1',
          type: 'pattern' as const,
          domain: 'testing',
          title: 'LLM Entry',
          severity: 'warning' as const,
          description: 'Entry for LLM synthesis.',
          tags: ['test'],
        },
      ]);
      brain.rebuildVocabulary();

      const synth = new KnowledgeSynthesizer(brain, makeLLM('Synthesized content here.'));
      const result = await synth.synthesize('LLM entry', { format: 'brief' });
      expect(result.content).toBe('Synthesized content here.');
      expect(result.sources.length).toBeGreaterThan(0);
    });

    it('extracts gaps from LLM output', async () => {
      vault.seed([
        {
          id: 'gap-1',
          type: 'pattern' as const,
          domain: 'testing',
          title: 'Gap Entry',
          severity: 'warning' as const,
          description: 'Entry for gap extraction.',
          tags: ['test'],
        },
      ]);
      brain.rebuildVocabulary();

      const llmOutput = `Summary here.

Knowledge Gaps:
- Missing coverage for error handling
- No patterns for retry logic`;

      const synth = new KnowledgeSynthesizer(brain, makeLLM(llmOutput));
      const result = await synth.synthesize('gaps', { format: 'brief' });
      expect(result.gaps.length).toBe(2);
      expect(result.gaps[0]).toContain('error handling');
    });
  });

  // ─── Format Handling ──────────────────────────────────────────

  describe('format handling', () => {
    const formats: SynthesisFormat[] = ['brief', 'outline', 'talking-points', 'post-draft'];

    for (const format of formats) {
      it(`accepts format: ${format}`, async () => {
        const synth = new KnowledgeSynthesizer(brain, null);
        const result = await synth.synthesize('test', { format });
        expect(result.format).toBe(format);
      });
    }
  });

  // ─── Audience Handling ────────────────────────────────────────

  describe('audience handling', () => {
    it('defaults to general audience', async () => {
      const synth = new KnowledgeSynthesizer(brain, null);
      const result = await synth.synthesize('test', { format: 'brief' });
      expect(result.query).toBe('test');
    });

    const audiences: Audience[] = ['technical', 'executive', 'general'];
    for (const audience of audiences) {
      it(`accepts audience: ${audience}`, async () => {
        const synth = new KnowledgeSynthesizer(brain, null);
        const result = await synth.synthesize('test', { format: 'brief', audience });
        expect(result.format).toBe('brief');
      });
    }
  });

  // ─── Coverage Scoring ─────────────────────────────────────────

  describe('coverage', () => {
    it('returns 0 coverage when no entries found', async () => {
      const synth = new KnowledgeSynthesizer(brain, null);
      const result = await synth.synthesize('nothing', { format: 'brief' });
      expect(result.coverage).toBe(0);
    });

    it('returns positive coverage when entries found', async () => {
      vault.seed([
        {
          id: 'cov-1',
          type: 'pattern' as const,
          domain: 'testing',
          title: 'Coverage entry',
          severity: 'warning' as const,
          description: 'Testing coverage scoring.',
          tags: ['test'],
        },
      ]);
      brain.rebuildVocabulary();

      const synth = new KnowledgeSynthesizer(brain, null);
      const result = await synth.synthesize('coverage entry', { format: 'brief', maxEntries: 1 });
      expect(result.coverage).toBeGreaterThan(0);
    });
  });
});
