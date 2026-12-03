/* eslint-disable no-bitwise */

/**
 * @import {Element, Nodes, Parents, Root, Text} from 'hast'
 * @import {Root as MdastRoot} from 'mdast'
 * @import {ComponentType, JSX, ReactElement, ReactNode} from 'react'
 * @import {Options as RemarkRehypeOptions} from 'remark-rehype'
 * @import {BuildVisitor} from 'unist-util-visit'
 * @import {PluggableList, Processor} from 'unified'
 * @import {EncodeOptions} from './vsrmark2.js'
 */

/**
 * @callback AllowElement
 *   Filter elements.
 * @param {Readonly<Element>} element
 *   Element to check.
 * @param {number} index
 *   Index of `element` in `parent`.
 * @param {Readonly<Parents> | undefined} parent
 *   Parent of `element`.
 * @returns {boolean | null | undefined}
 *   Whether to allow `element` (default: `false`).
 */

/**
 * @typedef ExtraProps
 *   Extra fields we pass.
 * @property {Element | undefined} [node]
 *   passed when `passNode` is on.
 */

/**
 * @typedef {{
 *   [Key in keyof JSX.IntrinsicElements]?: ComponentType<JSX.IntrinsicElements[Key] & ExtraProps> | keyof JSX.IntrinsicElements
 * }} Components
 *   Map tag names to components.
 */

/**
 * @typedef Deprecation
 *   Deprecation.
 * @property {string} from
 *   Old field.
 * @property {string} id
 *   ID in readme.
 * @property {keyof Options} [to]
 *   New field.
 */

/**
 * @typedef Options
 *   Configuration.
 * @property {AllowElement | null | undefined} [allowElement]
 *   Filter elements (optional);
 *   `allowedElements` / `disallowedElements` is used first.
 * @property {ReadonlyArray<string> | null | undefined} [allowedElements]
 *   Tag names to allow (default: all tag names);
 *   cannot combine w/ `disallowedElements`.
 * @property {string | null | undefined} [children]
 *   Markdown.
 * @property {Components | null | undefined} [components]
 *   Map tag names to components.
 * @property {ReadonlyArray<string> | null | undefined} [disallowedElements]
 *   Tag names to disallow (default: `[]`);
 *   cannot combine w/ `allowedElements`.
 * @property {PluggableList | null | undefined} [rehypePlugins]
 *   List of rehype plugins to use.
 * @property {PluggableList | null | undefined} [remarkPlugins]
 *   List of remark plugins to use.
 * @property {Readonly<RemarkRehypeOptions> | null | undefined} [remarkRehypeOptions]
 *   Options to pass through to `remark-rehype`.
 * @property {boolean | null | undefined} [skipHtml=false]
 *   Ignore HTML in markdown completely (default: `false`).
 * @property {'v1' | 'v2' | null | undefined} [encoding='v1']
 *   How `text` is hidden (default: `'v1'`);
 *   `'v1'` puts one variation selector after each character of each block
 *   element that is long enough;
 *   `'v2'` (VSRMark v2) treats the whole document as one carrier and hides the
 *   text in punctuation style, word spaces and emoji presentation, with error
 *   correction, so it does not rely on selectors that Unicode 18 says may be
 *   displayed.
 * @property {Readonly<EncodeOptions> | null | undefined} [encodingOptions]
 *   Channels and Reed–Solomon parity for `encoding: 'v2'` (optional).
 * @property {string | null | undefined} [text]
 *   Hidden text to encode into rendered markdown elements.
 * @property {boolean | null | undefined} [unwrapDisallowed=false]
 *   Extract (unwrap) what’s in disallowed elements (default: `false`);
 *   normally when say `strong` is not allowed, it and it’s children are dropped,
 *   with `unwrapDisallowed` the element itself is replaced by its children.
 * @property {UrlTransform | null | undefined} [urlTransform]
 *   Change URLs (default: `defaultUrlTransform`)
 */

/**
 * @typedef HooksOptionsOnly
 *   Configuration specifically for {@linkcode MarkdownEncoderHooks}.
 * @property {ReactNode | null | undefined} [fallback]
 *   Content to render while the processor processing the markdown (optional).
 */

