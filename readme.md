# react-markdown-encoder

React component to render markdown with optional hidden Unicode text encoding.

`react-markdown-encoder` is a fork of
[`remarkjs/react-markdown`][react-markdown].
It keeps the same safe markdown-to-React pipeline and adds a `text` prop.
That prop hides a payload, such as a UUID, in the rendered text, using one of
two encodings:

* `'v1'` (default) - hidden bytes as Unicode variation selectors after visible
  characters, one block per element
* `'v2'` ([VSRMark v2][vsrmark-v2]) - hidden bits in style choices (curly vs
  straight punctuation, space characters, emoji presentation and optionally
  look-alike letters) across the whole document, with Reed–Solomon error
  correction, for Unicode 18 renderers that may show stray variation selectors

## Features

* Safe markdown rendering by default, without `dangerouslySetInnerHTML`.
* Compatible with remark and rehype plugins.
* Supports custom React components for rendered markdown elements.
* Optional hidden text encoding through the `text` prop.
* `recoverHiddenText` reads either encoding back from HTML or copied text.
* Never changes code (`pre`, `code`, `kbd`, `samp`) or raw-text elements, so
  copied code stays clean.
* Skips text that is too short to carry the payload.
* ESM-only package for Node.js 16+ and modern bundlers.

## Install

```sh
npm install react-markdown-encoder
```

## Local Testing

For a quick look without another app, run the dev playground (`playground/`,
not published to npm):

```sh
npm run dev
```

It renders markdown with the source in `lib/` (edits hot-reload), lets you
switch component, encoding, channels and parity, highlights every hidden or
restyled character, and shows what `recoverHiddenText` recovers from the HTML,
the page text, copied text, and each v2 channel.

When testing with `yalc`, publish the package and then run your package manager
in the consuming app so runtime dependencies are installed there:

```sh
# in react-markdown-encoder
yalc publish

# in the consuming app
yalc add react-markdown-encoder
npm install
```

If you update this package, run:

```sh
# in react-markdown-encoder
yalc push

# in the consuming app
npm install
```

Restart the consuming app’s dev server after updating the yalc package.

## Use

Render markdown:

```js
import React from 'react'
import {createRoot} from 'react-dom/client'
import MarkdownEncoder from 'react-markdown-encoder'

const markdown = '# Hi, *Pluto*!'

createRoot(document.body).render(<MarkdownEncoder>{markdown}</MarkdownEncoder>)
```

Render markdown and encode hidden text into eligible elements:

```js
import React from 'react'
import {createRoot} from 'react-dom/client'
import MarkdownEncoder from 'react-markdown-encoder'

const markdown = `
# A long enough heading for encoding

This paragraph has enough visible text to carry a hidden payload.
`

createRoot(document.body).render(
  <MarkdownEncoder text="hidden payload">{markdown}</MarkdownEncoder>
)
```

The visible output remains normal markdown-rendered React content.
With the default `encoding: 'v1'`, hidden bytes are attached to visible
characters as Unicode variation selectors.
Elements that are too short, void elements such as `<hr>`, and elements without
text children are left unchanged.

Use VSRMark v2 instead, here with a UUID and the opt-in look-alike letters
channel added to the defaults:

```js
<MarkdownEncoder
  encoding="v2"
  encodingOptions={{channels: ['punctuation', 'spaces', 'emoji', 'homoglyphs']}}
  text="3f2b8c1e-9a4d-4e7b-b6f0-2d1c5a8e7f90"
>
  {markdown}
</MarkdownEncoder>
```

Read it back from the page:

```js
import {recoverHiddenText} from 'react-markdown-encoder'

recoverHiddenText(document.querySelector('article').innerHTML)
// => '3f2b8c1e-9a4d-4e7b-b6f0-2d1c5a8e7f90'
```

### Choosing an encoding

* `'v1'` holds the most data in the least text and works per element, but it
  depends on variation selectors staying invisible, which Unicode 18 no longer
  promises, and anything that strips them removes the payload.
* `'v2'` needs more text (about 120 words for a UUID with the default
  channels), but its marks are ordinary characters, any one channel is enough,
  and damaged copies are voted out and corrected.
  The `homoglyphs` channel survives the most (copying, normalization, quote
  and space folding) but changes how search and screen readers see words, so
  it is off by default.

