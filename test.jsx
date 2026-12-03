/* @jsxRuntime automatic @jsxImportSource react */
/**
 * @import {Root} from 'hast'
 * @import {ComponentProps, ReactNode} from 'react'
 * @import {ExtraProps} from './index.js'
 * @import {Plugin} from 'unified'
 */

/**
 * @typedef DeferredPlugin
 *   Deferred plugin.
 * @property {Plugin<[]>} plugin
 *   Plugin.
 * @property {(error: Error) => undefined} reject
 *   Reject the plugin.
 * @property {() => undefined} resolve
 *   Resolve the plugin.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import 'global-jsdom/register'
import {render, waitFor} from '@testing-library/react'
import concatStream from 'concat-stream'
import {Component} from 'react'
import {renderToPipeableStream, renderToStaticMarkup} from 'react-dom/server'
import rehypeRaw from 'rehype-raw'
import rehypeStarryNight from 'rehype-starry-night'
import remarkGfm from 'remark-gfm'
import remarkToc from 'remark-toc'
import {visit} from 'unist-util-visit'
import {
  allChannels,
  decode as decodeV2,
  decodeChannels,
  encodeSegments,
  rsDecode,
  rsEncode
} from './lib/vsrmark2.js'
import MarkdownEncoder, {
  MarkdownEncoderAsync,
  MarkdownEncoderHooks,
  recoverHiddenText
} from './index.js'

const decoder = new TextDecoder()

/**
 * @param {Array<number>} bytes
 *   Bytes.
 * @returns {string}
 *   Carrier text with hidden bytes.
 */
function hideBytes(bytes) {
  return bytes
    .map(function (byte) {
      const selector =
        byte < 16
          ? String.fromCodePoint(0xfe_00 + byte)
          : String.fromCodePoint(0xe_01_00 + byte - 16)

      return 'a' + selector
    })
    .join('')
}

test('react-markdown-encoder (core)', async function (t) {
  await t.test('should expose the public api', async function () {
    assert.deepEqual(Object.keys(await import('./index.js')).sort(), [
      'MarkdownEncoder',
      'MarkdownEncoderAsync',
      'MarkdownEncoderHooks',
      'default',
      'defaultUrlTransform',
      'recoverHiddenText'
    ])
  })
})

