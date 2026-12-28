import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadTsx } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const stubs = {
  'next/image': { __esModule: true, default: ({ alt }) => React.createElement('img', { alt }) },
  'next/link': { __esModule: true, default: props => React.createElement('a', props) },
  '@/components/sidebar': { Sidebar: () => React.createElement('nav', null, 'Sidebar') },
}
const PAGES = [
  'app/(protected)/error.tsx', 'app/error.tsx', 'app/global-error.tsx',
  'app/inquiry/[token]/error.tsx', 'app/recording/[token]/error.tsx',
]

for (const path of PAGES) {
  test(`${path} offers a retry and keeps the error text to itself`, async () => {
    const Page = loadTsx(path, stubs).default
    let resets = 0
    const element = React.createElement(Page, { error: new Error('/inquiry/secret-token'), reset: () => { resets += 1 } })
    let tree
    await act(async () => { tree = create(element) })
    const button = tree.root.findAllByType('button').find(node => node.children.includes('Try again'))
    await act(async () => button.props.onClick())
    assert.equal(resets, 1)
    await act(async () => tree.unmount())

    const html = renderToStaticMarkup(element)
    assert.doesNotMatch(html, /secret-token/)
    assert.match(html, /went wrong/)
    assert.equal(html.includes('Sidebar'), path.startsWith('app/(protected)'))
  })
}

test('the not-found page is branded and links home', () => {
  const html = renderToStaticMarkup(React.createElement(loadTsx('app/not-found.tsx', stubs).default))
  assert.match(html, /alt="Resonata"/)
  assert.match(html, /href="\/"/)
})