/**
 * @typedef {Options & HooksOptionsOnly} HooksOptions
 *   Configuration for {@linkcode MarkdownEncoderHooks};
 *   extends the regular {@linkcode Options} with a `fallback` prop.
 */

/**
 * @callback UrlTransform
 *   Transform all URLs.
 * @param {string} url
 *   URL.
 * @param {string} key
 *   Property name (example: `'href'`).
 * @param {Readonly<Element>} node
 *   Node.
 * @returns {string | null | undefined}
 *   Transformed URL (optional).
 */

import {toJsxRuntime} from 'hast-util-to-jsx-runtime'
import {urlAttributes} from 'html-url-attributes'
import {Fragment, jsx, jsxs} from 'react/jsx-runtime'
import {useEffect, useMemo, useState} from 'react'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import {unified} from 'unified'
import {SKIP, visit} from 'unist-util-visit'
import {VFile} from 'vfile'
import {decode as decodeV2, encodeSegments} from './vsrmark2.js'

const changelog =
  'https://github.com/mrappard/react-markdown-encoder/blob/main/changelog.md'

/** @type {PluggableList} */
const emptyPlugins = []
/** @type {Readonly<RemarkRehypeOptions>} */
const emptyRemarkRehypeOptions = {allowDangerousHtml: true}
const safeProtocol = /^(https?|ircs?|mailto|xmpp)$/i
const variationSelectorStart = 0xfe_00
const variationSelectorSupplementStart = 0xe_01_00
const secretMagic = Uint8Array.from([0x56, 0x53, 0x52, 0x31])
const secretVersion = 1
// Inline elements whose text is carried by the nearest non-inline ancestor.
const phrasingElements = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'mark',
  'q',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var'
])
// Elements whose text is never encoded: code people copy, and raw text that a
// hidden character would break.
const skippedElements = new Set([
  'code',
  'kbd',
  'pre',
  'samp',
  'script',
  'style',
  'template',
  'textarea'
])
const extendedPictographic = /\p{Extended_Pictographic}/u
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme'
})
// Text values as they were before encoding, so a later render can re-encode
// (or stop encoding) a tree that an earlier render already changed in place.
/** @type {WeakMap<Text, string>} */
const originalTextValues = new WeakMap()

/**
 * Throw an error for impossible or unsupported states.
 *
 * @param {string} message
 *   Error message.
 * @returns {never}
 *   Never returns.
 */
function unreachable(message) {
  throw new Error(message)
}

// Mutable because we `delete` any time it’s used and a message is sent.
/** @type {ReadonlyArray<Readonly<Deprecation>>} */
const deprecations = [
  {from: 'astPlugins', id: 'remove-buggy-html-in-markdown-parser'},
  {from: 'allowDangerousHtml', id: 'remove-buggy-html-in-markdown-parser'},
  {
    from: 'allowNode',
    id: 'replace-allownode-allowedtypes-and-disallowedtypes',
    to: 'allowElement'
  },
  {
    from: 'allowedTypes',
    id: 'replace-allownode-allowedtypes-and-disallowedtypes',
    to: 'allowedElements'
  },
  {from: 'className', id: 'remove-classname'},
  {
    from: 'disallowedTypes',
    id: 'replace-allownode-allowedtypes-and-disallowedtypes',
    to: 'disallowedElements'
  },
  {from: 'escapeHtml', id: 'remove-buggy-html-in-markdown-parser'},
  {from: 'includeElementIndex', id: '#remove-includeelementindex'},
  {
    from: 'includeNodeIndex',
    id: 'change-includenodeindex-to-includeelementindex'
  },
  {from: 'linkTarget', id: 'remove-linktarget'},
  {from: 'plugins', id: 'change-plugins-to-remarkplugins', to: 'remarkPlugins'},
  {from: 'rawSourcePos', id: '#remove-rawsourcepos'},
  {from: 'renderers', id: 'change-renderers-to-components', to: 'components'},
  {from: 'source', id: 'change-source-to-children', to: 'children'},
  {from: 'sourcePos', id: '#remove-sourcepos'},
  {from: 'transformImageUri', id: '#add-urltransform', to: 'urlTransform'},
  {from: 'transformLinkUri', id: '#add-urltransform', to: 'urlTransform'}
]