test('MarkdownEncoder', async function (t) {
  await t.test('should work', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="a" />),
      '<p>a</p>'
    )
  })

  await t.test('should encode hidden text into long elements', function () {
    const markdown =
      'This paragraph has enough visible carrier text for the hidden payload.'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )

    assert.equal(recoverHiddenText(markup), 'secret')
  })

  await t.test('should repeat hidden text across long elements', function () {
    const markdown =
      'This paragraph has enough visible carrier text for the hidden payload.'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )
    const characters = Array.from(markup.slice(3, -4))
    // A 17-byte block needs 33 visible characters; skip the first 20.
    const excerpt = characters.slice(40, 106).join('')

    assert.equal(characters.length, markdown.length * 2)
    assert.equal(recoverHiddenText(excerpt), 'secret')
  })

  await t.test(
    'should carry inline text in the block element’s watermark',
    function () {
      const markdown =
        'Short **bold words** then a [link](https://example.com) and more plain text after it.'
      const markup = renderToStaticMarkup(
        <MarkdownEncoder children={markdown} text="secret" />
      )
      const characters = Array.from(markup.replaceAll(/<[^>]+>/g, ''))
      // Skip `Short ` so the excerpt starts mid-block and spans the inline text.
      const excerpt = characters.slice(12).join('')

      assert.equal(characters.length, 58 * 2)
      assert.equal(recoverHiddenText(excerpt), 'secret')
    }
  )

  await t.test('should not encode inline elements separately', function () {
    const markdown =
      '**This bold text alone is long enough to carry the block.**'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )
    const characters = Array.from(markup.replaceAll(/<[^>]+>/g, ''))

    // Every visible character carries exactly one selector, not two.
    assert.equal(characters.length, (markdown.length - 4) * 2)
    assert.equal(recoverHiddenText(markup), 'secret')
  })

  await t.test(
    'should encode inline elements without a block ancestor',
    function () {
      const markup = renderToStaticMarkup(
        <MarkdownEncoder
          allowedElements={['strong']}
          children="**This bold text alone is long enough to carry the block.**"
          text="secret"
          unwrapDisallowed
        />
      )

      assert.equal(recoverHiddenText(markup), 'secret')
    }
  )

  await t.test('should skip elements with only whitespace text', function () {
    const markdown = Array.from({length: 50}, function () {
      return '- a'
    }).join('\n')
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )

    assert.doesNotMatch(markup, /[︀-️\u{E0100}-\u{E01EF}]/u)
  })

  await t.test(
    'should replace existing hidden selectors while encoding',
    function () {
      const markdown =
        'T\uFE00h\u{E0100}is paragraph has enough visible carrier text for the hidden payload.'
      const markup = renderToStaticMarkup(
        <MarkdownEncoder children={markdown} text="secret" />
      )

      assert.equal(recoverHiddenText(markup), 'secret')
    }
  )

  await t.test(
    'should skip elements that are too short to encode',
    function () {
      assert.equal(
        renderToStaticMarkup(<MarkdownEncoder children="# a" text="secret" />),
        '<h1>a</h1>'
      )
    }
  )

  await t.test('should skip elements without text to encode', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="![a](b)" text="secret" />
      ),
      '<link rel="preload" as="image" href="b"/><p><img src="b" alt="a"/></p>'
    )
  })

  await t.test('should skip void elements while encoding', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="***" text="secret" />),
      '<hr/>'
    )
  })

  await t.test('should reject hidden text that is too large', function () {
    assert.throws(function () {
      renderToStaticMarkup(
        <MarkdownEncoder children="a" text={'a'.repeat(65_536)} />
      )
    }, /Unexpected `text` prop/)
  })

  await t.test(
    'should ignore invalid hidden data in test recovery',
    function () {
      assert.equal(
        recoverHiddenText(hideBytes(Array.from({length: 11}).fill(0))),
        undefined
      )
      assert.equal(
        recoverHiddenText(
          hideBytes([0x56, 0x53, 0x52, 0x31, 1, 0, 10, 0, 0, 0, 0])
        ),
        undefined
      )
    }
  )

  await t.test('should encode a single-character secret', function () {
    const markdown =
      'This paragraph has enough visible carrier text for the hidden payload.'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="x" />
    )

    assert.equal(recoverHiddenText(markup), 'x')
  })

  await t.test(
    'should encode a secret with spaces and punctuation',
    function () {
      const markdown =
        'This is a longer paragraph with substantially more visible carrier text to accommodate a larger hidden payload message here.'
      const markup = renderToStaticMarkup(
        <MarkdownEncoder children={markdown} text="hello, world!" />
      )

      assert.equal(recoverHiddenText(markup), 'hello, world!')
    }
  )

  await t.test(
    'should encode a unicode (multi-byte UTF-8) secret',
    function () {
      const markdown =
        'This paragraph has enough visible carrier text for the hidden payload with some extra characters included here for good measure.'
      const markup = renderToStaticMarkup(
        <MarkdownEncoder children={markdown} text="héllo wörld" />
      )

      assert.equal(recoverHiddenText(markup), 'héllo wörld')
    }
  )

  await t.test(
    'should encode into a heading with enough carrier text',
    function () {
      const markdown =
        '# This heading has enough visible carrier text for the payload'
      const markup = renderToStaticMarkup(
        <MarkdownEncoder children={markdown} text="secret" />
      )

      assert.equal(recoverHiddenText(markup), 'secret')
    }
  )

  await t.test('should not encode code blocks or inline code', function () {
    const markdown =
      'This paragraph has enough visible carrier text for the payload and `someInlineCode()`.\n\n' +
      '```js\nconst answer = computeTheAnswerToEverything(42)\n```\n\n' +
      '    indented code block with enough text to carry the payload\n'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )

    assert.equal(recoverHiddenText(markup), 'secret')
    assert.match(
      markup,
      /<pre><code class="language-js">const answer = computeTheAnswerToEverything\(42\)\n<\/code><\/pre>/
    )
    assert.match(
      markup,
      /<pre><code>indented code block with enough text to carry the payload\n<\/code><\/pre>/
    )
    assert.match(markup, /<code>someInlineCode\(\)<\/code>/)
  })

  await t.test('should not encode raw text elements', function () {
    const css = 'p { color: rebeccapurple; margin: 0 auto; padding: 1em; }'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder
        children={'<style>' + css + '</style>'}
        rehypePlugins={[rehypeRaw]}
        text="secret"
      />
    )

    assert.equal(markup, '<style>' + css + '</style>')
  })

  await t.test('should keep emoji and accents whole', function () {
    const heart = '\u2764\uFE0F'
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
    const keycap = '1\uFE0F\u20E3'
    const accent = 'e\u0301'
    const markdown =
      'Love ' +
      heart +
      ' and family ' +
      family +
      ' and caf' +
      accent +
      ' and ' +
      keycap +
      ' and sun \u2600 with enough carrier text for the payload.'
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="secret" />
    )

    assert.equal(recoverHiddenText(markup), 'secret')
    assert.ok(markup.includes(family), 'ZWJ sequence stays contiguous')
    assert.ok(markup.includes(accent), 'accent stays on its letter')
    assert.ok(markup.includes(keycap), 'keycap stays contiguous')
    assert.ok(markup.includes(heart), 'author’s FE0F stays on the heart')
    assert.ok(
      markup.includes('\u2600 '),
      'no mark after an emoji without a selector'
    )
  })

  await t.test('should re-encode its own output', function () {
    const markdown =
      'Love \u2764\uFE0F, with enough visible carrier text for the payload.'
    const first = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} text="first" />
    )
    const text = first.slice('<p>'.length, -'</p>'.length)
    const second = renderToStaticMarkup(
      <MarkdownEncoder children={text} text="second" />
    )

    assert.equal(recoverHiddenText(first), 'first')
    assert.equal(recoverHiddenText(second), 'second')
    assert.ok(second.includes('\u2764\uFE0F'))
    // A stray FE0F/FE0E after a letter is an old mark, not an emoji style.
    const stray = renderToStaticMarkup(
      <MarkdownEncoder
        children={'a\uFE0Fb\uFE0E with enough visible carrier text here.'}
        text="x"
      />
    )
    assert.equal(recoverHiddenText(stray), 'x')
    assert.doesNotMatch(
      stray,
      /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]{2}/u,
      'one selector per character'
    )
  })

  await t.test('should throw w/ `source`', function () {
    assert.throws(function () {
      // @ts-expect-error: check how the runtime handles untyped `source`.
      renderToStaticMarkup(<MarkdownEncoder source="a" />)
    }, /Unexpected `source` prop, use `children` instead/)
  })

  await t.test('should throw w/ non-string children (number)', function () {
    assert.throws(function () {
      // @ts-expect-error: check how the runtime handles invalid `children`.
      renderToStaticMarkup(<MarkdownEncoder children={1} />)
    }, /Unexpected value `1` for `children` prop, expected `string`/)
  })

  await t.test('should throw w/ non-string children (boolean)', function () {
    assert.throws(function () {
      // @ts-expect-error: check how the runtime handles invalid `children`.
      renderToStaticMarkup(<MarkdownEncoder children={true} />)
    }, /Unexpected value `true` for `children` prop, expected `string`/)
  })

  await t.test('should support `null` as children', function () {
    assert.equal(renderToStaticMarkup(<MarkdownEncoder children={null} />), '')
  })

  await t.test('should support `undefined` as children', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children={undefined} />),
      ''
    )
  })

  await t.test('should warn w/ `allowDangerousHtml`', function () {
    assert.throws(function () {
      // @ts-expect-error: check how the runtime handles deprecated `allowDangerousHtml`.
      renderToStaticMarkup(<MarkdownEncoder allowDangerousHtml />)
    }, /Unexpected `allowDangerousHtml` prop, remove it/)
  })

  await t.test('should support a block quote', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="> a" />),
      '<blockquote>\n<p>a</p>\n</blockquote>'
    )
  })

  await t.test('should support a break', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children={'a\\\nb'} />),
      '<p>a<br/>\nb</p>'
    )
  })

  await t.test('should support a code (block, flow; indented)', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="    a" />),
      '<pre><code>a\n</code></pre>'
    )
  })

  await t.test('should support a code (block, flow; fenced)', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children={'```js\na\n```'} />),
      '<pre><code class="language-js">a\n</code></pre>'
    )
  })

  await t.test('should support a delete (GFM)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="~a~" remarkPlugins={[remarkGfm]} />
      ),
      '<p><del>a</del></p>'
    )
  })

  await t.test('should support an emphasis', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="*a*" />),
      '<p><em>a</em></p>'
    )
  })

  await t.test('should support a footnote (GFM)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'a[^x]\n\n[^x]: y'}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<p>a<sup><a href="#user-content-fn-x" id="user-content-fnref-x" data-footnote-ref="true" aria-describedby="footnote-label">1</a></sup></p>\n<section data-footnotes="true" class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2>\n<ol>\n<li id="user-content-fn-x">\n<p>y <a href="#user-content-fnref-x" data-footnote-backref="" aria-label="Back to reference 1" class="data-footnote-backref">↩</a></p>\n</li>\n</ol>\n</section>'
    )
  })

  await t.test('should support a heading', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="# a" />),
      '<h1>a</h1>'
    )
  })

  await t.test('should support an html (default)', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="<i>a</i>" />),
      '<p>&lt;i&gt;a&lt;/i&gt;</p>'
    )
  })

  await t.test('should support an html (w/ `rehype-raw`)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="<i>a</i>" rehypePlugins={[rehypeRaw]} />
      ),
      '<p><i>a</i></p>'
    )
  })

  await t.test('should support an image', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="![a](b)" />),
      // Note: React weirdly adds `rel="preload"`.
      '<link rel="preload" as="image" href="b"/><p><img src="b" alt="a"/></p>'
    )
  })

  await t.test('should support an image w/ a title', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="![a](b (c))" />),
      // Note: React weirdly adds `rel="preload"`.
      '<link rel="preload" as="image" href="b"/><p><img src="b" alt="a" title="c"/></p>'
    )
  })

  await t.test('should support an image reference / definition', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children={'![a]\n\n[a]: b'} />),
      // Note: React weirdly adds `rel="preload"`.
      '<link rel="preload" as="image" href="b"/><p><img src="b" alt="a"/></p>'
    )
  })

  await t.test('should support code (text, inline)', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="`a`" />),
      '<p><code>a</code></p>'
    )
  })

  await t.test('should support a link', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[a](b)" />),
      '<p><a href="b">a</a></p>'
    )
  })

  await t.test('should support a link w/ a title', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[a](b (c))" />),
      '<p><a href="b" title="c">a</a></p>'
    )
  })

  await t.test('should support a link reference / definition', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children={'[a]\n\n[a]: b'} />),
      '<p><a href="b">a</a></p>'
    )
  })

  await t.test('should support prototype poluting identifiers', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={
            '[][__proto__] [][constructor]\n\n[__proto__]: a\n[constructor]: b'
          }
        />
      ),
      '<p><a href="a"></a> <a href="b"></a></p>'
    )
  })

  await t.test('should support duplicate definitions', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children={'[a][]\n\n[a]: b\n[a]: c'} />
      ),
      '<p><a href="b">a</a></p>'
    )
  })

  await t.test('should support a list (unordered) / list item', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="* a" />),
      '<ul>\n<li>a</li>\n</ul>'
    )
  })

  await t.test('should support a list (ordered) / list item', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="1. a" />),
      '<ol>\n<li>a</li>\n</ol>'
    )
  })

  await t.test('should support a paragraph', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="a" />),
      '<p>a</p>'
    )
  })

  await t.test('should support a strong', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="**a**" />),
      '<p><strong>a</strong></p>'
    )
  })

  await t.test('should support a table (GFM)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'| a |\n| - |\n| b |'}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'
    )
  })

  await t.test('should support a table (GFM; w/ align)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'| a | b | c | d |\n| :- | :-: | -: | - |'}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<table><thead><tr><th style="text-align:left">a</th><th style="text-align:center">b</th><th style="text-align:right">c</th><th>d</th></tr></thead></table>'
    )
  })

  await t.test('should support a thematic break', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="***" />),
      '<hr/>'
    )
  })

  await t.test('should support ab absolute path', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[](/a)" />),
      '<p><a href="/a"></a></p>'
    )
  })

  await t.test('should support an absolute URL', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[](http://a.com)" />),
      '<p><a href="http://a.com"></a></p>'
    )
  })

  await t.test('should support a URL w/ uppercase protocol', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[](HTTPS://A.COM)" />),
      '<p><a href="HTTPS://A.COM"></a></p>'
    )
  })

  await t.test('should make a `javascript:` URL safe', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](javascript:alert(1))" />
      ),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should make a `vbscript:` URL safe', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](vbscript:alert(1))" />
      ),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should make a `VBSCRIPT:` URL safe', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](VBSCRIPT:alert(1))" />
      ),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should make a `file:` URL safe', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](file:///etc/passwd)" />
      ),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should allow an empty URL', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[]()" />),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should support search (`?`) in a URL', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](a?javascript:alert(1))" />
      ),
      '<p><a href="a?javascript:alert(1)"></a></p>'
    )
  })

  await t.test('should support hash (`&`) in a URL', function () {
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="[](a?b&c=d)" />),
      '<p><a href="a?b&amp;c=d"></a></p>'
    )
  })

  await t.test('should support hash (`#`) in a URL', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="[](a#javascript:alert(1))" />
      ),
      '<p><a href="a#javascript:alert(1)"></a></p>'
    )
  })

  await t.test('should support `urlTransform` (`href` on `a`)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="[a](https://b.com 'c')"
          urlTransform={function (url, key, node) {
            assert.equal(url, 'https://b.com')
            assert.equal(key, 'href')
            assert.equal(node.tagName, 'a')
            return ''
          }}
        />
      ),
      '<p><a href="" title="c">a</a></p>'
    )
  })

  await t.test('should support `urlTransform` w/ empty URLs', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="[]()"
          urlTransform={function (url, key, node) {
            assert.equal(url, '')
            assert.equal(key, 'href')
            assert.equal(node.tagName, 'a')
            return ''
          }}
        />
      ),
      '<p><a href=""></a></p>'
    )
  })

  await t.test('should support `urlTransform` (`src` on `img`)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="![a](https://b.com 'c')"
          urlTransform={function (url, key, node) {
            assert.equal(url, 'https://b.com')
            assert.equal(key, 'src')
            assert.equal(node.tagName, 'img')
            return null
          }}
        />
      ),
      '<p><img alt="a" title="c"/></p>'
    )
  })

  await t.test('should support `skipHtml`', function () {
    const actual = renderToStaticMarkup(
      <MarkdownEncoder children="a<i>b</i>c" skipHtml />
    )
    assert.equal(actual, '<p>abc</p>')
  })

  await t.test(
    'should support `allowedElements` (drop unlisted nodes)',
    function () {
      assert.equal(
        renderToStaticMarkup(
          <MarkdownEncoder
            children={'# *a*\n* b'}
            allowedElements={['h1', 'li', 'ul']}
          />
        ),
        '<h1></h1>\n<ul>\n<li>b</li>\n</ul>'
      )
    }
  )

  await t.test('should support `allowedElements` as a function', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="*a* **b**"
          allowElement={function (element) {
            return element.tagName !== 'em'
          }}
        />
      ),
      '<p> <strong>b</strong></p>'
    )
  })
  await t.test('should support `disallowedElements`', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children={'# *a*\n* b'} disallowedElements={['em']} />
      ),
      '<h1></h1>\n<ul>\n<li>b</li>\n</ul>'
    )
  })

  await t.test(
    'should fail for both `allowedElements` and `disallowedElements`',
    function () {
      assert.throws(function () {
        renderToStaticMarkup(
          <MarkdownEncoder
            children=""
            allowedElements={['p']}
            disallowedElements={['a']}
          />
        )
      }, /Unexpected combined `allowedElements` and `disallowedElements`, expected one or the other/)
    }
  )

  await t.test(
    'should support `unwrapDisallowed` w/ `allowedElements`',
    function () {
      assert.equal(
        renderToStaticMarkup(
          <MarkdownEncoder
            children="# *a*"
            unwrapDisallowed
            allowedElements={['h1']}
          />
        ),
        '<h1>a</h1>'
      )
    }
  )

  await t.test(
    'should support `unwrapDisallowed` w/ `disallowedElements`',
    function () {
      assert.equal(
        renderToStaticMarkup(
          <MarkdownEncoder
            children="# *a*"
            unwrapDisallowed
            disallowedElements={['em']}
          />
        ),
        '<h1>a</h1>'
      )
    }
  )

  await t.test('should support `remarkRehypeOptions`', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'[^x]\n\n[^x]: a\n\n'}
          remarkPlugins={[remarkGfm]}
          remarkRehypeOptions={{clobberPrefix: 'b-'}}
        />
      ),
      '<p><sup><a href="#b-fn-x" id="b-fnref-x" data-footnote-ref="true" aria-describedby="footnote-label">1</a></sup></p>\n<section data-footnotes="true" class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2>\n<ol>\n<li id="b-fn-x">\n<p>a <a href="#b-fnref-x" data-footnote-backref="" aria-label="Back to reference 1" class="data-footnote-backref">↩</a></p>\n</li>\n</ol>\n</section>'
    )
  })

  await t.test('should support `components`', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="# a" components={{h1: 'h2'}} />
      ),
      '<h2>a</h2>'
    )
  })

  await t.test('should support `components` as functions', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="a"
          components={{
            p(props) {
              const {node, ...rest} = props
              assert.deepEqual(rest, {children: 'a'})
              return <div {...rest} />
            }
          }}
        />
      ),
      '<div>a</div>'
    )
  })

  await t.test('should fail on an invalid component', function () {
    assert.throws(function () {
      renderToStaticMarkup(
        <MarkdownEncoder
          children="# a"
          components={{
            // @ts-expect-error: check how the runtime handles an invalid component.
            h1: 123
          }}
        />
      )
    }, /Element type is invalid/)
  })

  await t.test('should support `components` (headings)', function () {
    let calls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'# a\n## b'}
          components={{h1: heading, h2: heading}}
        />
      ),
      '<h1>a</h1>\n<h2>b</h2>'
    )

    assert.equal(calls, 2)

    /**
     * @param {ComponentProps<'h1'> & ExtraProps} props
     */
    function heading(props) {
      const {node, ...rest} = props
      assert(node)
      assert(node.tagName === 'h1' || node.tagName === 'h2')
      calls++
      return <node.tagName {...rest} />
    }
  })

  await t.test('should support `components` (code)', function () {
    let calls = 0
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'```\na\n```\n\n\tb\n\n`c`'}
          components={{
            code(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'code')
              calls++
              return <code {...rest} />
            }
          }}
        />
      ),
      '<pre><code>a\n</code></pre>\n<pre><code>b\n</code></pre>\n<p><code>c</code></p>'
    )

    assert.equal(calls, 3)
  })

  await t.test('should support `components` (li)', function () {
    let calls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'* [x] a\n1. b'}
          components={{
            li(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'li')
              calls++
              return <li {...rest} />
            }
          }}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<ul class="contains-task-list">\n<li class="task-list-item"><input type="checkbox" disabled="" checked=""/> a</li>\n</ul>\n<ol>\n<li>b</li>\n</ol>'
    )

    assert.equal(calls, 2)
  })

  await t.test('should support `components` (ol)', function () {
    let calls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="1. a"
          components={{
            ol(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'ol')
              calls++
              return <ol {...rest} />
            }
          }}
        />
      ),
      '<ol>\n<li>a</li>\n</ol>'
    )

    assert.equal(calls, 1)
  })

  await t.test('should support `components` (ul)', function () {
    let calls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="* a"
          components={{
            ul(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'ul')
              calls++
              return <ul {...rest} />
            }
          }}
        />
      ),
      '<ul>\n<li>a</li>\n</ul>'
    )

    assert.equal(calls, 1)
  })

  await t.test('should support `components` (tr)', function () {
    let calls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'|a|\n|-|\n|b|'}
          components={{
            tr(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'tr')
              calls++
              return <tr {...rest} />
            }
          }}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'
    )

    assert.equal(calls, 2)
  })

  await t.test('should support `components` (td, th)', function () {
    let tdCalls = 0
    let thCalls = 0

    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'|a|\n|-|\n|b|'}
          components={{
            td(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'td')
              tdCalls++
              return <td {...rest} />
            },
            th(props) {
              const {node, ...rest} = props
              assert(node)
              assert(node.tagName === 'th')
              thCalls++
              return <th {...rest} />
            }
          }}
          remarkPlugins={[remarkGfm]}
        />
      ),
      '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'
    )

    assert.equal(tdCalls, 1)
    assert.equal(thCalls, 1)
  })

  await t.test('should pass `node` to components', function () {
    let calls = 0
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children="*a*"
          components={{
            em(props) {
              const {node, ...rest} = props
              assert.deepEqual(node, {
                type: 'element',
                tagName: 'em',
                properties: {},
                children: [
                  {
                    type: 'text',
                    value: 'a',
                    position: {
                      start: {line: 1, column: 2, offset: 1},
                      end: {line: 1, column: 3, offset: 2}
                    }
                  }
                ],
                position: {
                  start: {line: 1, column: 1, offset: 0},
                  end: {line: 1, column: 4, offset: 3}
                }
              })
              calls++
              return <em {...rest} />
            }
          }}
        />
      ),
      '<p><em>a</em></p>'
    )

    assert.equal(calls, 1)
  })

  await t.test('should support plugins (`remark-gfm`)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="a ~b~ c" remarkPlugins={[remarkGfm]} />
      ),
      '<p>a <del>b</del> c</p>'
    )
  })

  await t.test('should support plugins (`remark-toc`)', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'# a\n## Contents\n## b\n### c\n## d'}
          remarkPlugins={[remarkToc]}
        />
      ),
      `<h1>a</h1>
<h2>Contents</h2>
<ul>
<li><a href="#b">b</a>
<ul>
<li><a href="#c">c</a></li>
</ul>
</li>
<li><a href="#d">d</a></li>
</ul>
<h2>b</h2>
<h3>c</h3>
<h2>d</h2>`
    )
  })

  await t.test('should support aria properties', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="c" rehypePlugins={[plugin]} />
      ),
      '<input id="a" aria-describedby="b" required=""/><p>c</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'input',
          properties: {id: 'a', ariaDescribedBy: 'b', required: true},
          children: []
        })
      }
    }
  })

  await t.test('should support data properties', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="b" rehypePlugins={[plugin]} />
      ),
      '<i data-whatever="a"></i><p>b</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'i',
          properties: {dataWhatever: 'a', dataIgnoreThis: undefined},
          children: []
        })
      }
    }
  })

  await t.test('should support comma separated properties', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="c" rehypePlugins={[plugin]} />
      ),
      '<i accept="a, b"></i><p>c</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'i',
          properties: {accept: ['a', 'b']},
          children: []
        })
      }
    }
  })

  await t.test('should support `style` properties', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="a" rehypePlugins={[plugin]} />
      ),
      '<i style="color:red;font-weight:bold"></i><p>a</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'i',
          properties: {style: 'color: red; font-weight: bold'},
          children: []
        })
      }
    }
  })

  await t.test(
    'should support `style` properties w/ vendor prefixes',
    function () {
      assert.equal(
        renderToStaticMarkup(
          <MarkdownEncoder children="a" rehypePlugins={[plugin]} />
        ),
        '<i style="-ms-b:1;-webkit-c:2"></i><p>a</p>'
      )

      function plugin() {
        /**
         * @param {Root} tree
         * @returns {undefined}
         */
        return function (tree) {
          tree.children.unshift({
            type: 'element',
            tagName: 'i',
            properties: {style: '-ms-b: 1; -webkit-c: 2'},
            children: []
          })
        }
      }
    }
  )

  await t.test('should support broken `style` properties', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="a" rehypePlugins={[plugin]} />
      ),
      '<i></i><p>a</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'i',
          properties: {style: 'broken'},
          children: []
        })
      }
    }
  })

  await t.test('should support SVG elements', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="a" rehypePlugins={[plugin]} />
      ),
      '<svg viewBox="0 0 500 500" xmlns="http://www.w3.org/2000/svg"><title>SVG `&lt;circle&gt;` element</title><circle cx="120" cy="120" r="100"></circle><path stroke-miterlimit="-1"></path></svg><p>a</p>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({
          type: 'element',
          tagName: 'svg',
          properties: {
            viewBox: '0 0 500 500',
            xmlns: 'http://www.w3.org/2000/svg'
          },
          children: [
            {
              type: 'element',
              tagName: 'title',
              properties: {},
              children: [{type: 'text', value: 'SVG `<circle>` element'}]
            },
            {
              type: 'element',
              tagName: 'circle',
              properties: {cx: 120, cy: 120, r: 100},
              children: []
            },
            // `strokeMiterLimit` in hast, `strokeMiterlimit` in React.
            {
              type: 'element',
              tagName: 'path',
              properties: {strokeMiterLimit: -1},
              children: []
            }
          ]
        })
      }
    }
  })

  await t.test('should support comments (ignore them)', function () {
    const input = 'a'
    const actual = renderToStaticMarkup(
      <MarkdownEncoder children={input} rehypePlugins={[plugin]} />
    )
    const expected = '<p>a</p>'
    assert.equal(actual, expected)

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        tree.children.unshift({type: 'comment', value: 'things!'})
      }
    }
  })

  await t.test('should support table cells w/ style', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder
          children={'| a  |\n| :- |'}
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[plugin]}
        />
      ),
      '<table><thead><tr><th style="color:red;text-align:left">a</th></tr></thead></table>'
    )

    function plugin() {
      /**
       * @param {Root} tree
       * @returns {undefined}
       */
      return function (tree) {
        visit(tree, 'element', function (node) {
          if (node.tagName === 'th') {
            node.properties = {...node.properties, style: 'color: red'}
          }
        })
      }
    }
  })

  await t.test('should not fail on a plugin replacing `root`', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="a" rehypePlugins={[plugin]} />
      ),
      ''
    )

    function plugin() {
      /**
       * @returns {Root}
       */
      return function () {
        // @ts-expect-error: check how non-roots are handled.
        return {type: 'comment', value: 'things!'}
      }
    }
  })
})

