import fs from "node:fs";
import path from "node:path";
import type { AuditEntry } from "./types.js";

const MAX_QUERY_CHARS = 500;

/** Remove anything that looks like a credential before it can reach the log. */
export function redact(text: string, rawKey?: string): string {
  let out = text.replace(/[\r\n\t]+/g, " ").trim();
  if (rawKey) out = out.split(rawKey).join("[REDACTED]");
  out = out.replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]").replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]");
  return out.length > MAX_QUERY_CHARS ? `${out.slice(0, MAX_QUERY_CHARS)}...` : out;
}

/**
 * Append-only JSON-lines audit log. One entry per call: time, team, key fingerprint,
 * tool, query and outcome. It never stores raw API keys, answers or document text.
 */
export class AuditLog {
  private readonly file: string;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "audit.jsonl");
  }

  record(entry: AuditEntry, rawKey?: string): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      team: entry.team,
      key_id: entry.keyId,
      tool: entry.tool,
      query: redact(entry.query, rawKey),
      outcome: entry.outcome,
      ...(entry.detail ? { detail: entry.detail } : {}),
    });
    fs.appendFileSync(this.file, `${line}\n`);
  }

  get path(): string {
    return this.file;
  }
}
