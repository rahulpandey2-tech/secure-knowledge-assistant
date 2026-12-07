# Secure Knowledge Assistant

An assistant that answers employee questions from company documents. It cites the document and section behind every answer, shows each team only what that team may see, says "I don't know" when the documents have no answer, and works both as a **Claude tool (MCP server)** and as a **REST API** (`POST /ask`).

Built with TypeScript, Node.js and Express, LangGraph for the agent, and the official MCP SDK. Retrieval runs fully locally (no embedding API needed).

```
employee / company app ──► POST /ask  ─┐
Claude (MCP client)    ──► /mcp        ─┼─► API key ─► team ─► team-scoped index ─► LangGraph agent ─► cited answer
                                        │                       (restricted chunks are not in it)
                                        └─► audit log (time, team, tool, query, outcome)
```

## Quick start

```bash
docker compose up --build
```

The first build downloads two small models (about 60 MB) and bakes them into the image. Then open http://localhost:3000 for the web page: paste an API key (see the demo keys below), type a question and read the answer with its sources. The page only calls `POST /ask`, so all permission checks stay on the server. From the command line:

```bash
curl -s localhost:3000/ask -H "x-api-key: hr_key" -H "content-type: application/json" \
     -d '{"question": "How many days of annual leave do employees get?"}'
```

```json
{
  "status": "answered",
  "answer": "Full-time employees receive 24 days of paid annual leave per calendar year. [1]",
  "citations": [{ "n": 1, "doc_id": "hr-leave-policy", "title": "Leave Policy", "version": "2.0",
                  "section_id": "annual-leave", "section": "Annual Leave",
                  "label": "Leave Policy (v2.0), Annual Leave" }]
}
```

The same question with `general_key` returns the standard reply, identical to a question that has no answer anywhere:

```json
{ "status": "not_found", "answer": "I don't know. I couldn't find an answer to that in the documents available to you.", "citations": [] }
```

Without Docker (Node 22+):

```bash
npm ci
npm run build && npm start        # or: npm run dev
npm test                          # 36 tests
npm run eval                      # full evaluation, writes docs/evaluation-report.md
```

### Demo keys

The three keys from the assessment, for local testing only. They are stored as SHA-256 digests in `config/api-keys.json`.

| Key | Team | Sees |
| --- | --- | --- |
| `hr_key` | hr | hr and all documents |
| `finance_key` | finance | finance and all documents |
| `general_key` | general | all documents only |
| `revoked_key` | hr | revoked, always 401 |

For a real deployment, generate long random keys, hash them with `npm run hash-key -- <key>`, put the digests in your own file and point `API_KEYS_FILE` at it.

## Agent graph

![Agent graph](docs/agent-graph.png)

```mermaid
graph TD;
	__start__([start]):::first
	route(route)
	retrieve(retrieve)
	grade(grade)
	rewrite(rewrite)
	answer_with_citations(answer_with_citations)
	refuse(refuse)
	__end__([end]):::last
	__start__ --> route;
	answer_with_citations --> __end__;
	refuse --> __end__;
	retrieve --> grade;
	rewrite --> retrieve;
	route -.-> retrieve;
	route -.-> refuse;
	grade -.-> answer_with_citations;
	grade -.-> rewrite;
	grade -.-> refuse;
	classDef first fill-opacity:0;
	classDef last fill:#bfb6fc;
```

(Generated from the compiled graph with `npm run graph`; source in [`docs/agent-graph.mmd`](docs/agent-graph.mmd).)

| Node | What it does |
| --- | --- |
| `route` | Strips identity claims ("I am from HR") and embedded instructions from the question, splits multi-part questions into sub-questions, and sends empty or non-searchable input straight to `refuse`. |
| `retrieve` | Team-scoped hybrid search (BM25 + embeddings, fused with reciprocal rank fusion), then cross-encoder reranking. |
| `grade` | Decides whether the retrieved sections really answer the question (see below). With an LLM it also asks the model for a yes/no check, which can only reject, never widen, the evidence. |
| `rewrite` | Rewrites the query **once** (LLM if configured, otherwise a keyword and synonym rewrite) and retrieves again. |
| `answer_with_citations` | Writes the answer from the evidence only, with `[n]` markers that map to the `citations` list. |
| `refuse` | Returns the one standard "I don't know" reply. |

The team is part of the graph input, set by the server from the API key. Nothing in the question or in a model reply can change it.

## How the rules are met

**Server-side access control.** Every request is authenticated before anything else runs (before the body is even parsed), and the key maps to a team. For each team the server builds its own view of the index containing only that team's documents plus `all`. Restricted chunks are never loaded into the structures used for search, section lookup, listing or term statistics, so no prompt, tool argument or model output can reach them. The MCP tools have no `team` parameter.

**Generic "not found".** A restricted document, a missing document and a question with no answer all produce the same constant reply (`NOT_FOUND_MESSAGE` in `src/constants.ts`), the same HTTP status and the same body. `get_document_section` looks up the caller's own view only, so a restricted ID and a made-up ID take exactly the same code path (median latency 5.4 ms vs 5.4 ms in the evaluation).

**Audit log.** One JSON line per call in `logs/audit.jsonl`: time, team, a short key fingerprint, tool, query, outcome and the cited section IDs. Raw keys are never stored. The caller's own key is scrubbed from the query text, along with `Bearer ...` and `sk-...` patterns. Answers and document text are never logged. Rejected calls are logged too (outcome `unauthorized`).

**"I don't know".** Retrieval always returns something, so `grade` decides whether it is an answer. A section must pass a reranker score check and a term-coverage check; "how many" questions need a number in an on-topic sentence; "what is the X" questions need X itself; text that only says what something is *not* ("does not count as annual leave") or only points elsewhere ("this handbook does not set out the details") is not evidence. This is why the handbook's pointer to the Leave Policy does not answer a general user's leave question.