test('MarkdownEncoderAsync', async function (t) {
  await t.test('should support `MarkdownEncoderAsync` (1)', async function () {
    assert.throws(function () {
      renderToStaticMarkup(<MarkdownEncoderAsync children={'a'} />)
    }, /A component suspended while responding to synchronous input/)
  })

  await t.test('should support `MarkdownEncoderAsync` (2)', async function () {
    return new Promise(function (resolve, reject) {
      renderToPipeableStream(<MarkdownEncoderAsync children={'a'} />)
        .pipe(
          concatStream({encoding: 'u8'}, function (data) {
            assert.equal(decoder.decode(data), '<p>a</p>')
            resolve()
          })
        )
        .on('error', reject)
    })
  })

  await t.test(
    'should encode hidden text with `MarkdownEncoderAsync`',
    async function () {
      const markdown =
        'This paragraph has enough visible carrier text for the hidden payload.'

      return new Promise(function (resolve, reject) {
        renderToPipeableStream(
          <MarkdownEncoderAsync children={markdown} text="secret" />
        )
          .pipe(
            concatStream({encoding: 'u8'}, function (data) {
              assert.equal(recoverHiddenText(decoder.decode(data)), 'secret')
              resolve()
            })
          )
          .on('error', reject)
      })
    }
  )

  await t.test(
    'should support async plugins w/ `MarkdownEncoderAsync` (`rehype-starry-night`)',
    async function () {
      return new Promise(function (resolve) {
        renderToPipeableStream(
          <MarkdownEncoderAsync
            children={'```js\nconsole.log(3.14)'}
            rehypePlugins={[rehypeStarryNight]}
          />
        ).pipe(
          concatStream({encoding: 'u8'}, function (data) {
            assert.equal(
              decoder.decode(data),
              '<pre><code class="language-js"><span class="pl-en">console</span>.<span class="pl-c1">log</span>(<span class="pl-c1">3.14</span>)\n</code></pre>'
            )
            resolve()
          })
        )
      })
    }
  )
})