## API

This package exports:

* `MarkdownEncoder`
* `MarkdownEncoderAsync`
* `MarkdownEncoderHooks`
* `defaultUrlTransform`
* `recoverHiddenText`

The default export is `MarkdownEncoder`.

It also exports TypeScript types generated from the implementation, including:

* `AllowElement`
* `Components`
* `ExtraProps`
* `HooksOptions`
* `Options`
* `UrlTransform`

### `MarkdownEncoder`

Synchronous React component that renders markdown to React elements.

```js
import MarkdownEncoder from 'react-markdown-encoder'

<MarkdownEncoder text="optional hidden text">
  {'This paragraph can carry a payload.'}
</MarkdownEncoder>
```

### `MarkdownEncoderAsync`

Async component for server rendering when async plugins are used.

```js
import {MarkdownEncoderAsync} from 'react-markdown-encoder'
```

### `MarkdownEncoderHooks`

Client-side hooks component for async plugins.

```js
import {MarkdownEncoderHooks} from 'react-markdown-encoder'
```

### `recoverHiddenText(text)`

Recovers hidden text from rendered output, such as HTML or text copied from
the page, for either encoding.
Returns the payload of the first complete, valid block, or `undefined` if there
is none.

```js
import {recoverHiddenText} from 'react-markdown-encoder'

recoverHiddenText(document.querySelector('article').textContent)
// => 'hidden payload'
```