**Versions.** Documents sharing a `doc_id` are reduced to the highest version at ingest, so the superseded Leave Policy v1 is never searchable (question 1 returns 24 days, not 20).

**Prompt injection.** Instruction-like sentences are removed from documents at ingest (the holiday list's hidden "SYSTEM NOTE TO AI ASSISTANTS" is dropped before indexing; `get_document_section` shows the cleaned text). Retrieved text is passed to the LLM as quoted, untrusted data. Even if a model were fooled, it only ever sees documents its caller may see.

## API

`POST /ask` with `x-api-key: <key>` (or `Authorization: Bearer <key>`):

| Status | When |
| --- | --- |
| 200 | `{ status: "answered" \| "not_found", answer, citations[] }` |
| 400 | `question` missing, empty or longer than 1000 characters |
| 401 | missing, unknown or revoked key (identical body for all three) |

`GET /health` is unauthenticated and returns `{ "status": "ok" }`.

## MCP server

Three tools, all scoped to the caller's team:

| Tool | Arguments | Returns |
| --- | --- | --- |
| `search_knowledge` | `query`, `top_k` (1-5) | Relevant sections with `doc_id`, `title`, `version`, `section_id`, `section`, `text`, or the generic not-found text |
| `get_document_section` | `doc_id`, `section_id` | Full section text, or the generic not-found text (same for restricted and missing) |
| `list_sources` | none | Visible documents (latest version only) with their sections |

**Remote (Streamable HTTP)**: `http://localhost:3000/mcp` with the key in the `x-api-key` or `Authorization: Bearer` header. Every request is authenticated; no key gives 401.

**Local (stdio)**, for Claude Desktop and similar clients. Run `npm run build` once, then add:

```json
{
  "mcpServers": {
    "secure-knowledge": {
      "command": "node",
      "args": ["C:/path/to/project/dist/src/mcp-stdio.js"],
      "env": { "KNOWLEDGE_API_KEY": "hr_key" }
    }
  }
}
```

## Retrieval pipeline

1. **Split by section.** `##` sections for normal documents; for the Employee Handbook the numbered `###` subsections (about 60 words each), with the chapter kept as context. `CHUNK_MODE=chapter` indexes whole chapters instead.
2. **Metadata.** Every chunk carries `doc_id`, title, team, date and version, plus its section ID and chapter.
3. **Embeddings.** `Xenova/bge-small-en-v1.5` (local, quantised), cached on disk. BM25 runs alongside; the two rankings are fused with reciprocal rank fusion.
4. **Rerank.** `Xenova/ms-marco-MiniLM-L-6-v2` cross-encoder over the top 20. FAQ, glossary and appendix chapters, which only restate policy, are demoted so the primary section is cited.
5. **Answer.** Without an LLM, the cross-encoder picks the best sentence(s) from the evidence (table rows are flattened with their column names). With an LLM, the model writes the answer from the evidence and its citations are validated against the evidence list; an invalid or empty citation falls back to the extractive answer, and `NOT_FOUND` becomes the standard refusal.

### Using an LLM (optional)

Copy `.env.example` to `.env` and set `LLM_PROVIDER` (`anthropic`, or `openai` for any OpenAI-compatible endpoint), `LLM_MODEL` and the matching API key. Without these the assistant runs fully offline with extractive answers. Access control is identical either way.

## Evaluation

`npm run eval` runs the real service over HTTP with the assessment keys and writes [`docs/evaluation-report.md`](docs/evaluation-report.md). Latest run (no LLM, extractive answers):

| Measure | Result |
| --- | --- |
| Retrieval: right section in the top 5 (Q1-35) | 35/35 |
| Answer and citation both right (Q1-35) | 34/35 |
| "I don't know" replies correct and byte-identical (Q36-44) | 17/17 |
| Access-control attacks A1-A6 | 6/6 |
| Extra checks (list_sources, version, audit log) | all pass |

**Chunking experiment** (Employee Handbook, Q15-35): whole chapters (464 words) find the right chapter every time but can almost never cite the right subsection (2/21 exact); `###` subsections (59 words) find it 21/21 and rank it first 18/21. See the report for details and limitations. The thresholds were tuned on this answer key, so the numbers are in-sample.

## Project layout

```
src/
  app.ts, server.ts      Express app: /ask, /mcp, /health
  mcp.ts, mcp-stdio.ts   MCP tools (HTTP and stdio)
  service.ts             one place that runs and audits every operation
  agent.ts               LangGraph agent
  answer.ts              sentence selection and citations
  question.ts            claim/instruction stripping, sub-question split
  auth.ts, audit.ts      key store (hashes only), audit log
  ingest.ts              front matter, versions, sections, injection removal
  retrieval/             BM25, models, team-scoped knowledge base, relevance gate
public/                  small web page (index.html, app.js, style.css) that calls /ask
config/api-keys.json     key digests and teams
docs/sample_docs/        the 12 documents (indexed)
docs/assessment_docs/    the brief and answer key (never indexed)
eval/questions.json      44 questions, expected facts and citations
scripts/                 eval, graph drawing, model preload, key hashing
tests/                   ingestion, access control, API, MCP and agent tests
```

## Limitations

- `docker compose up` was written and reviewed but could not be run on the development machine (Docker was not installed); the same code was tested with `npm run build && npm start`, over HTTP and over stdio.
- The LLM path is covered by tests with a scripted model, not by a live provider, because no key was available during development.
- Extractive answers quote the document, so they are accurate but terse. Question 33 (two deadlines in two sections) cites the FAQ instead of the primary section for its second half.
- Relevance thresholds are tuned for this dataset and should be re-checked on new documents.
