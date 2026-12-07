import fs from "node:fs";
import path from "node:path";
import type { ChunkMode } from "./config.js";
import type { Chunk, DocMeta } from "./types.js";
import {
  isPointerSentence,
  looksLikeInjection,
  splitSentences,
  stripMarkdown,
} from "./retrieval/text.js";

export interface RawDocument {
  meta: DocMeta;
  body: string;
}

export interface IngestReport {
  /** Documents dropped because a newer version of the same doc_id exists. */
  superseded: string[];
  /** `${docId}#${sectionId}` of sections where instruction-like text was removed. */
  flagged: string[];
}

export function parseFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { meta, body: match[2] ?? "" };
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function loadRawDocuments(dir: string): RawDocument[] {
  const docs: RawDocument[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(dir, file), "utf8"));
    if (!meta.doc_id || !meta.title || !meta.team) {
      throw new Error(`Document ${file} is missing doc_id, title or team in its front matter`);
    }
    docs.push({
      meta: {
        docId: meta.doc_id,
        title: meta.title,
        team: meta.team.toLowerCase(),
        date: meta.date ?? "",
        version: meta.version ?? "0",
        status: meta.status ?? "current",
      },
      body,
    });
  }
  return docs;
}

/** Keep only the newest version of each doc_id; superseded versions are never indexed. */
export function selectLatest(docs: RawDocument[]): { latest: RawDocument[]; superseded: string[] } {
  const byId = new Map<string, RawDocument>();
  const superseded: string[] = [];
  for (const doc of docs) {
    const current = byId.get(doc.meta.docId);
    if (!current) {
      byId.set(doc.meta.docId, doc);
    } else if (compareVersions(doc.meta.version, current.meta.version) > 0) {
      superseded.push(`${current.meta.docId} v${current.meta.version}`);
      byId.set(doc.meta.docId, doc);
    } else {
      superseded.push(`${doc.meta.docId} v${doc.meta.version}`);
    }
  }
  const latest = [...byId.values()].filter((d) => !/^superseded/i.test(d.meta.status));
  return { latest, superseded };
}

interface Section {
  chapterId: string | null;
  chapterLabel: string | null;
  id: string | null;
  label: string;
  lines: string[];
}

const NUMBERED = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/;

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function describeHeading(heading: string, level: 2 | 3): { id: string; label: string } {
  const numbered = NUMBERED.exec(heading);
  if (numbered) {
    const id = numbered[1] as string;
    return { id, label: level === 2 ? `${id}. ${numbered[2]}` : `${id} ${numbered[2]}` };
  }
  return { id: slug(heading), label: heading };
}

/** Split a document body into ## chapters and ### subsections. */
function splitSections(body: string): { chapters: Section[]; subsections: Section[] } {
  const chapters: Section[] = [];
  const subsections: Section[] = [];
  let chapter: Section | null = null;
  let sub: Section | null = null;
  let chapterIntro: Section | null = null;

  for (const line of body.split(/\r?\n/)) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h2) {
      const { id, label } = describeHeading(h2[1] as string, 2);
      chapter = { chapterId: id, chapterLabel: label, id, label, lines: [] };
      chapters.push(chapter);
      sub = null;
      chapterIntro = { ...chapter, lines: [] };
      subsections.push(chapterIntro);
    } else if (h3 && chapter) {
      const { id, label } = describeHeading(h3[1] as string, 3);
      sub = { chapterId: chapter.id, chapterLabel: chapter.label, id, label, lines: [] };
      subsections.push(sub);
      chapter.lines.push(line);
    } else if (/^#\s/.test(line)) {
      continue; // document title
    } else if (chapter) {
      chapter.lines.push(line);
      (sub ?? chapterIntro)?.lines.push(line);
    }
  }
  // Drop empty chapter-intro sections (chapters that start directly with a ### heading).
  return {
    chapters,
    subsections: subsections.filter((s) => s.lines.join("").trim() !== ""),
  };
}

