import fs from "node:fs";
import { buildAgent } from "../src/agent.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";

// Writes the agent graph, generated from the compiled LangGraph, to docs/.
//   docs/agent-graph.mmd   Mermaid source (rendered by GitHub in the README)
//   docs/agent-graph.png   image, rendered through mermaid.ink (needs network access)
const kb = await KnowledgeBase.load({ useModels: false });
const graph = buildAgent({ kb, llm: null }).getGraph();

fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/agent-graph.mmd", `${graph.drawMermaid()}\n`);
console.log("wrote docs/agent-graph.mmd");

try {
  const image = await graph.drawMermaidPng();
  fs.writeFileSync("docs/agent-graph.png", Buffer.from(await image.arrayBuffer()));
  console.log("wrote docs/agent-graph.png");
} catch (error) {
  console.warn(`PNG not written (${(error as Error).message}); the Mermaid file is enough for the README.`);
}
process.exit(0);