/**
 * Component to render markdown.
 *
 * This is a synchronous component.
 * When using async plugins,
 * see {@linkcode MarkdownEncoderAsync} or {@linkcode MarkdownEncoderHooks}.
 *
 * @param {Readonly<Options>} options
 *   Props.
 * @returns {ReactElement}
 *   React element.
 */
export function MarkdownEncoder(options) {
  const processor = createProcessor(options)
  const file = createFile(options)
  return post(processor.runSync(processor.parse(file), file), options)
}

/**
 * Component to render markdown with support for async plugins
 * through async/await.
 *
 * Components returning promises are supported on the server.
 * For async support on the client,
 * see {@linkcode MarkdownEncoderHooks}.
 *
 * @param {Readonly<Options>} options
 *   Props.
 * @returns {Promise<ReactElement>}
 *   Promise to a React element.
 */
export async function MarkdownEncoderAsync(options) {
  const processor = createProcessor(options)
  const file = createFile(options)
  const tree = await processor.run(processor.parse(file), file)
  return post(tree, options)
}

/**
 * Component to render markdown with support for async plugins through hooks.
 *
 * This uses `useEffect` and `useState` hooks.
 * Hooks run on the client and do not immediately render something.
 * For async support on the server,
 * see {@linkcode MarkdownEncoderAsync}.
 *
 * @param {Readonly<HooksOptions>} options
 *   Props.
 * @returns {ReactNode}
 *   React node.
 */
export function MarkdownEncoderHooks(options) {
  const processor = useMemo(
    function () {
      return createProcessor(options)
    },
    [options.rehypePlugins, options.remarkPlugins, options.remarkRehypeOptions]
  )
  const [error, setError] = useState(
    /** @type {Error | undefined} */ (undefined)
  )
  const [tree, setTree] = useState(/** @type {Root | undefined} */ (undefined))

  useEffect(
    function () {
      let cancelled = false
      const file = createFile(options)

      processor.run(processor.parse(file), file, function (error, tree) {
        if (!cancelled) {
          setError(error)
          setTree(tree)
        }
      })

      /**
       * @returns {undefined}
       *   Nothing.
       */
      return function () {
        cancelled = true
      }
    },
    [options.children, processor]
  )

  if (error) throw error

  return tree ? post(tree, options) : options.fallback
}

/**
 * Set up the `unified` processor.
 *
 * @param {Readonly<Options>} options
 *   Props.
 * @returns {Processor<MdastRoot, MdastRoot, Root, undefined, undefined>}
 *   Result.
 */
function createProcessor(options) {
  const rehypePlugins = options.rehypePlugins || emptyPlugins
  const remarkPlugins = options.remarkPlugins || emptyPlugins
  const remarkRehypeOptions = options.remarkRehypeOptions
    ? {...options.remarkRehypeOptions, ...emptyRemarkRehypeOptions}
    : emptyRemarkRehypeOptions

  const processor = unified()
    .use(remarkParse)
    .use(remarkPlugins)
    .use(remarkRehype, remarkRehypeOptions)
    .use(rehypePlugins)

  return processor
}

/**
 * Set up the virtual file.
 *
 * @param {Readonly<Options>} options
 *   Props.
 * @returns {VFile}
 *   Result.
 */
function createFile(options) {
  const children = options.children || ''
  const file = new VFile()

  if (typeof children === 'string') {
    file.value = children
  } else {
    unreachable(
      'Unexpected value `' +
        children +
        '` for `children` prop, expected `string`'
    )
  }

  return file
}

/**
 * Process the result from unified some more.
 *
 * @param {Nodes} tree
 *   Tree.
 * @param {Readonly<Options>} options
 *   Props.
 * @returns {ReactElement}
 *   React element.
 */
