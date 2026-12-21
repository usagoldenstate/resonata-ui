import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire, Module } from "node:module"
import { fileURLToPath, URL } from "node:url"
import React from "react"
import { act, create } from "react-test-renderer"
import ts from "typescript"
import * as format from "../lib/website-checks-format.ts"

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const require = createRequire(import.meta.url)
let tree
afterEach(async () => { await act(async () => tree?.unmount()) })
const text = node => typeof node === "string" ? node : (node.children ?? []).map(text).join("")
const button = label => tree.root.findAllByType("Button").find(node => text(node).trim() === label)

async function mount(path, name, initial, api = {}) {
  const file = fileURLToPath(new URL(`../components/${path}.tsx`, import.meta.url))
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  const mod = new Module(file)
  let data = initial
  const render = () => React.createElement(mod.exports[name], { hotelId: "h1", phase: "weekly" })
  const mutate = async next => {
    if (next) data = typeof next === "function" ? next(data) : next
    tree.update(render())
    return data
  }
  mod.require = id => {
    if (id === "swr") return { __esModule: true, default: () => ({ data, mutate }), useSWRConfig: () => ({ mutate() {} }) }
    if (id === "@/lib/website-checks") return { ...format, websiteChecksKey() {}, websiteSuggestionsKey() {}, ...api }
    if (id === "@/lib/api") return { apiConflict: e => e }
    if (id === "@/lib/current-user-context") return { useCurrentUser: () => ({ isPlatformAdmin: true }) }
    if (id === "@/lib/kb-suggestions") return { kbSuggestionCountsKey() {} }
    if (id === "sonner") return { toast: { success() {}, error() {} } }
    if (id === "next/link") return "a"
    if (id === "lucide-react") return new Proxy({}, { get: () => () => null })
    if (id.startsWith("@/components/")) return new Proxy({}, { get: (_, key) => key })
    return require(id)
  }
  mod._compile(compiled, file)
  await act(async () => { tree = create(render()) })
  return next => act(async () => { await mutate(next) })
}

test("page changes advance the revision without losing unsaved settings", async () => {
  const page = { id: "page", inclusion: "auto", url: "https://example.com/info", fetch_state: "ok", property_match: "match" }
  let saved
  await mount("website-checks-card", "WebsiteChecksCard", {
    enabled: true, property_url: "https://example.com/", config_revision: 4, can_edit: true, pages: [page],
  }, {
    updateWebsitePage: async () => ({ ...page, inclusion: "excluded", config_revision: 5 }),
    updateWebsiteChecks: async (_, body) => { saved = body; return { ...body, pages: [page] } },
  })
  await act(async () => tree.root.findByType("Input").props.onChange({ target: { value: "https://example.com/new" } }))
  await act(async () => tree.root.findByType("OptionSelect").props.onValueChange("excluded"))
  await act(async () => button("Save changes").props.onClick())
  assert.equal(saved.config_revision, 5)
  assert.equal(saved.property_url, "https://example.com/new")
})

const card = {
  id: "1", version: 1, field_label: "Parking", phase: "weekly", kind: "direct", status: "open",
  proposed_value: "Four", evidence: [], confirmed_absent: [], edit_allowed: true, accept_allowed: true,
}
const list = item => ({ items: [item], counts: { open: 1 }, enabled: true })
const panel = (item, api) => mount("knowledge-suggestions/website-suggestions", "WebsiteSuggestionsPanel", list(item), api)

test("direct acceptance waits for every confirmation", async () => {
  await panel({ ...card, confirmed_absent: [{ id: "a" }, { id: "b" }] })
  for (const box of tree.root.findAllByType("Checkbox")) {
    assert.equal(button("Accept").props.disabled, true)
    await act(async () => box.props.onCheckedChange(true))
  }
  assert.equal(button("Accept").props.disabled, false)
})

test("a conflict, refresh and subsequent closure preserve the typed answer", async () => {
  const refresh = await panel(card, {
    acceptWebsiteSuggestion: async () => { throw { code: "card_changed", card: { ...card, version: 2 } } },
  })
  await act(async () => button("Edit answer").props.onClick())
  const answer = () => tree.root.findByType("Textarea").props
  await act(async () => answer().onChange({ target: { value: "My answer" } }))
  await act(async () => button("Save and accept").props.onClick())
  assert.equal(answer().value, "My answer")
  await refresh(list({ ...card, version: 3 }))
  assert.equal(answer().value, "My answer")
  await refresh({ ...list(card), items: [] })
  assert.equal(answer().value, "My answer")
  assert.equal(answer().readOnly, true)
})