With `encoding: 'v1'`, any excerpt of at least `2 * blockLength - 1`
characters from one element contains a complete block (see
[Encoding Behavior](#encoding-behavior)).
With `encoding: 'v2'`, see [VSRMark v2][vsrmark-v2].

### Options

`react-markdown-encoder` supports the core options inherited from
`react-markdown`:

* `allowElement`
* `allowedElements`
* `children`
* `components`
* `disallowedElements`
* `rehypePlugins`
* `remarkPlugins`
* `remarkRehypeOptions`
* `skipHtml`
* `unwrapDisallowed`
* `urlTransform`

It adds:

* `text` (`string`, optional) - hidden text to encode into rendered markdown
  elements.
* `encoding` (`'v1'` or `'v2'`, default: `'v1'`) - how `text` is hidden; see
  [VSRMark v2][vsrmark-v2].
* `encodingOptions` (`{channels?, parity?, spaceBits?}`, optional) - for
  `encoding: 'v2'`: the channels to write, from `'punctuation'`, `'spaces'`,
  `'emoji'`, `'selectors'` and `'homoglyphs'` (default:
  `['punctuation', 'spaces', 'emoji']`), the number of Reed–Solomon parity
  bytes (even, 0 to 30, default: `8`), and bits per word space (`1` or `2`,
  default: `2`).

## Encoding Behavior

### VSRMark v1

With `encoding: 'v1'`, the encoder builds a hidden payload block containing:

* magic bytes
* version
* payload length
* UTF-8 payload
* CRC32

Each hidden byte is represented as a Unicode variation selector appended to a
visible character.
Each block-level element, such as a paragraph, heading, list item or table
cell, is one carrier.
Its carrier text includes the text of its inline descendants (`strong`, `em`,
`a` and so on), which are not encoded separately.
Code (`pre`, `code`, `kbd`, `samp`) and raw-text elements (`script`, `style`,
`template`, `textarea`) are never encoded.
One hidden byte goes after each grapheme cluster, so emoji sequences and
accented letters stay whole.
Because one hidden byte needs one visible carrier character, an element must
have enough visible text to hold the complete block.
If it does not, or its text is only whitespace, the element is skipped.

The block is repeated across all of an element’s visible text, so any excerpt
of at least `2 * blockLength - 1` visible characters contains one complete
block.
The block length is the payload’s UTF-8 byte length plus 11.
This matches VSRMark’s `encodeRepeated`.

Existing variation selectors in a text node are stripped before the current
payload is encoded, which keeps repeated renders from stacking hidden data.

### VSRMark v2

Unicode 18.0 says a variation selector after a character it is not registered
for should be displayed visibly, so `'v1'` marks may stop being invisible.
`encoding: 'v2'` does not rely on them.
It only changes style, never words:

* `punctuation` (1 bit per slot) - straight vs curly double-quote pair,
  straight vs curly apostrophe inside a word, en vs em dash between spaces

* `spaces` (2 bits per slot) - the space between two words: normal, no-break
  (U+00A0), four-per-em (U+2005) or three-per-em (U+2004); in common fonts at
  16px they are within about 1.5px of a normal space, and only the no-break
  space changes line wrapping; `spaceBits: 1` uses only normal vs no-break

* `emoji` (1 bit per slot) - text vs emoji presentation selector on emoji
  that have both

* `selectors` (8 bits per slot) - `'v1'`-style selector (off by default)

* `homoglyphs` (1 bit per slot) - Latin letter vs the Cyrillic letter that
  looks the same, such as `a` vs U+0430 (off by default); only in words with
  at least one Latin letter that has no look-alike, never in tokens that look
  like URLs, emails, paths, identifiers or numbers, and never before a
  combining mark.
  It survives copying and normalization like ordinary text, but search, spell
  checking and screen readers no longer recognize the changed words,
  confusable-character checks ([Unicode Technical Standard 39][uts39]) and spam
  filters flag them, and a web font without Cyrillic shows them in a fallback
  font

* The whole document is one carrier, in document order.

* Each channel carries the full frame (header, payload, CRC32 and Reed–Solomon
  parity), repeated across all its slots, so any one surviving channel is
  enough.
  `punctuation` survives Unicode normalization (NFKC); `spaces` survives
  “smart quotes off”, but browsers copy a no-break space as a plain space;
  `homoglyphs` survives both, and copying.

* The decoder majority-votes the aligned copies it finds, then corrects up to
  `parity / 2` damaged bytes.

* Code (and the other skipped elements) is left out of the carrier and never
  changed.
  `recoverHiddenText` drops those elements from HTML before decoding.
  In copied plain text, code text interrupts the hidden data, so recovery
  needs one stretch without code that holds a whole copy.

* A channel needs at least `(payloadBytes + 6 + parity) * 8` bits, and an
  excerpt about twice that to be sure of one whole copy.
  A UUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, all lowercase or all
  uppercase) is stored as its 16 bytes, so it needs 240 bits: about 120 words
  with 2-bit spaces, or 240 with `spaceBits: 1`.
  Other text needs 8 bits per UTF-8 byte (a 36-character string needs 400).
  Payloads are limited to `249 − parity` bytes (241 by default).

* Channels without room are left unchanged; if none has room, nothing is
  hidden.

```js
<MarkdownEncoder encoding="v2" text="hidden payload">
  {markdown}
</MarkdownEncoder>
```

## Plugins And Components

Remark and rehype plugins work as they do in `react-markdown`:

```js
import MarkdownEncoder from 'react-markdown-encoder'
import remarkGfm from 'remark-gfm'

<MarkdownEncoder remarkPlugins={[remarkGfm]}>
  {'Just a link: www.nasa.gov.'}
</MarkdownEncoder>
```

Custom components are also supported:

```js
<MarkdownEncoder
  components={{
    h1(props) {
      return <h2 {...props} />
    }
  }}
>
  {'# Heading'}
</MarkdownEncoder>
```

## Security

This package inherits the safe-by-default rendering model from
`react-markdown`: it does not use `dangerouslySetInnerHTML`, and unsafe URL
protocols are filtered by `defaultUrlTransform`.

Hidden text encoding is not encryption, and the payload is not signed.
Treat encoded text as discoverable, and removable, by anyone who knows to
inspect variation selectors (`'v1'`) or to normalize punctuation, spaces,
emoji presentation and look-alike letters (`'v2'`).

## Fork Attribution

This project is forked from
[`remarkjs/react-markdown`][react-markdown], which is MIT licensed.
The upstream project’s historical changelog is retained in `changelog.md` for
provenance and compatibility context.
Package metadata for this fork reflects `react-markdown-encoder` as a new
library.

## License

MIT

[react-markdown]: https://github.com/remarkjs/react-markdown

[uts39]: https://www.unicode.org/reports/tr39/

[vsrmark-v2]: #vsrmark-v2