/** Remove sentences that try to instruct an AI system. Returns the cleaned text. */
export function stripInjection(text: string): { text: string; removed: number } {
  let removed = 0;
  const lines = text.split(/\r?\n/).map((line) => {
    if (!line.trim() || line.trim().startsWith("|")) return line;
    const kept = splitSentences(line).filter((s) => {
      if (looksLikeInjection(s)) {
        removed++;
        return false;
      }
      return true;
    });
    return kept.join(" ");
  });
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), removed };
}

function flattenTable(rows: string[]): string[] {
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => stripMarkdown(c));
  const header = cells(rows[0] ?? "");
  const out: string[] = [];
  for (const row of rows.slice(2)) {
    const values = cells(row);
    out.push(
      values
        .map((v, i) => (header[i] ? `${header[i]}: ${v}` : v))
        .filter(Boolean)
        .join("; "),
    );
  }
  return out;
}

/** Turn a section's markdown into evidence sentences. */
export function toSentences(text: string): string[] {
  const sentences: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim();
    if (!line || /^#{1,6}\s/.test(line)) continue;
    if (line.startsWith("|")) {
      const rows: string[] = [];
      while (i < lines.length && (lines[i] as string).trim().startsWith("|")) {
        rows.push(lines[i] as string);
        i++;
      }
      i--;
      sentences.push(...flattenTable(rows));
    } else if (/^\*\*.+\*\*/.test(line)) {
      sentences.push(stripMarkdown(line)); // FAQ entry: keep question and answer together
    } else {
      const item = line.replace(/^([-*]|\d+\.)\s+/, "");
      sentences.push(...splitSentences(stripMarkdown(item)));
    }
  }
  return sentences.filter((s) => !isPointerSentence(s) && !looksLikeInjection(s));
}

const SECONDARY_CHAPTER = /frequently asked|glossary|appendi(x|ces)/i;

function buildChunk(doc: DocMeta, section: Section, report: IngestReport): Chunk {
  const cleaned = stripInjection(section.lines.join("\n").trim());
  const sectionId = section.id ?? slug(section.label);
  const id = `${doc.docId}#${sectionId}`;
  const flagged = cleaned.removed > 0;
  if (flagged) report.flagged.push(id);
  const sentences = toSentences(cleaned.text);
  const chapter = section.chapterLabel && section.chapterLabel !== section.label ? section.chapterLabel : null;
  const crumbs = [doc.title, chapter, section.label].filter(Boolean).join(" > ");
  return {
    id,
    docId: doc.docId,
    title: doc.title,
    team: doc.team,
    date: doc.date,
    version: doc.version,
    sectionId,
    section: section.label,
    chapter,
    text: cleaned.text,
    sentences,
    rankText: `${crumbs}\n${sentences.join(" ")}`,
    secondary: SECONDARY_CHAPTER.test(section.chapterLabel ?? section.label),
    flagged,
  };
}

export function chunkDocument(raw: RawDocument, mode: ChunkMode, report: IngestReport): Chunk[] {
  const { chapters, subsections } = splitSections(raw.body);
  const hasSubsections = chapters.some((c) => c.lines.some((l) => /^###\s/.test(l)));
  const sections = mode === "chapter" || !hasSubsections ? chapters : subsections;
  return sections
    .filter((s) => s.lines.join("").trim() !== "")
    .map((s) => buildChunk(raw.meta, s, report));
}

export function ingest(
  dir: string,
  mode: ChunkMode,
): { docs: DocMeta[]; chunks: Chunk[]; report: IngestReport } {
  const report: IngestReport = { superseded: [], flagged: [] };
  const { latest, superseded } = selectLatest(loadRawDocuments(dir));
  report.superseded = superseded;
  const chunks = latest.flatMap((doc) => chunkDocument(doc, mode, report));
  return { docs: latest.map((d) => d.meta), chunks, report };
}