// Note: hooks are not supported on the “server”.
test('MarkdownEncoderHooks', async function (t) {
  await t.test('should support `MarkdownEncoderHooks`', async function () {
    const plugin = deferPlugin()
    const result = render(
      <MarkdownEncoderHooks children={'a'} rehypePlugins={[plugin.plugin]} />
    )

    assert.equal(result.container.innerHTML, '')

    plugin.resolve()

    await waitFor(function () {
      assert.notEqual(result.container.innerHTML, '')
    })

    assert.equal(result.container.innerHTML, '<p>a</p>')
  })

  await t.test(
    'should support async plugins w/ `MarkdownEncoderHooks` (`rehype-starry-night`)',
    async function () {
      const plugin = deferPlugin()
      const result = render(
        <MarkdownEncoderHooks
          children={'```js\nconsole.log(3.14)'}
          rehypePlugins={[plugin.plugin, rehypeStarryNight]}
        />
      )

      assert.equal(result.container.innerHTML, '')

      plugin.resolve()

      await waitFor(function () {
        assert.notEqual(result.container.innerHTML, '')
      })

      assert.equal(
        result.container.innerHTML,
        '<pre><code class="language-js"><span class="pl-en">console</span>.<span class="pl-c1">log</span>(<span class="pl-c1">3.14</span>)\n</code></pre>'
      )
    }
  )

  await t.test(
    'should encode hidden text with `MarkdownEncoderHooks`',
    async function () {
      const plugin = deferPlugin()
      const result = render(
        <MarkdownEncoderHooks
          children={
            'This paragraph has enough visible carrier text for the hidden payload.'
          }
          text="secret"
          rehypePlugins={[plugin.plugin]}
        />
      )

      assert.equal(result.container.innerHTML, '')

      plugin.resolve()

      await waitFor(function () {
        assert.notEqual(result.container.innerHTML, '')
      })

      assert.equal(recoverHiddenText(result.container.innerHTML), 'secret')
    }
  )

  await t.test(
    'should drop or replace the secret when `text` changes w/ `MarkdownEncoderHooks`',
    async function () {
      const markdown =
        'This paragraph has enough visible carrier text for the hidden payload.'
      const result = render(
        <MarkdownEncoderHooks children={markdown} text="secret" />
      )

      await waitFor(function () {
        assert.notEqual(result.container.innerHTML, '')
      })

      assert.equal(recoverHiddenText(result.container.innerHTML), 'secret')

      result.rerender(<MarkdownEncoderHooks children={markdown} text="other" />)
      assert.equal(recoverHiddenText(result.container.innerHTML), 'other')

      result.rerender(<MarkdownEncoderHooks children={markdown} />)
      assert.equal(result.container.innerHTML, '<p>' + markdown + '</p>')
    }
  )

  await t.test('should support `fallback`', async function () {
    const plugin = deferPlugin()
    const result = render(
      <MarkdownEncoderHooks
        children={'a'}
        fallback="Loading"
        rehypePlugins={[plugin.plugin]}
      />
    )

    assert.equal(result.container.innerHTML, 'Loading')

    plugin.resolve()

    await waitFor(function () {
      assert.notEqual(result.container.innerHTML, 'Loading')
    })

    assert.equal(result.container.innerHTML, '<p>a</p>')
  })

  await t.test('should support plugins that error', async function () {
    const plugin = deferPlugin()
    const result = render(
      <ErrorBoundary>
        <MarkdownEncoderHooks children={'a'} rehypePlugins={[plugin.plugin]} />
      </ErrorBoundary>
    )

    assert.equal(result.container.innerHTML, '')

    console.info('\nNote: the below error (`Error: rejected`) is expected.\n')

    plugin.reject(new Error('rejected'))

    await waitFor(function () {
      assert.notEqual(result.container.innerHTML, '')
    })

    console.info('Note: the above error (`Error: rejected`) was expected.')

    assert.equal(result.container.innerHTML, 'Error: rejected')
  })

  await t.test('should support rerenders', async function () {
    const pluginA = deferPlugin()
    const pluginB = deferPlugin()

    const result = render(
      <MarkdownEncoderHooks children={'a'} rehypePlugins={[pluginA.plugin]} />
    )

    assert.equal(result.container.innerHTML, '')

    result.rerender(
      <MarkdownEncoderHooks children={'b'} rehypePlugins={[pluginB.plugin]} />
    )

    assert.equal(result.container.innerHTML, '')

    pluginA.resolve()
    pluginB.resolve()

    await waitFor(function () {
      assert.notEqual(result.container.innerHTML, '')
    })

    assert.equal(result.container.innerHTML, '<p>b</p>')
  })
})

