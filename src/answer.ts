import type { Hit } from "./retrieval/knowledge-base.js";
import { headingTerms, queryTerms, type IdfFn } from "./retrieval/relevance.js";
import {
  hasNumber,
  isQuantityQuestion,
  matchableText,
  numberFit,
  questionNumbers,
  termMatches,
  uniqueTerms,
} from "./retrieval/text.js";
import type { Chunk, Citation } from "./types.js";

export function citationFor(chunk: Chunk, n: number): Citation {
  const section = chunk.chapter ? `${chunk.chapter} > ${chunk.section}` : chunk.section;
  return {
    n,
    doc_id: chunk.docId,
    title: chunk.title,
    version: chunk.version,
    section_id: chunk.sectionId,
    section: chunk.section,
    label: `${chunk.title} (v${chunk.version}), ${section}`,
  };
}

export interface PickedSentence {
  text: string;
  chunk: Chunk;
}

/** Scores passages against a query (higher is better); null when no model is available. */
export type PassageScorer = (query: string, passages: string[]) => Promise<number[] | null>;

const MAX_SENTENCES = 3;
const MIN_GAIN_SHARE = 0.15;
/** Extra sentences must score within this many logits of the best one. */
const SCORE_WINDOW = 4;

interface Candidate {
  text: string;
  chunk: Chunk;
  rank: number;
  order: number;
  body: Set<string>;
  heading: Set<string>;
  number: boolean;
  /** Multiplier for the lexical fallback: rank, FAQ-style sections, numeric conditions. */
  weight: number;
  /** Additive adjustment for model scores. */
  adjust: number;
  score: number;
}

/**
 * Deterministic answer extraction, used when no LLM is configured (and as the safe fallback
 * when an LLM call fails). The best sentence is the one the cross-encoder rates highest for
 * the question; further sentences are added only if they are almost as good and cover
 * question terms that are still missing. Without the model it falls back to idf-weighted
 * term coverage.
 *
 * `query` is what was searched; `original` is the user's wording, which decides things the
 * rewritten query may have lost, such as "how many" or a number in the question.
 */
export async function pickSentences(
  query: string,
  evidence: Hit[],
  idf: IdfFn,
  scorer: PassageScorer | null,
  original = query,
): Promise<PickedSentence[]> {
  const terms = queryTerms(query);
  const total = terms.reduce((sum, t) => sum + idf(t), 0) || 1;
  const needsNumber = isQuantityQuestion(original);
  const numbers = questionNumbers(original);

  const candidates: Candidate[] = evidence.flatMap((hit, rank) => {
    const heading = headingTerms(hit);
    return hit.chunk.sentences.map((text, order) => {
      const fit = numberFit(numbers, text);
      const number = hasNumber(text);
      return {
        text,
        chunk: hit.chunk,
        rank,
        order,
        body: new Set(uniqueTerms(matchableText(text))),
        heading,
        number,
        weight: (1 - 0.05 * rank) * (hit.chunk.secondary ? 0.6 : 1) * fit,
        adjust:
          (hit.chunk.secondary ? -6 : 0) - 0.3 * rank + (fit > 1 ? 1 : fit < 1 ? -4 : 0) + (needsNumber && !number ? -4 : 0),
        score: 0,
      };
    });
  });
  if (candidates.length === 0) return [];

  const modelScores = scorer
    ? await scorer(
        query,
        candidates.map((c) => `${c.chunk.title} > ${c.chunk.section}\n${c.text}`),
      )
    : null;
  if (modelScores) candidates.forEach((c, i) => (c.score = (modelScores[i] as number) + c.adjust));

  const gainOf = (c: Candidate, covered: Set<string>) => {
    let gain = 0;
    let specific = false;
    for (const t of terms) {
      if (covered.has(t)) continue;
      if (termMatches(t, c.body)) {
        gain += idf(t);
        specific = true;
      } else if (termMatches(t, c.heading)) {
        gain += idf(t) * 0.5;
      }
    }
    if (needsNumber && !c.number) gain *= 0.3;
    return specific ? gain : 0;
  };

  const covered = new Set<string>();
  const picked: Candidate[] = [];
  let bestScore = Number.NEGATIVE_INFINITY;
  while (picked.length < MAX_SENTENCES) {
    let best: Candidate | undefined;
    let bestRank = 0;
    let bestGain = 0;
    for (const c of candidates) {
      if (picked.includes(c)) continue;
      const gain = gainOf(c, covered);
      if (modelScores) {
        // The first sentence is simply the best-scoring one; later ones must also add terms.
        if (picked.length > 0 && (gain === 0 || c.score < bestScore - SCORE_WINDOW)) continue;
        if (!best || c.score > bestRank) {
          best = c;
          bestRank = c.score;
          bestGain = gain;
        }
      } else {
        const lexical = gain * c.weight;
        if (lexical > bestRank) {
          best = c;
          bestRank = lexical;
          bestGain = gain;
        }
      }
    }
    if (!best) break;
    if (picked.length > 0 && bestGain / total < MIN_GAIN_SHARE) break;
    if (picked.length === 0) bestScore = best.score;
    picked.push(best);
    // Only body matches count as covered; a heading match is context, not the answer itself.
    for (const t of terms) {
      if (termMatches(t, best.body)) covered.add(t);
    }
  }

  return picked
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map(({ text, chunk }) => ({ text, chunk }));
}

/** Compose an answer from picked sentences, numbering each source section once. */
export function composeExtractive(parts: PickedSentence[][]): { answer: string; citations: Citation[] } {
  const numbers = new Map<string, number>();
  const citations: Citation[] = [];
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const byChunk = new Map<string, string[]>();
    for (const { text, chunk } of part) {
      if (seen.has(`${chunk.id}|${text}`)) continue;
      seen.add(`${chunk.id}|${text}`);
      byChunk.set(chunk.id, [...(byChunk.get(chunk.id) ?? []), text]);
      if (!numbers.has(chunk.id)) {
        numbers.set(chunk.id, numbers.size + 1);
        citations.push(citationFor(chunk, numbers.size));
      }
    }
    for (const [id, sentences] of byChunk) {
      lines.push(`${sentences.map(ensureEnd).join(" ")} [${numbers.get(id)}]`);
    }
  }
  return { answer: lines.join("\n"), citations };
}

function ensureEnd(sentence: string): string {
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}
