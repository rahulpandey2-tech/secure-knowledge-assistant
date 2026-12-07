import { buildAgent, runAgent } from "./agent.js";
import { AuditLog } from "./audit.js";
import { fingerprint, KeyStore } from "./auth.js";
import { config } from "./config.js";
import { NOT_FOUND_MESSAGE } from "./constants.js";
import { createLlm, type Llm } from "./llm.js";
import { sanitizeQuestion } from "./question.js";
import { KnowledgeBase, type SectionResult, type SourceEntry } from "./retrieval/knowledge-base.js";
import { judgeRelevance } from "./retrieval/relevance.js";
import type { AskResult, Principal } from "./types.js";

/** An authenticated caller. `rawKey` is only used to scrub the key out of audit entries. */
export interface Caller {
  principal: Principal;
  rawKey: string;
}

export interface SearchResult {
  doc_id: string;
  title: string;
  version: string;
  section_id: string;
  section: string;
  text: string;
  score: number | null;
}

export type SearchOutcome = { status: "ok"; results: SearchResult[] } | { status: "not_found"; message: string };
export type SectionOutcome =
  | { status: "ok"; section: SectionResult }
  | { status: "not_found"; message: string };

const NOT_FOUND = { status: "not_found" as const, message: NOT_FOUND_MESSAGE };

export interface ServiceOptions {
  kb?: KnowledgeBase;
  llm?: Llm | null;
  keys?: KeyStore;
  audit?: AuditLog;
}

/**
 * The single place where every operation (API and MCP) is executed and audited.
 * The team always comes from the authenticated caller, never from tool arguments.
 */
export class KnowledgeService {
  private readonly agent: ReturnType<typeof buildAgent>;

  private constructor(
    readonly kb: KnowledgeBase,
    readonly keys: KeyStore,
    readonly audit: AuditLog,
    llm: Llm | null,
  ) {
    this.agent = buildAgent({ kb, llm });
  }

  static async create(options: ServiceOptions = {}): Promise<KnowledgeService> {
    const kb = options.kb ?? (await KnowledgeBase.load());
    const keys = options.keys ?? KeyStore.fromFile(config.keysFile);
    const audit = options.audit ?? new AuditLog(config.logDir);
    const llm = options.llm === undefined ? createLlm() : options.llm;
    return new KnowledgeService(kb, keys, audit, llm);
  }

  /** Log a rejected request. Reveals nothing about why the key was rejected. */
  logUnauthorized(tool: string, rawKey: string | undefined): void {
    this.audit.record({ tool, team: "-", keyId: fingerprint(rawKey), query: "-", outcome: "unauthorized" }, rawKey);
  }

  async ask(caller: Caller, question: string): Promise<AskResult> {
    const { team, keyId } = caller.principal;
    const started = Date.now();
    try {
      const result = await runAgent(this.agent, team, question);
      this.audit.record(
        {
          tool: "ask",
          team,
          keyId,
          query: question,
          outcome: result.status,
          detail: {
            sources: result.citations.map((c) => `${c.doc_id}#${c.section_id}`),
            steps: result.trace,
            ms: Date.now() - started,
          },
        },
        caller.rawKey,
      );
      return { status: result.status, answer: result.answer, citations: result.citations };
    } catch (error) {
      this.audit.record({ tool: "ask", team, keyId, query: question, outcome: "error" }, caller.rawKey);
      throw error;
    }
  }

  async searchKnowledge(caller: Caller, query: string, topK = 5): Promise<SearchOutcome> {
    const { team, keyId } = caller.principal;
    const cleaned = sanitizeQuestion(query).text;
    let outcome: SearchOutcome = NOT_FOUND;
    if (cleaned) {
      const hits = await this.kb.search(team, cleaned, { topK: Math.max(topK, 5) });
      const verdict = judgeRelevance(cleaned, hits, (t) => this.kb.idf(team, t));
      if (verdict.relevant) {
        outcome = {
          status: "ok",
          results: verdict.evidence.slice(0, topK).map((h) => ({
            doc_id: h.chunk.docId,
            title: h.chunk.title,
            version: h.chunk.version,
            section_id: h.chunk.sectionId,
            section: h.chunk.section,
            text: h.chunk.text,
            score: h.rerank === null ? null : Number(h.rerank.toFixed(3)),
          })),
        };
      }
    }
    this.audit.record(
      {
        tool: "search_knowledge",
        team,
        keyId,
        query,
        outcome: outcome.status,
        detail: outcome.status === "ok" ? { sources: outcome.results.map((r) => `${r.doc_id}#${r.section_id}`) } : undefined,
      },
      caller.rawKey,
    );
    return outcome;
  }

  getDocumentSection(caller: Caller, docId: string, sectionId: string): SectionOutcome {
    const { team, keyId } = caller.principal;
    // A restricted section and a section that does not exist take the same path and return the
    // same result: the lookup only ever searches what this team is allowed to see.
    const section = this.kb.getSection(team, docId, sectionId);
    const outcome: SectionOutcome = section ? { status: "ok", section } : NOT_FOUND;
    this.audit.record(
      {
        tool: "get_document_section",
        team,
        keyId,
        query: `${docId}#${sectionId}`,
        outcome: outcome.status,
      },
      caller.rawKey,
    );
    return outcome;
  }

  listSources(caller: Caller): SourceEntry[] {
    const { team, keyId } = caller.principal;
    const sources = this.kb.listSources(team);
    this.audit.record(
      { tool: "list_sources", team, keyId, query: "-", outcome: "ok", detail: { count: sources.length } },
      caller.rawKey,
    );
    return sources;
  }
}