function post(tree, options) {
  const allowedElements = options.allowedElements
  const allowElement = options.allowElement
  const components = options.components
  const disallowedElements = options.disallowedElements
  const skipHtml = options.skipHtml
  const text = options.text
  const unwrapDisallowed = options.unwrapDisallowed
  const urlTransform = options.urlTransform || defaultUrlTransform
  const encoding = options.encoding || 'v1'

  if (encoding !== 'v1' && encoding !== 'v2') {
    unreachable(
      'Unexpected `encoding` prop `' + encoding + "`, expected `'v1'` or `'v2'`"
    )
  }

  const secretBlock =
    text && encoding === 'v1' ? buildSecretBlock(text) : undefined

  for (const deprecation of deprecations) {
    if (Object.hasOwn(options, deprecation.from)) {
      unreachable(
        'Unexpected `' +
          deprecation.from +
          '` prop, ' +
          (deprecation.to
            ? 'use `' + deprecation.to + '` instead'
            : 'remove it') +
          ' (see <' +
          changelog +
          '#' +
          deprecation.id +
          '> for more info)'
      )
    }
  }

  if (allowedElements && disallowedElements) {
    unreachable(
      'Unexpected combined `allowedElements` and `disallowedElements`, expected one or the other'
    )
  }

  visit(tree, transform)

  visit(tree, 'text', function (node) {
    const original = originalTextValues.get(node)
    if (original !== undefined) node.value = original
  })

  if (secretBlock) {
    visit(tree, 'element', function (node, _, parent) {
      if (skippedElements.has(node.tagName)) return SKIP

      if (
        parent &&
        parent.type === 'element' &&
        phrasingElements.has(node.tagName)
      ) {
        return
      }

      encodeElementText(node, secretBlock)
    })
  }

  if (text && encoding === 'v2') {
    encodeTreeV2(tree, text, options.encodingOptions)
  }

  return toJsxRuntime(tree, {
    Fragment,
    components,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true
  })

  /** @type {BuildVisitor<Root>} */
  function transform(node, index, parent) {
    if (node.type === 'raw' && parent && typeof index === 'number') {
      if (skipHtml) {
        parent.children.splice(index, 1)
      } else {
        parent.children[index] = {type: 'text', value: node.value}
      }

      return index
    }

    if (node.type === 'element') {
      /** @type {string} */
      let key

      for (key in urlAttributes) {
        if (
          Object.hasOwn(urlAttributes, key) &&
          Object.hasOwn(node.properties, key)
        ) {
          const value = node.properties[key]
          const test = urlAttributes[key]
          if (test === null || test.includes(node.tagName)) {
            node.properties[key] = urlTransform(String(value || ''), key, node)
          }
        }
      }
    }

    if (node.type === 'element') {
      let remove = allowedElements
        ? !allowedElements.includes(node.tagName)
        : disallowedElements
          ? disallowedElements.includes(node.tagName)
          : false

      if (!remove && allowElement && typeof index === 'number') {
        remove = !allowElement(node, index, parent)
      }

      if (remove && parent && typeof index === 'number') {
        if (unwrapDisallowed && node.children) {
          parent.children.splice(index, 1, ...node.children)
        } else {
          parent.children.splice(index, 1)
        }

        return index
      }
    }
  }
}

/**
 * Encode hidden text into the whole tree with VSRMark v2.
 *
 * All text, in document order, is one carrier.
 * Text inside skipped elements (such as code) is left out of it and never
 * changed; `recoverHiddenText` drops those elements from HTML to match.
 *
 * @param {Nodes} tree
 *   Tree.
 * @param {string} text
 *   Hidden text.
 * @param {Readonly<EncodeOptions> | null | undefined} encodingOptions
 *   Configuration.
 * @returns {undefined}
 *   Nothing.
 */
function encodeTreeV2(tree, text, encodingOptions) {
  /** @type {Array<Text>} */
  const textNodes = []
  /** @type {Array<{frozen: boolean, value: string}>} */
  const segments = []

  // Wrap, as a plugin may have replaced the root with any node.
  const wrapper = /** @type {Parents} */ (
    /** @type {unknown} */ ({type: 'root', children: [tree]})
  )
  collectSegments(wrapper, false, textNodes, segments)

  const values = encodeSegments(text, segments, encodingOptions)

  for (const [index, node] of textNodes.entries()) {
    if (!originalTextValues.has(node)) {
      originalTextValues.set(node, node.value)
    }

    node.value = values[index]
  }
}

