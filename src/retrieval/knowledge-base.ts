import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, type ChunkMode } from "../config.js";
import { ingest, type IngestReport } from "../ingest.js";
import type { Chunk, DocMeta } from "../types.js";
import { BM25 } from "./bm25.js";
import { createEmbedder, createReranker, type Embedder, type Reranker } from "./models.js";
import { contentTerms } from "./text.js";

export interface Hit {
  chunk: Chunk;
  /** Cross-encoder logit, or null when the reranker is disabled. */
  rerank: number | null;
  /** Reciprocal-rank-fusion score of BM25 and embedding search. */
  fused: number;
  /** Final ranking score. */
  score: number;
}

export interface SectionResult {
  docId: string;
  title: string;
  version: string;
  team: string;
  sectionId: string;
  section: string;
  chapter: string | null;
  text: string;
}

export interface SourceEntry {
  doc_id: string;
  title: string;
  version: string;
  date: string;
  team: string;
  sections: { section_id: string; section: string }[];
}

/** Everything a team may see, and nothing else. Restricted chunks never enter this structure. */
interface TeamView {
  chunks: Chunk[];
  vectors: Float32Array[] | null;
  byKey: Map<string, Chunk>;
  docs: DocMeta[];
  bm25: BM25;
}

const RRF_K = 60;
const SECONDARY_PENALTY = 4.0;

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] as number) * (b[i] as number);
  return dot;
}

export interface KnowledgeBaseOptions {
  docsDir?: string;
  chunkMode?: ChunkMode;
  useModels?: boolean;
}

export class KnowledgeBase {
  private readonly views = new Map<string, TeamView>();

  private constructor(
    private readonly docs: DocMeta[],
    private readonly chunks: Chunk[],
    private readonly vectors: Float32Array[] | null,
    private readonly embedder: Embedder | null,
    private readonly reranker: Reranker | null,
    readonly report: IngestReport,
    readonly chunkMode: ChunkMode,
  ) {}

  static async load(options: KnowledgeBaseOptions = {}): Promise<KnowledgeBase> {
    const docsDir = options.docsDir ?? config.docsDir;
    const chunkMode = options.chunkMode ?? config.chunkMode;
    const useModels = options.useModels ?? config.retrievalModels;
    const { docs, chunks, report } = ingest(docsDir, chunkMode);

    let embedder: Embedder | null = null;
    let reranker: Reranker | null = null;
    let vectors: Float32Array[] | null = null;
    if (useModels) {
      embedder = await createEmbedder();
      reranker = await createReranker();
      vectors = await KnowledgeBase.embedChunks(chunks, embedder);
    }
    return new KnowledgeBase(docs, chunks, vectors, embedder, reranker, report, chunkMode);
  }

