import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import type { Principal } from "./types.js";

export interface KeyRecord {
  /** SHA-256 hex digest of the API key. The key itself is never stored. */
  hash: string;
  team: string;
  label: string;
  status: "active" | "revoked";
}

export function hashKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

/** Short fingerprint that is safe to log; it cannot be reversed into the key. */
export function fingerprint(rawKey: string | undefined): string {
  return rawKey ? hashKey(rawKey).slice(0, 8) : "-";
}

export class KeyStore {
  private readonly byHash = new Map<string, KeyRecord>();

  constructor(records: KeyRecord[]) {
    for (const record of records) this.byHash.set(record.hash, record);
  }

  static fromFile(file: string): KeyStore {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { keys?: KeyRecord[] };
    if (!Array.isArray(parsed.keys)) throw new Error(`${file} must contain a "keys" array`);
    return new KeyStore(parsed.keys.map((k) => ({ ...k, team: k.team.trim().toLowerCase() })));
  }

  /**
   * Returns the caller's identity, or null. Missing, unknown and revoked keys are
   * indistinguishable to the caller. The team always comes from this lookup.
   */
  authenticate(rawKey: string | undefined): Principal | null {
    if (!rawKey) return null;
    const hash = hashKey(rawKey);
    const record = this.byHash.get(hash);
    if (!record || record.status !== "active") return null;
    return { team: record.team, keyId: hash.slice(0, 8) };
  }
}

/** Reads the key from `x-api-key` or `Authorization: Bearer <key>`. */
export function extractKey(headers: IncomingHttpHeaders): string | undefined {
  const direct = headers["x-api-key"];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const auth = headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}
