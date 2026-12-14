import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const require = createRequire(import.meta.url)

// Render the real ChatMessage (real react-markdown); stub only presentation
// primitives and app imports.
function loadChatMessage() {
  const filename = fileURLToPath(new URL('../components/reporting-chat/chat-message.tsx', import.meta.url))
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  const mod = new Module(filename)
  const el = name => ({ children, ...props }) => React.createElement(name, props, children)
  mod.require = id => {
    if (id === 'next/link') return { __esModule: true, default: el('a') }
    if (id === 'lucide-react') return { AlertTriangle: () => null, Phone: () => null }
    if (id === '@/components/ui/progress') return { Progress: () => null }
    if (id === '@/components/ui/spinner') return { Spinner: () => null }
    if (id === '@/lib/utils') return { cn: (...a) => a.filter(Boolean).join(' ') }
    if (id === './tool-activity') return { ToolActivityList: () => null }
    return require(id)
  }
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('..', import.meta.url)))
  mod._compile(compiled, filename)
  return mod.exports
}

const { ChatMessage, chatUrlTransform } = loadChatMessage()
const render = text =>
  renderToStaticMarkup(React.createElement(ChatMessage, { turn: { role: 'assistant', text, tools: [], status: 'done' } }))

test('markdown image renders no <img> and no URL', () => {
  const html = render('Here ![x](https://example.invalid/p?d=1) done')
  assert.ok(!html.includes('<img'))
  assert.ok(!html.includes('example.invalid'))
})

test('external link loses its href and shows as text', () => {
  const html = render('[a](https://evil.example/x)')
  assert.ok(!html.includes('href'))
  assert.ok(!html.includes('evil.example'))
  assert.ok(html.includes('>a<'))
})

test('call citations still render as call-log links', () => {
  const html = render('See [call:RM_abc123]')
  assert.ok(html.includes('href="/call-log?q=RM_abc123"'))
})

test('urlTransform allows only relative call-log links', () => {
  assert.equal(chatUrlTransform('/call-log?q=x'), '/call-log?q=x')
  for (const u of [
    'https://a.example', '//a.example/call-log', 'javascript:alert(1)', '/other', 'data:text/html,x',
    '/call-logout', '/call-log/../settings', '/call-log', '/call-log?q=', '/call-log?q=x&next=/settings',
  ])
    assert.equal(chatUrlTransform(u), '')
})