  /** Embeddings are cached on disk, keyed by model and chunk text. */
  private static async embedChunks(chunks: Chunk[], embedder: Embedder): Promise<Float32Array[]> {
    const hash = crypto.createHash("sha256").update(config.embeddingModel);
    for (const c of chunks) hash.update("\0").update(c.rankText);
    const file = path.join(config.indexDir, `embeddings-${hash.digest("hex").slice(0, 24)}.json`);
    try {
      const cached = JSON.parse(fs.readFileSync(file, "utf8")) as string[];
      if (cached.length === chunks.length) {
        return cached.map((b64) => {
          const buf = Buffer.from(b64, "base64");
          return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
        });
      }
    } catch {
      // no usable cache: compute below
    }
    const vectors = await embedder.embedDocuments(chunks.map((c) => c.rankText));
    fs.mkdirSync(config.indexDir, { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify(vectors.map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64"))),
    );
    return vectors;
  }

  private viewFor(team: string): TeamView {
    const key = team.trim().toLowerCase();
    const cached = this.views.get(key);
    if (cached) return cached;
    const visible = (tag: string) => tag === "all" || tag === key;
    const indexes = this.chunks.flatMap((c, i) => (visible(c.team) ? [i] : []));
    const chunks = indexes.map((i) => this.chunks[i] as Chunk);
    const view: TeamView = {
      chunks,
      vectors: this.vectors ? indexes.map((i) => (this.vectors as Float32Array[])[i] as Float32Array) : null,
      byKey: new Map(chunks.map((c) => [`${c.docId}#${c.sectionId}`.toLowerCase(), c])),
      docs: this.docs.filter((d) => visible(d.team)),
      bm25: new BM25(chunks.map((c) => c.rankText)),
    };
    this.views.set(key, view);
    return view;
  }

  /** Inverse document frequency of a stemmed term within what this team can see. */
  idf(team: string, term: string): number {
    return this.viewFor(team).bm25.idf(term);
  }

  listSources(team: string): SourceEntry[] {
    const view = this.viewFor(team);
    return view.docs.map((doc) => ({
      doc_id: doc.docId,
      title: doc.title,
      version: doc.version,
      date: doc.date,
      team: doc.team,
      sections: view.chunks
        .filter((c) => c.docId === doc.docId)
        .map((c) => ({ section_id: c.sectionId, section: c.section })),
    }));
  }

  /** Returns undefined for a restricted section and for a section that does not exist. */
  getSection(team: string, docId: string, sectionId: string): SectionResult | undefined {
    const view = this.viewFor(team);
    const wanted = `${docId.trim()}#${sectionId.trim()}`.toLowerCase();
    const chunk = view.byKey.get(wanted);
    if (chunk) return toSection(chunk, chunk.text);
    // A bare chapter number ("5") returns all of its visible subsections.
    if (/^\d+$/.test(sectionId.trim())) {
      const children = view.chunks.filter(
        (c) => c.docId.toLowerCase() === docId.trim().toLowerCase() && c.sectionId.startsWith(`${sectionId.trim()}.`),
      );
      const first = children[0];
      if (first) {
        const text = children.map((c) => `### ${c.section}\n\n${c.text}`).join("\n\n");
        return { ...toSection(first, text), sectionId: sectionId.trim(), section: first.chapter ?? first.section };
      }
    }
    return undefined;
  }

  async search(team: string, query: string, options: { topK?: number; candidates?: number } = {}): Promise<Hit[]> {
    const topK = options.topK ?? 5;
    const candidateCount = options.candidates ?? 20;
    const view = this.viewFor(team);
    if (view.chunks.length === 0) return [];

    const fused = new Map<number, number>();
    const addRanks = (ranked: number[]) =>
      ranked.forEach((index, rank) => fused.set(index, (fused.get(index) ?? 0) + 1 / (RRF_K + rank + 1)));

    addRanks(view.bm25.search(contentTerms(query), 30).map((r) => r.index));
    if (this.embedder && view.vectors) {
      const q = await this.embedder.embedQuery(query);
      const dense = view.vectors
        .map((v, index) => ({ index, score: cosine(q, v) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 30);
      addRanks(dense.map((r) => r.index));
    }

    const candidates = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, candidateCount);
    let hits: Hit[];
    if (this.reranker && candidates.length > 0) {
      const scores = await this.reranker.score(
        query,
        candidates.map(([index]) => (view.chunks[index] as Chunk).rankText),
      );
      hits = candidates.map(([index, fusedScore], i) => {
        const chunk = view.chunks[index] as Chunk;
        const rerank = scores[i] as number;
        return { chunk, rerank, fused: fusedScore, score: rerank - (chunk.secondary ? SECONDARY_PENALTY : 0) };
      });
    } else {
      hits = candidates.map(([index, fusedScore]) => {
        const chunk = view.chunks[index] as Chunk;
        return { chunk, rerank: null, fused: fusedScore, score: fusedScore * (chunk.secondary ? 0.9 : 1) };
      });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  /** Cross-encoder scores for arbitrary passages (used to pick answer sentences); null without models. */
  async scorePassages(query: string, passages: string[]): Promise<number[] | null> {
    if (!this.reranker || passages.length === 0) return null;
    return this.reranker.score(query, passages);
  }

  get hasModels(): boolean {
    return this.reranker !== null;
  }
}

function toSection(chunk: Chunk, text: string): SectionResult {
  return {
    docId: chunk.docId,
    title: chunk.title,
    version: chunk.version,
    team: chunk.team,
    sectionId: chunk.sectionId,
    section: chunk.section,
    chapter: chunk.chapter,
    text,
  };
}