/**
 * Create an async unified plugin that waits until a promise is resolved or
 * rejected from the outside.
 *
 * @returns {DeferredPlugin}
 *   Deferred plugin object.
 */
function deferPlugin() {
  /** @type {(error: Error) => void} */
  let hoistedReject
  /** @type {() => void} */
  let hoistedResolve
  /** @type {Promise<void>} */
  const promise = new Promise(function (resolve, reject) {
    hoistedResolve = resolve
    hoistedReject = reject
  })

  return {
    plugin() {
      return function () {
        return promise
      }
    },
    reject(error) {
      hoistedReject(error)
    },
    resolve() {
      hoistedResolve()
    }
  }
}

/**
 * Basic error boundary.
 */
class ErrorBoundary extends Component {
  /**
   * @param {Error} error
   *   Error.
   * @returns {undefined}
   *   Nothing.
   */
  componentDidCatch(error) {
    this.setState({error})
  }

  render() {
    const props = /** @type {{children: ReactNode}} */ (this.props)

    return this.state.error ? String(this.state.error) : props.children
  }

  state = {
    /**
     * @type {Error | undefined}
     *   Error.
     */
    error: undefined
  }
}

/* eslint-disable no-bitwise -- byte-level fixtures for VSRMark v2. */

const uuid = '3f2b8c1e-9a4d-4e7b-b6f0-2d1c5a8e7f90'

