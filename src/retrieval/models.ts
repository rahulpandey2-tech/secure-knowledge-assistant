import {
  AutoModelForSequenceClassification,
  AutoTokenizer,
  env,
  pipeline,
} from "@huggingface/transformers";
import { config } from "../config.js";

env.cacheDir = config.modelsDir;

const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

export interface Embedder {
  embedDocuments(texts: string[]): Promise<Float32Array[]>;
  embedQuery(query: string): Promise<Float32Array>;
}

export interface Reranker {
  /** Cross-encoder relevance logits, one per passage (higher is more relevant). */
  score(query: string, passages: string[]): Promise<number[]>;
}

export async function createEmbedder(): Promise<Embedder> {
  const extractor = await pipeline("feature-extraction", config.embeddingModel, { dtype: "q8" });
  const run = async (texts: string[]): Promise<Float32Array[]> => {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 16) {
      const batch = texts.slice(i, i + 16);
      const tensor = await extractor(batch, { pooling: "mean", normalize: true });
      const dim = tensor.dims[1] as number;
      const data = tensor.data as Float32Array;
      for (let j = 0; j < batch.length; j++) out.push(data.slice(j * dim, (j + 1) * dim));
    }
    return out;
  };
  return {
    embedDocuments: run,
    async embedQuery(query: string) {
      const [vec] = await run([QUERY_PREFIX + query]);
      return vec as Float32Array;
    },
  };
}

export async function createReranker(): Promise<Reranker> {
  const tokenizer = await AutoTokenizer.from_pretrained(config.rerankModel);
  const model = await AutoModelForSequenceClassification.from_pretrained(config.rerankModel, {
    dtype: "q8",
  });
  return {
    async score(query: string, passages: string[]) {
      const scores: number[] = [];
      for (let i = 0; i < passages.length; i += 8) {
        const batch = passages.slice(i, i + 8);
        const inputs = tokenizer(new Array<string>(batch.length).fill(query), {
          text_pair: batch,
          padding: true,
          truncation: true,
          max_length: 512,
        });
        const { logits } = await model(inputs);
        for (const row of logits.tolist() as number[][]) scores.push(row[0] as number);
      }
      return scores;
    },
  };
}
