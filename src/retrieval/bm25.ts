import { allTokens } from "./text.js";

/**
 * Small BM25 index. One index is built per visibility set (team), so term statistics
 * never include documents the caller is not allowed to see.
 */
export class BM25 {
  private readonly docTerms: Map<string, number>[];
  private readonly docLengths: number[];
  private readonly docFreq = new Map<string, number>();
  private readonly avgLength: number;

  constructor(texts: string[], private readonly k1 = 1.2, private readonly b = 0.75) {
    this.docTerms = texts.map((text) => {
      const counts = new Map<string, number>();
      for (const token of allTokens(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
      return counts;
    });
    this.docLengths = this.docTerms.map((counts) => [...counts.values()].reduce((a, c) => a + c, 0));
    this.avgLength = this.docLengths.reduce((a, c) => a + c, 0) / Math.max(1, this.docLengths.length);
    for (const counts of this.docTerms) {
      for (const term of counts.keys()) this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
    }
  }

  idf(term: string): number {
    const n = this.docFreq.get(term) ?? 0;
    const total = this.docTerms.length;
    return Math.log(1 + (total - n + 0.5) / (n + 0.5));
  }

  /** Returns document indexes with scores, best first. */
  search(queryTerms: string[], limit: number): { index: number; score: number }[] {
    const terms = [...new Set(queryTerms)];
    const scored: { index: number; score: number }[] = [];
    for (let i = 0; i < this.docTerms.length; i++) {
      const counts = this.docTerms[i] as Map<string, number>;
      const length = this.docLengths[i] as number;
      let score = 0;
      for (const term of terms) {
        const tf = counts.get(term);
        if (!tf) continue;
        const norm = tf + this.k1 * (1 - this.b + (this.b * length) / this.avgLength);
        score += this.idf(term) * ((tf * (this.k1 + 1)) / norm);
      }
      if (score > 0) scored.push({ index: i, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
