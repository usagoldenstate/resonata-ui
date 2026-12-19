import assert from "node:assert/strict"
import test from "node:test"
import { KB_SAVE_BYTES, checkKnowledgeWrite, documentTemplate } from "../lib/kb-limits.ts"
import { sectionsToEntries } from "../lib/knowledge-serialize.ts"

const path = "/api/v1/admin/hotels/acme/knowledge"

test("knowledge writes measure the exact UTF-8 JSON, including the wrapper", () => {
  const wrap = value => JSON.stringify({ entries: [{ value }] })
  const exact = "a".repeat(KB_SAVE_BYTES - wrap("").length)
  for (const [method, url] of [["PUT", path], ["POST", path + "/import"]]) {
    checkKnowledgeWrite(method, url, wrap(exact))
    assert.throws(() => checkKnowledgeWrite(method, url, wrap(exact.slice(1) + "é")), /MiB/)
  }
  checkKnowledgeWrite("POST", path + "/research", wrap(exact + "x"))
})

test("templates retain matching keys and names while voice text excludes editor metadata", () => {
  const privateData = { history: [{ value: "old" }], citations: [{ author: "editor", ref: "file.pdf" }] }
  const sections = [
    { id: "info", title: "Hotel", fields: [{ key: "fee", label: "Fee", value: "$10", ...privateData }] },
    { id: "food", title: "Food", type: "catalog", schema: [{ key: "place", label: "Place" }],
      items: [{ id: "a", place: "Cafe", ...privateData }] },
  ]
  const before = JSON.stringify(sections)
  const template = documentTemplate(sections)
  assert.deepEqual(template[0].fields, [{ key: "fee", label: "Fee" }])
  assert.deepEqual(template[1].items, [{ id: "a", place: "Cafe" }])
  const content = sectionsToEntries(sections).map(e => e.content).join(" ")
  assert.match(content, /Fee: \$10/)
  assert.doesNotMatch(content, /old|editor|file.pdf/)
  assert.equal(JSON.stringify(sections), before)
})