/**
 * @param {Parents} parent
 *   Node.
 * @param {boolean} frozen
 *   Whether `parent` is inside a skipped element.
 * @param {Array<Text>} textNodes
 *   Text nodes collected so far.
 * @param {Array<{frozen: boolean, value: string}>} segments
 *   Their values, and whether they may change.
 * @returns {undefined}
 *   Nothing.
 */
function collectSegments(parent, frozen, textNodes, segments) {
  for (const child of parent.children) {
    if (child.type === 'text') {
      textNodes.push(child)
      segments.push({frozen, value: child.value})
    } else if ('children' in child) {
      collectSegments(
        child,
        frozen ||
          (child.type === 'element' && skippedElements.has(child.tagName)),
        textNodes,
        segments
      )
    }
  }
}

/**
 * Encode hidden text into an element’s text, including the text of its inline
 * descendants, as one carrier.
 *
 * One hidden byte goes after each grapheme cluster (what a reader sees as one
 * character), so marks never land inside an emoji sequence or between a
 * letter and its accent.
 * Clusters that end in a pictographic emoji carry nothing, so a mark is never
 * read as that emoji’s presentation selector.
 * The block repeats across the whole carrier: any excerpt of at least
 * `2 * secretBlock.length - 1` carrying clusters contains one complete block.
 *
 * Elements with too little text, or only whitespace, are left unchanged.
 *
 * @param {Element} element
 *   Element to encode.
 * @param {Uint8Array} secretBlock
 *   Encoded payload block.
 * @returns {undefined}
 *   Nothing.
 */
function encodeElementText(element, secretBlock) {
  const textChildren = collectCarrierText(element, [])
  const segmented = textChildren.map(function (child) {
    return splitGraphemes(stripVariationSelectors(child.value))
  })
  let carrying = 0
  let visible = false

  for (const graphemes of segmented) {
    for (const grapheme of graphemes) {
      if (canCarryByte(grapheme)) carrying++
      if (/\S/.test(grapheme)) visible = true
    }
  }

  if (carrying < secretBlock.length || !visible) return

  let index = 0

  for (const [childIndex, child] of textChildren.entries()) {
    if (!originalTextValues.has(child)) {
      originalTextValues.set(child, child.value)
    }

    child.value = segmented[childIndex]
      .map(function (grapheme) {
        if (!canCarryByte(grapheme)) return grapheme
        const byte = secretBlock[index % secretBlock.length]
        index++
        return grapheme + byteToVariationSelector(byte)
      })
      .join('')
  }
}

/**
 * Collect an element’s text children, descending into inline elements.
 *
 * @param {Element} element
 *   Element.
 * @param {Array<Text>} textNodes
 *   Text nodes collected so far.
 * @returns {Array<Text>}
 *   Text nodes in document order.
 */
function collectCarrierText(element, textNodes) {
  for (const child of element.children) {
    if (child.type === 'text') {
      textNodes.push(child)
    } else if (
      child.type === 'element' &&
      phrasingElements.has(child.tagName)
    ) {
      collectCarrierText(child, textNodes)
    }
  }

  return textNodes
}

/**
 * @param {string} value
 *   Text.
 * @returns {Array<string>}
 *   Grapheme clusters.
 */
function splitGraphemes(value) {
  return Array.from(graphemeSegmenter.segment(value), function (segment) {
    return segment.segment
  })
}

/**
 * @param {string} grapheme
 *   Grapheme cluster.
 * @returns {boolean}
 *   Whether a hidden byte may follow it.
 */
function canCarryByte(grapheme) {
  const last = /** @type {string} */ (Array.from(grapheme).at(-1))
  return !extendedPictographic.test(last)
}

/**
 * Remove hidden bytes, keeping the author’s own emoji presentation selectors
 * (`U+FE0E`, `U+FE0F` after a pictographic emoji or before a keycap).
 *
 * @param {string} value
 *   Text.
 * @returns {string}
 *   Text without hidden variation selectors.
 */
