import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Project root: the nearest parent folder with a package.json, so paths work from any cwd. */
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
  return dir;
}
const root = findRoot();

// Load a local .env file when present (Node >= 21.7). Real environment variables win.
try {
  process.loadEnvFile(path.join(root, ".env"));
} catch {
  // no .env file: rely on the process environment
}

const env = process.env;

export type ChunkMode = "subsection" | "chapter";
export type LlmProvider = "none" | "anthropic" | "openai";

function resolveLlmProvider(): LlmProvider {
  const explicit = env.LLM_PROVIDER?.toLowerCase();
  if (explicit === "anthropic" || explicit === "openai" || explicit === "none") return explicit;
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  if (env.OPENAI_API_KEY) return "openai";
  return "none";
}

export const config = {
  port: Number(env.PORT ?? 3000),
  publicDir: path.resolve(root, "public"),
  docsDir: path.resolve(root, env.DOCS_DIR ?? "docs/sample_docs"),
  modelsDir: path.resolve(root, env.MODELS_DIR ?? "data/models"),
  indexDir: path.resolve(root, env.INDEX_DIR ?? "data/index"),
  logDir: path.resolve(root, env.LOG_DIR ?? "logs"),
  keysFile: path.resolve(root, env.API_KEYS_FILE ?? "config/api-keys.json"),
  chunkMode: (env.CHUNK_MODE === "chapter" ? "chapter" : "subsection") as ChunkMode,
  retrievalModels: env.RETRIEVAL_MODELS !== "off",
  embeddingModel: env.EMBEDDING_MODEL ?? "Xenova/bge-small-en-v1.5",
  rerankModel: env.RERANK_MODEL ?? "Xenova/ms-marco-MiniLM-L-6-v2",
  maxQuestionChars: 1000,
  llm: {
    provider: resolveLlmProvider(),
    model: env.LLM_MODEL ?? "",
    baseUrl: env.LLM_BASE_URL ?? "",
    anthropicKey: env.ANTHROPIC_API_KEY ?? "",
    openaiKey: env.OPENAI_API_KEY ?? "",
    timeoutMs: Number(env.LLM_TIMEOUT_MS ?? 30000),
  },
};
