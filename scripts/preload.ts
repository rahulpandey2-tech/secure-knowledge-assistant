import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";

// Downloads the embedding and reranker models and builds the embedding cache, so the
// service starts quickly and (in Docker) never needs network access at runtime.
const kb = await KnowledgeBase.load();
console.log(`Models ready: ${kb.hasModels}. Chunking: ${kb.chunkMode}.`);