function stripVariationSelectors(value) {
  const characters = Array.from(value)

  return characters
    .filter(function (character, index) {
      const codePoint = /** @type {number} */ (character.codePointAt(0))

      if (variationSelectorToByte(codePoint) === undefined) return true
      if (codePoint !== 0xfe_0e && codePoint !== 0xfe_0f) return false

      return (
        extendedPictographic.test(characters[index - 1]) ||
        characters[index + 1] === '\u20E3'
      )
    })
    .join('')
}

/**
 * @param {string} secretMessage
 *   Secret message.
 * @returns {Uint8Array}
 *   Encoded block.
 */
function buildSecretBlock(secretMessage) {
  const payload = new TextEncoder().encode(secretMessage)

  if (payload.length > 0xff_ff) {
    unreachable('Unexpected `text` prop, expected 65535 UTF-8 bytes or fewer')
  }

  const header = concatBytes(
    secretMagic,
    Uint8Array.from([secretVersion]),
    uint16ToBytesBE(payload.length)
  )
  const withoutCrc = concatBytes(header, payload)
  const crc = uint32ToBytesBE(crc32(withoutCrc))

  return concatBytes(withoutCrc, crc)
}

/**
 * @param {number} byte
 *   Byte.
 * @returns {string}
 *   Variation selector.
 */
function byteToVariationSelector(byte) {
  if (byte < 16) {
    return String.fromCodePoint(variationSelectorStart + byte)
  }

  return String.fromCodePoint(variationSelectorSupplementStart + byte - 16)
}

/**
 * @param {number} value
 *   Value.
 * @returns {Uint8Array}
 *   Bytes.
 */
function uint16ToBytesBE(value) {
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff])
}

/**
 * @param {number} value
 *   Value.
 * @returns {Uint8Array}
 *   Bytes.
 */
function uint32ToBytesBE(value) {
  return Uint8Array.from([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff
  ])
}

/**
 * @param {...Uint8Array} arrays
 *   Arrays.
 * @returns {Uint8Array}
 *   Concatenated bytes.
 */
function concatBytes(...arrays) {
  const total = arrays.reduce(function (sum, array) {
    return sum + array.length
  }, 0)
  const result = new Uint8Array(total)
  let offset = 0

  for (const array of arrays) {
    result.set(array, offset)
    offset += array.length
  }

  return result
}

const crc32Table = new Uint32Array(256)

for (let index = 0; index < crc32Table.length; index++) {
  let value = index

  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1
  }

  crc32Table[index] = value >>> 0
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
    crc = crc32Table[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0
}

const decoder = new TextDecoder()

/**
 * @param {number} codePoint
 *   Code point.
 * @returns {number | undefined}
 *   Byte.
 */
function variationSelectorToByte(codePoint) {
  if (codePoint >= variationSelectorStart && codePoint <= 0xfe_0f) {
    return codePoint - variationSelectorStart
  }

  if (codePoint >= variationSelectorSupplementStart && codePoint <= 0xe_01_ef) {
    return 16 + (codePoint - variationSelectorSupplementStart)
  }
}

/**
 * Read one hidden byte from each run of variation selectors: the last one,
 * since an author’s emoji presentation selector may come before it.
 *
 * @param {string} text
 *   Text.
 * @returns {Uint8Array}
 *   Hidden bytes.
 */
function extractHiddenBytes(text) {
  const codePoints = Array.from(text, function (character) {
    return /** @type {number} */ (character.codePointAt(0))
  })
  /** @type {Array<number>} */
  const bytes = []

  for (let index = 1; index < codePoints.length; index++) {
    const byte = variationSelectorToByte(codePoints[index])

    if (
      byte !== undefined &&
      variationSelectorToByte(codePoints[index + 1]) === undefined
    ) {
      bytes.push(byte)
    }
  }

  return Uint8Array.from(bytes)
}

/**
 * Recover hidden text that was encoded into rendered output via the `text` prop,
 * with either encoding.
 *
 * @param {string} text
 *   Rendered HTML or text that may contain hidden bytes.
 * @returns {string | undefined}
 *   The recovered hidden text, or `undefined` if none is found.
 */
export function recoverHiddenText(text) {
  return (
    recoverV1(text) ?? decodeV2(/^\s*</.test(text) ? htmlToText(text) : text)
  )
}

