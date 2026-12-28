import { existsSync, readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../', import.meta.url))

// Load a component from its source, along with the app files it imports.
// `stubs` maps a module id to what it should export instead.
export function loadTsx(path, stubs = {}, cache = new Map()) {
  if (cache.has(path)) return cache.get(path).exports
  const filename = root + path
  const mod = new Module(filename)
  cache.set(path, mod)
  mod.require = id => {
    if (id in stubs) return stubs[id]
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
