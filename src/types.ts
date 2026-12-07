export interface DocMeta {
  docId: string;
  title: string;
  /** Visibility tag from the front matter: "hr", "finance" or "all". */
  team: string;
  date: string;
  version: string;
  status: string;
}

export interface Chunk {
  /** `${docId}#${sectionId}` */
  id: string;
  docId: string;
  title: string;
  team: string;
  date: string;
  version: string;
  /** Slug for normal documents ("annual-leave"), number for the handbook ("5.3"). */
  sectionId: string;
  /** Human readable section label, e.g. "Annual Leave" or "5.3 Working From Another Country". */
  section: string;
  /** Parent chapter label, e.g. "5. Remote and Hybrid Working" (handbook only). */
  chapter: string | null;
  /** Clean section text (markdown) with instruction-like text removed. */
  text: string;
  /** Evidence sentences: tables flattened, pointer and injection sentences removed. */
  sentences: string[];
  /** Text used for embeddings, BM25 and reranking. */
  rankText: string;
  /** True for FAQ, glossary and appendix chapters that restate primary policy sections. */
  secondary: boolean;
  /** True when instruction-like text was removed from this section. */
  flagged: boolean;
}

export interface Citation {
  n: number;
  doc_id: string;
  title: string;
  version: string;
  section_id: string;
  section: string;
  label: string;
}

export type AskStatus = "answered" | "not_found";

export interface AskResult {
  status: AskStatus;
  answer: string;
  citations: Citation[];
}

export interface Principal {
  team: string;
  /** Short, non-reversible fingerprint of the key (never the key itself). */
  keyId: string;
}

export interface AuditEntry {
  tool: string;
  team: string;
  keyId: string;
  query: string;
  outcome: string;
  detail?: Record<string, unknown>;
}