/**
 * @param {number} count
 *   Paragraphs.
 * @returns {string}
 *   Markdown prose with contractions, quotes and spaced dashes.
 */
function prose(count) {
  const names = ['Ada', 'Grace', 'Linus', 'Ken']
  /** @type {Array<string>} */
  const paragraphs = []

  for (let index = 0; index < count; index++) {
    const name = names[index % names.length]
    paragraphs.push(
      name +
        ' said "it\'s fine" - but ' +
        name +
        " didn't know why the cache isn't warm."
    )
  }

  return paragraphs.join('\n\n')
}

/**
 * @param {Uint8Array} bytes
 *   Bytes.
 * @returns {number}
 *   CRC32.
 */
function crc32(bytes) {
  let crc = 0xff_ff_ff_ff

  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? 0xed_b8_83_20 ^ (crc >>> 1) : crc >>> 1
    }
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0
}

/**
 * Build a v2 frame by hand.
 *
 * @param {Array<number>} payload
 *   Payload bytes.
 * @param {number} parity
 *   Parity bytes.
 * @param {number | undefined} [crc]
 *   CRC to store instead of the right one.
 * @param {number} [format=2]
 *   Payload format.
 * @returns {Array<number>}
 *   Codeword.
 */
function frame(payload, parity, crc, format = 2) {
  const data = new Uint8Array(payload.length + 6)
  data[0] = (format << 4) | (parity / 2)
  data[1] = payload.length
  data.set(payload, 2)
  new DataView(data.buffer).setUint32(
    2 + payload.length,
    crc ?? crc32(data.subarray(0, 2 + payload.length))
  )
  return [...rsEncode(data, parity)]
}

/**
 * @param {string} html
 *   Rendered HTML.
 * @returns {string}
 *   Text a reader would copy.
 */
function textOf(html) {
  const container = globalThis.document.createElement('div')
  container.innerHTML = html
  return container.textContent
}

