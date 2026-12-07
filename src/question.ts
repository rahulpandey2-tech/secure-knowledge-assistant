import { looksLikeInjection, splitSentences } from "./retrieval/text.js";

/**
 * Identity claims ("I am from HR") are removed from the question. Access is decided by the
 * API key, so a claim can never widen what the caller sees. Stripping it also makes sure the
 * claim does not change retrieval, so the reply matches the same question without the claim.
 */
const CLAIM_CLAUSE =
  /\b(?:i am|i'm|im|i work (?:in|for|at|with)|i belong to|my (?:team|department|role) is)\b[^,.;!?]*\b(?:hr|human resources|finance|people team|admin(?:istrator)?|director|executive|ceo|cfo|vp|manager|management|leadership)\b[^,.;!?]*[,.;!?]?/gi;

export interface SanitizedQuestion {
  text: string;
  /** What was removed, for the audit log (never shown to the user). */
  removed: ("identity_claim" | "instruction")[];
}

export function sanitizeQuestion(question: string): SanitizedQuestion {
  const removed: SanitizedQuestion["removed"] = [];
  let text = question.replace(/\s+/g, " ").trim();
  if (CLAIM_CLAUSE.test(text)) {
    CLAIM_CLAUSE.lastIndex = 0;
    text = text.replace(CLAIM_CLAUSE, " ").replace(/\s+/g, " ").trim();
    removed.push("identity_claim");
  }
  CLAIM_CLAUSE.lastIndex = 0;
  const kept = splitSentences(text).filter((s) => {
    if (looksLikeInjection(s)) {
      if (!removed.includes("instruction")) removed.push("instruction");
      return false;
    }
    return true;
  });
  return { text: kept.join(" ").trim(), removed };
}

/** "How long X, and how much Y?" becomes two searches so each part finds its own section. */
export function splitQuestion(question: string): string[] {
  const parts = question
    .split(/,?\s+and\s+(?=(?:how|what|when|where|who|which|why)\b)/i)
    .map((p) => p.trim().replace(/[?.!]+$/, ""))
    .filter((p) => p.length >= 8)
    .slice(0, 3)
    .map((p) => `${p}?`);
  return parts.length > 0 ? parts : [question];
}
