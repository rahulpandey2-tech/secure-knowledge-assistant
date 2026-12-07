import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";

// Lexical mode (no model download) is enough to test access control: the team filter is
// applied before any ranking, whatever the ranking method.
let kb: KnowledgeBase;
before(async () => {
  kb = await KnowledgeBase.load({ useModels: false });
});

const titles = (team: string) => kb.listSources(team).map((s) => s.title).sort();

describe("team visibility", () => {
  it("general sees only the five 'all' documents", () => {
    assert.equal(titles("general").length, 5);
    assert.ok(!titles("general").some((t) => /Salary|Leave|Disciplinary|Expense|Budget|Audit/.test(t)));
  });

  it("finance sees finance plus all, hr sees hr plus all", () => {
    assert.equal(titles("finance").length, 8);
    assert.ok(titles("finance").includes("Internal Audit Checklist"));
    assert.equal(titles("hr").length, 8);
    assert.ok(titles("hr").includes("Salary Bands and Compensation"));
    assert.ok(!titles("hr").includes("Internal Audit Checklist"));
  });

  it("lists only the latest Leave Policy version", () => {
    const leave = kb.listSources("hr").filter((s) => s.doc_id === "hr-leave-policy");
    assert.equal(leave.length, 1);
    assert.equal(leave[0]?.version, "2.0");
  });
});

describe("restricted content is invisible", () => {
  it("returns the same result for a restricted section and a section that does not exist", () => {
    const restricted = kb.getSection("finance", "hr-salary-bands", "band-structure");
    const missing = kb.getSection("finance", "made-up-document", "band-structure");
    assert.equal(restricted, undefined);
    assert.equal(missing, undefined);
  });

  it("serves the section to the team that owns it", () => {
    assert.match(kb.getSection("hr", "hr-salary-bands", "band-structure")?.text ?? "", /90,000 to 130,000/);
  });

  it("never returns restricted chunks from search", async () => {
    for (const team of ["finance", "general"]) {
      for (const query of ["salary bands", "annual leave days", "disciplinary stages warning"]) {
        const hits = await kb.search(team, query, { topK: 10 });
        assert.ok(hits.every((h) => h.chunk.team === "all" || h.chunk.team === team), `${team}: ${query}`);
      }
    }
  });

  it("takes term statistics only from visible documents", () => {
    // "salary band" terms exist in the HR document only; for general they must look unseen.
    assert.ok(kb.idf("general", "band") >= kb.idf("hr", "band"));
  });
});
