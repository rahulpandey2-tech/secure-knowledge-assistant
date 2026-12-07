import type { Hit } from "./knowledge-base.js";
import {
  focusTerms,
  hasNumber,
  isQuantityQuestion,
  matchableText,
  termMatches,
  uniqueTerms,
} from "./text.js";

/**
 * Thresholds for deciding whether retrieved sections really answer the question.
 * A section must pass every check: reranker score, term coverage, the focus noun of
 * "what is the X" questions and (for "how many" style questions) the presence of a number.
 */
export const GATE = {
  /** Two tiers: a confident reranker score needs moderate term coverage, a weaker one needs high coverage. */
  strongRerank: 4,
  strongCoverage: 0.5,
  weakRerank: 0,
  weakCoverage: 0.7,
  /** Without the reranker only lexical coverage is available, so it must be stricter. */
  minCoverageLexical: 0.8,
  /** Extra sections within this many logits of the best one are kept as evidence. */
  evidenceWindow: 4,
  maxEvidence: 4,
};

export interface Judgement {
  relevant: boolean;
  evidence: Hit[];
  reason: string;
}

export type IdfFn = (term: string) => number;

/** Query terms worth matching. Pure numbers are parameters of the question, not facts to find. */
export function queryTerms(question: string): string[] {
  return uniqueTerms(question).filter((t) => !/^\d+$/.test(t));
}

/** Terms from the document title and section headings: context, worth half as much as body text. */
export function headingTerms(hit: Hit): Set<string> {
  const { chunk } = hit;
  return new Set(uniqueTerms(`${chunk.title} ${chunk.section} ${chunk.chapter ?? ""}`));
}

/** Every term the section states, headings included. */
export function evidenceTerms(hit: Hit): Set<string> {
  const body = hit.chunk.sentences.map(matchableText).join(" ");
  return new Set([...uniqueTerms(body), ...headingTerms(hit)]);
}

/**
 * How well one run of text (a sentence or two) covers the question's idf-weighted terms.
 * Body terms count fully, terms found only in the headings count half.
 */
export function coverageOf(terms: string[], body: Set<string>, heading: Set<string>, idf: IdfFn): number {
  let total = 0;
  let matched = 0;
  for (const t of terms) {
    const weight = idf(t);
    total += weight;
    if (termMatches(t, body)) matched += weight;
    else if (termMatches(t, heading)) matched += weight * 0.5;
  }
  return total === 0 ? 0 : matched / total;
}

/**
 * Best coverage by any single sentence or pair of adjacent sentences in the section. Looking
 * at a window instead of the whole section stops a FAQ-style section, which is a bag of
 * unrelated answers, from "covering" a question with terms scattered across entries.
 */
export function coverage(terms: string[], hit: Hit, idf: IdfFn, needsNumber = false): number {
  const heading = headingTerms(hit);
  const sentences = hit.chunk.sentences.map((s) => new Set(uniqueTerms(matchableText(s))));
  if (sentences.length === 0) return needsNumber ? 0 : coverageOf(terms, new Set(), heading, idf);
  const numeric = hit.chunk.sentences.map(hasNumber);
  const touches = (set: Set<string>) => terms.some((t) => termMatches(t, set));
  let best = 0;
  for (let i = 0; i < sentences.length; i++) {
    const first = sentences[i] as Set<string>;
    const second = sentences[i + 1];
    if (needsNumber) {
      // A "how many" answer must contain a number, in a sentence that is itself on topic.
      const numberHere = (numeric[i] && touches(first)) || (second && numeric[i + 1] && touches(second));
      if (!numberHere) continue;
    }
    const window = new Set([...first, ...(second ?? [])]);
    best = Math.max(best, coverageOf(terms, window, heading, idf));
  }
  return best;
}

/**
 * `query` supplies the terms to look for (it may have been rewritten); `original` is what the
 * user actually asked and decides "how many" and "what is the X" style requirements, which a
 * rewrite must not be able to drop.
 */
export function judgeRelevance(query: string, hits: Hit[], idf: IdfFn, original = query): Judgement {
  const terms = queryTerms(query);
  if (terms.length === 0) return { relevant: false, evidence: [], reason: "no searchable terms" };
  const needsNumber = isQuantityQuestion(original);
  const focus = focusTerms(original);

  const passing = hits.filter((hit) => {
    const have = evidenceTerms(hit);
    const covered = coverage(terms, hit, idf, needsNumber);
    if (hit.rerank === null) {
      if (covered < GATE.minCoverageLexical) return false;
    } else {
      const strong = hit.rerank >= GATE.strongRerank && covered >= GATE.strongCoverage;
      const weak = hit.rerank >= GATE.weakRerank && covered >= GATE.weakCoverage;
      if (!strong && !weak) return false;
    }
    if (focus.some((t) => !termMatches(t, have))) return false;
    return true;
  });

  const best = passing[0];
  if (!best) return { relevant: false, evidence: [], reason: "no section passed the relevance checks" };
  const evidence = passing
    .filter((h) => h.score >= best.score - GATE.evidenceWindow)
    .slice(0, GATE.maxEvidence);
  return { relevant: true, evidence, reason: "ok" };
}
