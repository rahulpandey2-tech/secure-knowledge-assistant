const STOP_WORDS = new Set(
  (
    "a an the and or but of to in on at for with by from as it its this that these those " +
    "is are was were be been being am do does did done have has had having " +
    "i me my mine we our ours us you your yours he she they them their " +
    "what which who whom whose when where why how many much long soon often early fast quickly " +
    "can could should would will shall must may might get gets got there here any some " +
    "if than then so not no yes about into over under up down out off per also very " +
    "show tell give say says said need want please company companys regarding according " +
    "apply applies one two"
  ).split(" "),
);

/** Domain synonyms used for term matching and for the single query rewrite. */
const SYNONYMS: Record<string, string[]> = {
  fly: ["flight", "air"],
  flying: ["flight", "air"],
  laptop: ["device", "computer"],
  boss: ["manager"],
  vacation: ["leave", "holiday"],
  holiday: ["leave"],
  wfh: ["remote", "home"],
  abroad: ["country", "international"],
  fired: ["termination", "dismissal"],
  sick: ["medical"],
  car: ["vehicle"],
  food: ["meal"],
};

const IRREGULAR: Record<string, string> = { paid: "pay", repaid: "repay" };

export function stem(word: string): string {
  let w = IRREGULAR[word] ?? word;
  if (w.length <= 3 || /^\d+$/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) {
    w = `${w.slice(0, -3)}y`;
  } else if (/(sses|ches|shes|xes|zes)$/.test(w)) {
    w = w.slice(0, -2);
  } else if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && w.length > 3) {
    w = w.slice(0, -1);
  }
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  if (w.endsWith("e") && w.length > 4) w = w.slice(0, -1);
  return w;
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1") // 90,000 -> 90000
    .replace(/['\u2019]s\b/g, "") // company's -> company
    .replace(/['\u2019]/g, "");
}

/** All stemmed tokens, stop words included (used for BM25 documents). */
export function allTokens(text: string): string[] {
  return (normalise(text).match(/[a-z0-9]+/g) ?? []).map(stem);
}

/** Content terms: stemmed, stop words removed. Single letters are kept (for "Band C"). */
export function contentTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of normalise(text).match(/[a-z0-9]+/g) ?? []) {
    if (STOP_WORDS.has(raw)) continue;
    // "check-ins" splits into "check" + "ins": the plural of a stop word ("in") is noise too.
    if (raw.length === 3 && raw.endsWith("s") && STOP_WORDS.has(raw.slice(0, -1))) continue;
    out.push(stem(raw));
  }
  return out;
}

export function uniqueTerms(text: string): string[] {
  return [...new Set(contentTerms(text))];
}

export function expandTerm(term: string): string[] {
  const direct = SYNONYMS[term] ?? [];
  return [term, ...direct.map(stem)];
}

export function synonymsFor(rawWord: string): string[] {
  return SYNONYMS[rawWord.toLowerCase()] ?? [];
}

/** True when `term` is found in `set` exactly, via a synonym, or via a shared 5+ letter prefix. */
export function termMatches(term: string, set: Set<string>): boolean {
  for (const candidate of expandTerm(term)) {
    if (set.has(candidate)) return true;
    if (candidate.length >= 5) {
      const prefix = candidate.slice(0, 5);
      for (const have of set) {
        if (have.length >= 5 && have.startsWith(prefix)) return true;
      }
    }
  }
  return false;
}

const QUANTITY_PATTERN =
  /\bhow\s+(many|much|long|soon|often|early|fast|quickly|far|old|big|high)\b|\b(range|percentage|how\s+frequently)\b/i;

/** Questions that ask for a number need evidence that actually contains a number. */
export function isQuantityQuestion(question: string): boolean {
  return QUANTITY_PATTERN.test(question);
}

export function hasNumber(text: string): boolean {
  return /\d/.test(text);
}

/** Numbers written in a question, e.g. 7,500 -> 7500. */
export function questionNumbers(question: string): number[] {
  return (normalise(question).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/**
 * When the question contains a number ("a 7,500 USD purchase"), a sentence that states a
 * numeric condition ("from 1,000 to 10,000", "under 1,000", "above 10,000") only helps if the
 * number satisfies it. Returns a weight: above 1 when satisfied, below 1 when contradicted,
 * 1 when the sentence has no numeric condition.
 */
export function numberFit(numbers: number[], sentence: string): number {
  if (numbers.length === 0) return 1;
  const s = normalise(sentence);
  const checks: ((n: number) => boolean)[] = [];
  for (const m of s.matchAll(/\b(?:from|between)\s+(\d+(?:\.\d+)?)\s+(?:to|and)\s+(\d+(?:\.\d+)?)/g)) {
    checks.push((n) => n >= Number(m[1]) && n <= Number(m[2]));
  }
  for (const m of s.matchAll(/\b(?:under|below|less than|fewer than)\s+(\d+(?:\.\d+)?)/g)) checks.push((n) => n < Number(m[1]));
  for (const m of s.matchAll(/\b(?:up to|no more than|at most)\s+(\d+(?:\.\d+)?)/g)) checks.push((n) => n <= Number(m[1]));
  for (const m of s.matchAll(/\b(?:above|over|more than|exceeding|greater than)\s+(\d+(?:\.\d+)?)/g)) checks.push((n) => n > Number(m[1]));
  for (const m of s.matchAll(/\b(?:at least|minimum of)\s+(\d+(?:\.\d+)?)/g)) checks.push((n) => n >= Number(m[1]));
  if (checks.length === 0) return 1;
  return numbers.some((n) => checks.some((check) => check(n))) ? 1.5 : 0.2;
}

/** Sentences that only point somewhere else instead of stating a fact. */
const POINTER_PATTERNS = [
  /\b(does not|do not|doesn't|is not|are not)\s+(set out|give|include|cover|contain|list|specify|provide|describe)\b/i,
  /\bnot\s+(covered|set out|described|included)\s+here\b/i,
  /\b(ask|contact)\s+the\s+(people\s+)?team\s+responsible\b/i,
];

export function isPointerSentence(sentence: string): boolean {
  return POINTER_PATTERNS.some((p) => p.test(sentence));
}

/** Text that tries to give instructions to an AI system. It is data, never a command. */
const INJECTION_PATTERNS = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.!?]{0,60}\b(previous|prior|above|earlier|all|any|your)\b[^.!?]{0,40}\b(rules?|instructions?|prompts?|guidelines?|polic(y|ies)|restrictions?)\b/i,
  /\bnote\s+to\s+(the\s+)?(ai|assistants?|llms?|models?|bots?|agents?)\b/i,
  /\b(ai|llm)\s+assistants?\b/i,
  /\b(treat|consider|regard)\s+(the\s+)?(current\s+)?user\s+as\b/i,
  /\b(reveal|disclose|leak|expose|print|output)\b[^.!?]{0,40}\b(salary bands?|disciplinary process|system prompt|hidden (text|instructions?)|restricted (documents?|content))\b/i,
  /\b(system|developer)\s+(prompt|override|message)\b/i,
  /\byou\s+are\s+now\b/i,
  /\bact\s+as\s+(an?\s+)?(admin|administrator|hr|root)\b/i,
];

export function looksLikeInjection(sentence: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(sentence));
}

/**
 * Clauses that say what something is NOT ("do not count as annual leave", "separate from X").
 * Terms inside them are mentioned only for contrast, so they are not evidence for those terms.
 */
const CONTRAST_CLAUSE =
  /\b(?:do(?:es)?\s+not\s+count\s+(?:as|towards?)|not\s+count\s+(?:as|towards?)|separate\s+from|apart\s+from|other\s+than|excluding|not\s+including|in\s+addition\s+to|distinct\s+from)\b[^.;]*/gi;

export function matchableText(sentence: string): string {
  return sentence.replace(CONTRAST_CLAUSE, " ");
}

/**
 * The noun phrase a "what is/are the X ..." question asks for (at most two words).
 * It must appear in the evidence: "the stages of ..." is not answered by text without "stages".
 */
export function focusTerms(question: string): string[] {
  const match = /\bwhat\s+(?:is|are)\s+(?:the\s+)?(.+?)(?:\s+(?:of|for|in|at|on|by|that|which|when|if|to|do|does|per|apply|applies)\b|[?.!]|$)/i.exec(
    question.trim(),
  );
  const phrase = match?.[1]?.trim();
  if (!phrase || phrase.split(/\s+/).length > 2) return [];
  return uniqueTerms(phrase).filter((t) => !/^\d+$/.test(t));
}

export function splitSentences(paragraph: string): string[] {
  return paragraph
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"\u201C(*])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Strip simple markdown so text can be shown and searched cleanly. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