/** @type {Readonly<Record<string, string>>} */
const namedCharacterReferences = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: '\u00A0',
  quot: '"'
}

const skippedElementPattern = new RegExp(
  '<(' + [...skippedElements].join('|') + ')\\b[^>]*>[\\s\\S]*?</\\1>',
  'gi'
)

/**
 * Turn rendered HTML into the carrier text `encoding: 'v2'` wrote: drop
 * skipped elements (such as code) with their content, drop other tags, and
 * decode the character references React and browsers write.
 *
 * @param {string} html
 *   HTML.
 * @returns {string}
 *   Text.
 */
function htmlToText(html) {
  return html
    .replaceAll(skippedElementPattern, '')
    .replaceAll(/<\/?[a-z][^<>]*>/gi, '')
    .replaceAll(
      /&(?:#x([\da-f]+)|#(\d+)|(amp|apos|gt|lt|nbsp|quot));/gi,
      decodeCharacterReference
    )
}

/**
 * @param {string} _
 *   Whole reference.
 * @param {string | undefined} hex
 *   Hexadecimal code point.
 * @param {string | undefined} decimal
 *   Decimal code point.
 * @param {string | undefined} name
 *   Name.
 * @returns {string}
 *   Character.
 */
function decodeCharacterReference(_, hex, decimal, name) {
  if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
  if (decimal) return String.fromCodePoint(Number.parseInt(decimal, 10))
  return namedCharacterReferences[/** @type {string} */ (name).toLowerCase()]
}

/**
 * @param {string} text
 *   Rendered HTML or text that may contain hidden bytes.
 * @returns {string | undefined}
 *   Hidden text encoded with `encoding: 'v1'`.
 */
function recoverV1(text) {
  const bytes = extractHiddenBytes(text)
  const minimumLength = 11

  for (let start = 0; start <= bytes.length - minimumLength; start++) {
    if (
      bytes[start] !== secretMagic[0] ||
      bytes[start + 1] !== secretMagic[1] ||
      bytes[start + 2] !== secretMagic[2] ||
      bytes[start + 3] !== secretMagic[3] ||
      bytes[start + 4] !== secretVersion
    ) {
      continue
    }

    const payloadLength = (bytes[start + 5] << 8) | bytes[start + 6]
    const payloadStart = start + 7
    const payloadEnd = payloadStart + payloadLength
    const blockEnd = payloadEnd + 4

    if (blockEnd > bytes.length) continue

    const expectedCrc =
      ((bytes[payloadEnd] << 24) >>> 0) |
      (bytes[payloadEnd + 1] << 16) |
      (bytes[payloadEnd + 2] << 8) |
      bytes[payloadEnd + 3]
    const actualCrc = crc32(bytes.slice(start, payloadEnd))

    if (expectedCrc >>> 0 === actualCrc) {
      return decoder.decode(bytes.slice(payloadStart, payloadEnd))
    }
  }
}

export {
  MarkdownEncoder as Markdown,
  MarkdownEncoderAsync as MarkdownAsync,
  MarkdownEncoderHooks as MarkdownHooks
}

/**
 * Make a URL safe.
 *
 * This follows how GitHub works.
 * It allows the protocols `http`, `https`, `irc`, `ircs`, `mailto`, and `xmpp`,
 * and URLs relative to the current protocol (such as `/something`).
 *
 * @satisfies {UrlTransform}
 * @param {string} value
 *   URL.
 * @returns {string}
 *   Safe URL.
 */
export function defaultUrlTransform(value) {
  // Same as:
  // <https://github.com/micromark/micromark/blob/929275e/packages/micromark-util-sanitize-uri/dev/index.js#L34>
  // But without the `encode` part.
  const colon = value.indexOf(':')
  const questionMark = value.indexOf('?')
  const numberSign = value.indexOf('#')
  const slash = value.indexOf('/')

  if (
    // If there is no protocol, it’s relative.
    colon === -1 ||
    // If the first colon is after a `?`, `#`, or `/`, it’s not a protocol.
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    // It is a protocol, it should be allowed.
    safeProtocol.test(value.slice(0, colon))
  ) {
    return value
  }

  return ''
}
