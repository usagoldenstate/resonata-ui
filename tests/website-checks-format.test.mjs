import assert from "node:assert/strict"
import test from "node:test"
import { decisionLabel, describeRun, isHttpsUrl } from "../lib/website-checks-format.ts"

const run = (overrides) => ({
  id: "r1", trigger: "weekly", status: "succeeded", started_at: null, finished_at: null,
  pages_selected: 40, pages_checked: 40, pages_unchanged: 30, pages_failed: 0, pages_skipped: 0,
  limits_reached: [], failure_reasons: {}, suggestions_published: 0, estimated_cost_usd: null,
  ...overrides,
})

test("only a complete run can say there were no differences", () => {
  assert.equal(describeRun(run({})).label, "No differences found")
  for (const status of ["partial", "failed", "running", "cancelled"]) {
    assert.notEqual(describeRun(run({ status })).label, "No differences found")
  }
})

test("a partial run shows its counts and reasons", () => {
  const { label, detail } = describeRun(run({
    status: "partial", pages_checked: 36, pages_failed: 4,
    failure_reasons: { robots_blocked: 3 }, limits_reached: ["page_budget"],
  }))
  assert.equal(label, "Partial")
  assert.match(detail, /36 of 40 pages checked/)
  assert.match(detail, /4 failed/)
  assert.match(detail, /Robots blocked \(3\)/)
  assert.match(detail, /Limit reached: Page budget/)
})

test("only https addresses are accepted", () => {
  assert.equal(isHttpsUrl("https://www.example.com/"), null)
  assert.ok(isHttpsUrl("http://www.example.com/"))
  assert.ok(isHttpsUrl("javascript:alert(1)"))
  assert.ok(isHttpsUrl("example.com"))
})

test("automatic closures are distinct from staff decisions", () => {
  assert.equal(decisionLabel({ status: "retired" }), "Closed automatically")
  assert.equal(decisionLabel({ status: "superseded" }), "Replaced by a newer finding")
  assert.equal(decisionLabel({ status: "dismissed" }), "Dismissed")
  assert.equal(decisionLabel({ status: "accepted", decision: "edited" }), "Accepted with an edited answer")
})