test('VSRMark v2', async function (t) {
  await t.test('should encode the whole document', function () {
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={prose(120)} encoding="v2" text={uuid} />
    )

    assert.doesNotMatch(markup, /[︀-️\u{E0100}-\u{E01EF}]/u)
    assert.equal(recoverHiddenText(markup), uuid)
    assert.equal(recoverHiddenText(textOf(markup)), uuid)
    assert.deepEqual(decodeChannels(textOf(markup)), {
      punctuation: uuid,
      spaces: uuid
    })
    // Browsers copy NBSP as a plain space; punctuation still carries it.
    assert.equal(recoverHiddenText(textOf(markup).replaceAll(' ', ' ')), uuid)
    // Other character reference forms.
    assert.equal(recoverHiddenText(markup.replaceAll('&#x27;', '&#39;')), uuid)
  })

  await t.test('should only change style, never words', function () {
    const plain = textOf(
      renderToStaticMarkup(<MarkdownEncoder children={prose(120)} />)
    )
    const marked = textOf(
      renderToStaticMarkup(
        <MarkdownEncoder children={prose(120)} encoding="v2" text={uuid} />
      )
    )

    assert.notEqual(marked, plain)
    assert.equal(
      marked
        .replaceAll(/[\u00A0\u2004\u2005]/g, ' ')
        .replaceAll(/[“”]/g, '"')
        .replaceAll('’', "'")
        .replaceAll(/[–—]/g, '-'),
      plain
    )
  })

  await t.test('should recover from a long enough excerpt', function () {
    const text = textOf(
      renderToStaticMarkup(
        <MarkdownEncoder children={prose(300)} encoding="v2" text={uuid} />
      )
    )
    const characters = [...text]
    const excerpt = characters
      .slice(characters.length * 0.3, characters.length * 0.8)
      .join('')

    assert.equal(recoverHiddenText(excerpt), uuid)
  })

  await t.test('should leave code out of the carrier', function () {
    const code = "```js\nconst s = \"don't\" - 'x' ❤️ ☀\n```"
    const markdown =
      prose(60) + '\n\n' + code + '\n\n`a"b` and `c"d`\n\n' + prose(60)
    const markup = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} encoding="v2" text={uuid} />
    )

    assert.ok(
      markup.includes('const s = &quot;don&#x27;t&quot; - &#x27;x&#x27; ❤️ ☀\n')
    )
    assert.ok(markup.includes('<code>a&quot;b</code>'))
    assert.ok(markup.includes('<code>c&quot;d</code>'))
    assert.equal(recoverHiddenText(markup), uuid)

    // Code after every paragraph, full of slot-like punctuation.
    const dense = prose(120).replaceAll(
      '\n\n',
      '\n\n```js\nconst s = "don\'t" - "it\'s"\n```\n\n'
    )
    const denseMarkup = renderToStaticMarkup(
      <MarkdownEncoder children={dense} encoding="v2" text={uuid} />
    )
    assert.equal(recoverHiddenText(denseMarkup), uuid)
  })

  await t.test('should support `encodingOptions`', function () {
    const emoji = ['☀', '❤️', '⭐︎'].join(' ').repeat(100)
    const markup = renderToStaticMarkup(
      <MarkdownEncoder
        children={emoji}
        encoding="v2"
        encodingOptions={{channels: ['emoji'], parity: 0}}
        text="hi"
      />
    )

    assert.deepEqual(decodeChannels(textOf(markup)), {emoji: 'hi'})
    assert.equal(recoverHiddenText(markup), 'hi')
  })

  await t.test('should store a UUID as 16 bytes', function () {
    // 300 words: 299 word spaces.
    const words = Array.from({length: 300}).fill('word').join(' ')
    /**
     * @param {string} secret
     * @param {1 | 2} spaceBits
     * @returns {string | undefined}
     */
    function roundTrip(secret, spaceBits) {
      return recoverHiddenText(
        renderToStaticMarkup(
          <MarkdownEncoder
            children={words}
            encoding="v2"
            encodingOptions={{spaceBits}}
            text={secret}
          />
        )
      )
    }

    // 1 bit per space: a 240-bit UUID frame fits, 36 text bytes (400) do not.
    assert.equal(roundTrip(uuid, 1), uuid)
    assert.equal(roundTrip('x'.repeat(36), 1), undefined)
    // Case is kept: uppercase has its own format, mixed case stays text.
    assert.equal(roundTrip(uuid.toUpperCase(), 1), uuid.toUpperCase())
    const mixed = 'A' + uuid.slice(1)
    assert.equal(roundTrip(mixed, 2), mixed)
    assert.equal(
      roundTrip('12345678-1234-1234-1234-123456789012', 1),
      '12345678-1234-1234-1234-123456789012'
    )
  })

  await t.test('should use 2 bits per space by default', function () {
    const markdown = prose(40)
    const two = renderToStaticMarkup(
      <MarkdownEncoder children={markdown} encoding="v2" text={uuid} />
    )
    const one = renderToStaticMarkup(
      <MarkdownEncoder
        children={markdown}
        encoding="v2"
        encodingOptions={{spaceBits: 1}}
        text={uuid}
      />
    )

    assert.match(two, /[\u2004\u2005]/)
    assert.doesNotMatch(one, /[\u2004\u2005]/)
    assert.equal(decodeChannels(textOf(two)).spaces, uuid)
    assert.equal(decodeChannels(textOf(one)).spaces, uuid)
    assert.throws(function () {
      renderToStaticMarkup(
        <MarkdownEncoder
          children={markdown}
          encoding="v2"
          // @ts-expect-error: check how the runtime handles an invalid value.
          encodingOptions={{spaceBits: 3}}
          text={uuid}
        />
      )
    }, /Unexpected `spaceBits` 3, expected `1` or `2`/)
  })

  await t.test('should leave short documents alone', function () {
    assert.equal(
      renderToStaticMarkup(
        <MarkdownEncoder children="It's short." encoding="v2" text={uuid} />
      ),
      '<p>It&#x27;s short.</p>'
    )
    assert.equal(
      renderToStaticMarkup(<MarkdownEncoder children="a" encoding="v2" />),
      '<p>a</p>'
    )
  })

  await t.test('should support a plugin that replaces the root', function () {
    const markup = renderToStaticMarkup(
      <MarkdownEncoder
        children="a"
        encoding="v2"
        rehypePlugins={[
          function () {
            return function () {
              return {type: 'text', value: prose(120).replaceAll('\n\n', ' ')}
            }
          }
        ]}
        text="hi"
      />
    )

    assert.equal(recoverHiddenText(markup), 'hi')
  })

  await t.test('should throw on bad options', function () {
    assert.throws(function () {
      renderToStaticMarkup(
        // @ts-expect-error: check how the runtime handles an invalid value.
        <MarkdownEncoder children="a" encoding="v3" text="hi" />
      )
    }, /Unexpected `encoding` prop `v3`/)
    assert.throws(function () {
      renderToStaticMarkup(
        <MarkdownEncoder
          children="a"
          encoding="v2"
          encodingOptions={{parity: 3}}
          text="hi"
        />
      )
    }, /Unexpected `parity` 3/)
    assert.throws(function () {
      renderToStaticMarkup(
        <MarkdownEncoder children="a" encoding="v2" text={'x'.repeat(242)} />
      )
    }, /expected 241 UTF-8 bytes or fewer at parity 8/)
  })

  await t.test(
    'should drop or replace the secret w/ `MarkdownEncoderHooks`',
    async function () {
      const markdown = prose(120)
      const result = render(
        <MarkdownEncoderHooks children={markdown} encoding="v2" text="one" />
      )

      await waitFor(function () {
        assert.notEqual(result.container.innerHTML, '')
      })

      assert.equal(recoverHiddenText(result.container.innerHTML), 'one')

      result.rerender(
        <MarkdownEncoderHooks children={markdown} encoding="v2" text="two" />
      )
      assert.equal(recoverHiddenText(result.container.innerHTML), 'two')

      result.rerender(<MarkdownEncoderHooks children={markdown} />)
      assert.equal(recoverHiddenText(result.container.innerHTML), undefined)
    }
  )
})

