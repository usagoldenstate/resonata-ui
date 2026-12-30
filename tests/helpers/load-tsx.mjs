import { existsSync, readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../', import.meta.url))

const TAGS = { Button: 'button', Input: 'input', Textarea: 'textarea' }
// Keep each component's identity stable, or React would remount it on every load.
const named = make => {
  const made = new Map()
  return new Proxy({}, {
    get: (_, name) => {
      if (name === '__esModule') return true
      if (!made.has(name)) made.set(name, make(name))
      return made.get(name)
    },
  })
}
const plainUi = named(name => ({ children, ...props }) => {
  delete props.asChild
  if (/^(Alert)?Dialog$/.test(name) && !props.open) return null
  return React.createElement(TAGS[name] ?? 'div', props, children)
})
const icons = named(() => () => null)

export const textOf = node => typeof node === 'string' ? node : (node.children ?? []).map(textOf).join('')
export const button = (tree, label) => tree.root.findAllByType('button').find(node => textOf(node).includes(label))
export const rendered = tree => tree.root.children.map(textOf).join(' ')

/** A promise the test settles by hand. */
export function deferred() {
  let settle
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject } })
  return { promise, ...settle }
}

// Load a component from its source, along with the app files it imports.
// `stubs` maps a module id to what it should export instead; the design-system
// components become plain elements unless `realUi` is set.
export function loadTsx(path, stubs = {}, cache = new Map()) {
  if (cache.has(path)) return cache.get(path).exports
  const filename = root + path
  const mod = new Module(filename)
  cache.set(path, mod)
  mod.require = request => {
    // A relative import is the same file as its "@/" form.
    const id = request.startsWith('.') ? `@/${posix.join(posix.dirname(path), request)}` : request
    if (id in stubs) return stubs[id]
    if (id.startsWith('@/components/ui/') && !stubs.realUi) return plainUi
    if (id === 'lucide-react') return icons
    if (!id.startsWith('@/')) return require(id)
    const base = id.slice(2)
    const file = [`${base}.tsx`, `${base}.ts`].find(name => existsSync(root + name))
    return loadTsx(file, stubs, cache)
  }
  mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
  }).outputText, filename)
  return mod.exports
}
