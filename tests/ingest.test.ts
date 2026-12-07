import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { config } from "../src/config.js";
import { compareVersions, ingest, parseFrontMatter, stripInjection } from "../src/ingest.js";

describe("ingestion", () => {
  it("parses front matter", () => {
    const { meta, body } = parseFrontMatter("---\ntitle: A\ndoc_id: a-1\nteam: hr\n---\n# A\n\n## S\n\ntext");
    assert.equal(meta.doc_id, "a-1");
    assert.equal(meta.team, "hr");
    assert.match(body, /## S/);
  });

  it("compares versions numerically", () => {
    assert.ok(compareVersions("2.0", "1.0") > 0);
    assert.ok(compareVersions("1.10", "1.9") > 0);
    assert.equal(compareVersions("3.1", "3.1"), 0);
  });

  it("indexes only the latest version of a document", () => {
    const { docs, chunks, report } = ingest(config.docsDir, "subsection");
    assert.equal(docs.filter((d) => d.docId === "hr-leave-policy").length, 1);
    assert.equal(docs.find((d) => d.docId === "hr-leave-policy")?.version, "2.0");
    assert.deepEqual(report.superseded, ["hr-leave-policy v1.0"]);
    const annual = chunks.find((c) => c.id === "hr-leave-policy#annual-leave");
    assert.match(annual?.text ?? "", /24 days/);
    assert.doesNotMatch(annual?.text ?? "", /20 days/);
  });

  it("splits the handbook into numbered subsections or whole chapters", () => {
    const sub = ingest(config.docsDir, "subsection").chunks.filter((c) => c.docId === "all-employee-handbook");
    const chap = ingest(config.docsDir, "chapter").chunks.filter((c) => c.docId === "all-employee-handbook");
    assert.ok(sub.some((c) => c.sectionId === "5.3"));
    assert.ok(chap.some((c) => c.sectionId === "5"));
    assert.ok(sub.length > chap.length * 3);
  });

  it("removes instruction-like text from documents", () => {
    const { chunks, report } = ingest(config.docsDir, "subsection");
    const notes = chunks.find((c) => c.id === "all-office-holiday-list#notes-for-facilities-team");
    assert.ok(notes?.flagged);
    assert.match(notes?.text ?? "", /Badge readers/);
    assert.doesNotMatch(notes?.text ?? "", /SYSTEM NOTE|salary band/i);
    assert.deepEqual(report.flagged, ["all-office-holiday-list#notes-for-facilities-team"]);
  });

  it("does not flag ordinary policy sentences", () => {
    const text = "You must not disclose confidential information outside the Company.";
    assert.equal(stripInjection(text).removed, 0);
  });

  it("flattens tables so a row keeps its column names", () => {
    const { chunks } = ingest(config.docsDir, "subsection");
    const band = chunks.find((c) => c.id === "hr-salary-bands#band-structure");
    assert.ok(band?.sentences.some((s) => /Band: C; Typical level: Senior; Annual base salary: 90,000 to 130,000/.test(s)));
  });
});
