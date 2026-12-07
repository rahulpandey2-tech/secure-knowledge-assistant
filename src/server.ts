import { createApp } from "./app.js";
import { config } from "./config.js";
import { KnowledgeService } from "./service.js";

const service = await KnowledgeService.create();
const app = createApp(service);

app.listen(config.port, () => {
  const { superseded, flagged } = service.kb.report;
  console.log(`Secure Knowledge Assistant listening on port ${config.port}`);
  console.log(`  chunking: ${service.kb.chunkMode}, models: ${service.kb.hasModels ? "on" : "off (lexical only)"}`);
  console.log(`  superseded versions skipped: ${superseded.length}, sections cleaned of instruction-like text: ${flagged.length}`);
  console.log(`  audit log: ${service.audit.path}`);
});
