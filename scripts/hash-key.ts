import { hashKey } from "../src/auth.js";

// Usage: npm run hash-key -- <api-key>
// Prints the SHA-256 digest to put in config/api-keys.json. The key itself is never stored.
const key = process.argv[2];
if (!key) {
  console.error("Usage: npm run hash-key -- <api-key>");
  process.exit(1);
}
console.log(hashKey(key));