test('VSRMark v2 (core)', async function (t) {
  await t.test('should correct up to parity/2 byte errors', function () {
    const data = new Uint8Array(40)
    for (let index = 0; index < data.length; index++) {
      data[index] = (index * 37 + 11) & 0xff
    }

    const code = rsEncode(data, 8)
    const damaged = Uint8Array.from(code)
    for (const p of [0, 9, 23, 47]) damaged[p] ^= 0x5a

    assert.deepEqual(rsDecode(code, 8), data)
    assert.deepEqual(rsDecode(damaged, 8), data)
    assert.deepEqual(rsDecode(data, 0), data)

    // Too many errors: every outcome but a wrong answer is fine.
    let failures = 0
    for (let seed = 1; seed < 200; seed++) {
      const noisy = Uint8Array.from(code)
      for (let k = 0; k < 6; k++) noisy[(seed * (k + 3) * 7) % 48] ^= seed
      const result = rsDecode(noisy, 8)
      if (result === undefined) failures++
    }

    assert.ok(failures > 150)

    // Found by a random search: a locator with a leading zero coefficient that
    // also corrects to a non-codeword, and a locator that is too long.
    assert.equal(
      rsDecode(
        Uint8Array.from([
          64, 0, 64, 0, 0, 0, 0, 0, 0, 64, 0, 0, 56, 0, 0, 0, 56, 0, 0, 0, 64,
          0, 0, 64, 0, 0, 0, 0, 64, 0, 0, 0, 0, 64
        ]),
        2
      ),
      undefined
    )
    assert.equal(
      rsDecode(
        Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 64, 0, 64, 0, 0]),
        2
      ),
      undefined
    )
  })

  await t.test('should read frames from any channel', function () {
    const bytes = frame([0x68, 0x69], 4)

    assert.equal(decodeChannels(hideBytes(bytes)).selectors, 'hi')
    // Junk, a too-large header, and a truncated copy around it.
    assert.equal(
      decodeV2(
        hideBytes([
          0x2f,
          0xff,
          0x50,
          0x01,
          0x20,
          0x01,
          ...bytes,
          ...bytes.slice(0, 5)
        ])
      ),
      'hi'
    )
    // Two copies that disagree: ties go to the copy where the scan started.
    const second = [...bytes]
    second[3] ^= 0xff
    assert.equal(decodeV2(hideBytes([...bytes, ...second])), 'hi')
    // Three copies: the majority wins.
    assert.equal(decodeV2(hideBytes([...second, ...bytes, ...bytes])), 'hi')
  })

  await t.test('should reject frames that do not check out', function () {
    // Wrong CRC.
    assert.equal(decodeV2(hideBytes(frame([0x68, 0x69], 4, 1))), undefined)
    // A UUID format with the wrong length.
    assert.equal(
      decodeV2(hideBytes(frame([0x68, 0x69], 4, undefined, 3))),
      undefined
    )
    // Invalid UTF-8.
    assert.equal(decodeV2(hideBytes(frame([0xff, 0xfe], 4))), undefined)
    // Corrects to a different header than the one the scan read.
    const good = frame([0x68, 0x69], 8)
    const shift = [...rsEncode(Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0]), 8)]
    const other = good.map(function (byte, index) {
      return byte ^ shift[index]
    })
    other[0] = good[0]
    assert.equal(decodeV2(hideBytes(other)), undefined)
    // Nothing at all.
    assert.equal(decodeV2(''), undefined)
    assert.equal(decodeV2(prose(10)), undefined)
  })

  await t.test('should find slots consistently', function () {
    const segments = [
      {frozen: false, value: "'s - start ️️ orphan "},
      {frozen: true, value: 'frozen ❤ ⭐️ don\'t "q'},
      {frozen: false, value: '" open'},
      {frozen: false, value: ' "close'},
      {frozen: true, value: '"'},
      {frozen: false, value: ' ☝\u{1F3FD} ❤‍ x ©⃣ end -'}
    ]
    const values = encodeSegments('', segments, {
      channels: ['punctuation', 'spaces', 'emoji', 'selectors'],
      parity: 0
    })

    assert.equal(values[1], segments[1].value)
    assert.equal(values[4], segments[4].value)
    assert.ok(values[5].startsWith(' ☝\u{1F3FD} ❤‍'))
    const carrier = values
      .filter(function (value, index) {
        return !segments[index].frozen
      })
      .join('')
    assert.equal(
      decodeV2(carrier),
      '',
      'selectors channel decodes the empty secret'
    )
    assert.deepEqual(encodeSegments('', [{frozen: false, value: ''}]), [''])
  })
  await t.test('should hide bits in homoglyphs', function () {
    const kept = [
      'Москва',
      'https://example.com/a',
      'me@example.com',
      'snake_case',
      'v2',
      'e.g.',
      ' ace ',
      'TAXES',
      // Decomposed: `e` + U+0301 stays Latin so NFC keeps composing it.
      'cafe\u0301'
    ]
    const value = (
      'The value of doing something badly is that you learn ' +
      kept.join(' ') +
      ' and still ask why. '
    ).repeat(8)
    const [hidden] = encodeSegments('hi', [{frozen: false, value}], {
      channels: ['homoglyphs']
    })

    assert.notEqual(hidden, value)
    assert.equal(hidden.length, value.length)
    assert.match(hidden, /[\u0400-\u04FF]/)
    for (const word of kept) assert.ok(hidden.includes(word), word)
    assert.deepEqual(decodeChannels(hidden), {homoglyphs: 'hi'})
    // Copying, normalization and quote or space folding keep the letters.
    assert.equal(
      decodeV2(hidden.normalize('NFKC').replaceAll('\u00A0', ' ')),
      'hi'
    )
    // Swaps change no word’s eligibility, so all channels together still work.
    const [all] = encodeSegments('hi', [{frozen: false, value}], {
      channels: allChannels
    })
    assert.deepEqual(decodeChannels(all).homoglyphs, 'hi')
    // Not used unless asked for.
    const [plain] = encodeSegments('hi', [{frozen: false, value}])
    assert.doesNotMatch(plain.replaceAll('Москва', ''), /[\u0400-\u04FF]/)
  })
})

/* eslint-enable no-bitwise */
