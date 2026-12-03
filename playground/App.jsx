import {Component, useEffect, useMemo, useRef, useState} from 'react'
// Import the source, not the package, so edits in `lib/` hot-reload.
import {
  MarkdownEncoder,
  MarkdownEncoderHooks,
  recoverHiddenText
} from '../index.js'
import {allChannels, decodeChannels} from '../lib/vsrmark2.js'

const sampleParagraph = `## Notes from the build

Ada said "it's fine" - but she didn't know why the cache isn't warm. Grace wasn't sure either; the scheduler's logs **don't** say much, and the [runbook](https://example.com) hasn't been updated - it's still "TODO". ☀ ❤️ ⭐

- Linus couldn't reproduce it on his machine - it's "flaky", he said.
- Ken's fix *didn't* land; the PR's still open.`

const codeSample = `\`\`\`js
const note = "don't touch - it's generated" // left alone by the encoder
\`\`\``

// Elements the encoder never changes and v2 leaves out of its carrier.
const skippedSelector =
  'pre, code, kbd, samp, script, style, template, textarea'

// Word spaces v2 may write, besides U+0020, with their marks-view labels.
// Cyrillic letters the `homoglyphs` channel swaps in (real Cyrillic text is
// highlighted too).
const homoglyphs = new Set('асеіјорѕхуАВСЕНІЈКМОРЅТХ')
const spaceVariants = new Map([
  ['\u00A0', 'U+00A0 no-break'],
  ['\u2005', 'U+2005 four-per-em'],
  ['\u2004', 'U+2004 three-per-em']
])

const selectorPattern = /[︀-️\u{E0100}-\u{E01EF}]/u

export function App() {
  const [component, setComponent] = useState('sync')
  const [encoding, setEncoding] = useState('v2')
  const [secret, setSecret] = useState('3f2b8c1e-9a4d-4e7b-b6f0-2d1c5a8e7f90')
  const [channels, setChannels] = useState(['punctuation', 'spaces', 'emoji'])
  const [parity, setParity] = useState(8)
  const [spaceBits, setSpaceBits] = useState(2)
  const [repeat, setRepeat] = useState(40)
  const [appendCode, setAppendCode] = useState(true)
  const [source, setSource] = useState(sampleParagraph)
  const [showMarks, setShowMarks] = useState(true)
  const [pasted, setPasted] = useState('')
  const [rendered, setRendered] = useState({carrier: '', html: '', text: ''})
  const previewRef = useRef(/** @type {HTMLDivElement | null} */ (null))

  const markdown = useMemo(
    () =>
      Array.from({length: repeat}, () => source).join('\n\n') +
      (appendCode ? '\n\n' + codeSample : ''),
    [source, repeat, appendCode]
  )
  const encodingOptions = useMemo(
    () => ({channels, parity, spaceBits}),
    [channels, parity, spaceBits]
  )

  // Read the preview after every change, including async (hooks) renders.
  useEffect(() => {
    const node = previewRef.current
    if (!node) return
    const read = () => {
      const clone = node.cloneNode(true)
      for (const skipped of clone.querySelectorAll(skippedSelector)) {
        skipped.remove()
      }

      setRendered({
        carrier: clone.textContent || '',
        html: node.innerHTML,
        text: node.textContent || ''
      })
    }

    read()
    const observer = new MutationObserver(read)
    observer.observe(node, {
      characterData: true,
      childList: true,
      subtree: true
    })
    return () => observer.disconnect()
  }, [])

  const props = {
    children: markdown,
    encoding,
    encodingOptions,
    text: secret || undefined
  }

  const preview =
    component === 'hooks' ? (
      <MarkdownEncoderHooks {...props} fallback="Loading…" />
    ) : (
      <MarkdownEncoder {...props} />
    )
  // Remount the boundary whenever an input changes, so a fixed error clears.
  const resetKey = [
    component,
    encoding,
    secret,
    channels,
    parity,
    spaceBits,
    markdown
  ].join('\u0000')

  // Browsers copy U+00A0 as a plain space.
  const copied = rendered.text.replaceAll('\u00A0', ' ')
  const results = [
    ['From HTML (innerHTML)', recoverHiddenText(rendered.html)],
    ['From text (textContent)', recoverHiddenText(rendered.text)],
    ['From copied text (NBSP → space)', recoverHiddenText(copied)]
  ]
  const perChannel = decodeChannels(rendered.carrier)
  const counts = countMarks(rendered.text)

  return (
    <div className="layout">
      <aside className="controls">
        <h1>react-markdown-encoder</h1>
        <p className="hint">Dev playground, not published.</p>

        <label>
          Component
          <select
            value={component}
            onChange={(event) => setComponent(event.target.value)}
          >
            <option value="sync">MarkdownEncoder</option>
            <option value="hooks">MarkdownEncoderHooks</option>
          </select>
        </label>

        <label>
          Encoding
          <select
            value={encoding}
            onChange={(event) => setEncoding(event.target.value)}
          >
            <option value="v1">v1 (variation selectors)</option>
            <option value="v2">v2 (multi-channel)</option>
          </select>
        </label>

        <label>
          Secret (empty = none)
          <input
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>

        <fieldset disabled={encoding !== 'v2'}>
          <legend>v2 channels</legend>
          {allChannels.map((channel) => (
            <label key={channel} className="inline">
              <input
                type="checkbox"
                checked={channels.includes(channel)}
                onChange={(event) =>
                  setChannels(
                    event.target.checked
                      ? allChannels.filter(
                          (c) => c === channel || channels.includes(c)
                        )
                      : channels.filter((c) => c !== channel)
                  )
                }
              />
              {channel}
            </label>
          ))}
          <label>
            Parity bytes
            <select
              value={parity}
              onChange={(event) => setParity(Number(event.target.value))}
            >
              {[0, 2, 4, 8, 16, 30].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Bits per word space
            <select
              value={spaceBits}
              onChange={(event) => setSpaceBits(Number(event.target.value))}
            >
              <option value={2}>2 (four space characters)</option>
              <option value={1}>1 (space / no-break space)</option>
            </select>
          </label>
        </fieldset>

        <label>
          Repeat markdown ×{repeat}
          <input
            type="range"
            min="1"
            max="80"
            value={repeat}
            onChange={(event) => setRepeat(Number(event.target.value))}
          />
        </label>

        <label className="inline">
          <input
            type="checkbox"
            checked={appendCode}
            onChange={(event) => setAppendCode(event.target.checked)}
          />
          Append a code block
        </label>

        <label>
          Markdown (repeated)
          <textarea
            rows={14}
            value={source}
            onChange={(event) => setSource(event.target.value)}
          />
        </label>

        <section className="results">
          <h2>Recovered</h2>
          <dl>
            {results.map(([label, value]) => (
              <Result key={label} label={label} value={value} />
            ))}
            {encoding === 'v2' &&
              allChannels.map((channel) => (
                <Result
                  key={channel}
                  label={'v2 channel (text without code): ' + channel}
                  value={perChannel[channel]}
                />
              ))}
          </dl>

          <h2>In the rendered text</h2>
          <ul className="counts">
            <li>{counts.selectors} variation selectors</li>
            <li>{counts.nbsp} no-break spaces (U+00A0)</li>
            <li>{counts.otherSpaces} four- / three-per-em spaces</li>
            <li>{counts.curly} curly quotes / apostrophes</li>
            <li>{counts.dashes} en / em dashes</li>
            <li>{counts.homoglyphs} Cyrillic look-alike letters</li>
            <li>{[...rendered.text].length} code points total</li>
          </ul>
        </section>

        <label>
          Paste text to decode
          <textarea
            rows={4}
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
            placeholder="Copy part of the preview and paste it here"
          />
        </label>
        {pasted && (
          <dl>
            <Result label="Pasted" value={recoverHiddenText(pasted)} />
          </dl>
        )}
      </aside>

      <main>
        <div className="toolbar">
          <label className="inline">
            <input
              type="checkbox"
              checked={showMarks}
              onChange={(event) => setShowMarks(event.target.checked)}
            />
            Show marks
          </label>
          <span className="legend">
            <mark className="vs">◆</mark> selector{' '}
            <mark className="nbsp">·</mark> space variant{' '}
            <mark className="punct">’</mark> curly / dash{' '}
            <mark className="glyph">а</mark> Cyrillic look-alike
          </span>
        </div>
        <article ref={previewRef} className="preview" hidden={showMarks}>
          <ErrorBoundary key={resetKey}>{preview}</ErrorBoundary>
        </article>
        {showMarks && <Marks text={rendered.text} />}
      </main>
    </div>
  )
}

class ErrorBoundary extends Component {
  state = {error: undefined}

  static getDerivedStateFromError(error) {
    return {error}
  }

  render() {
    return this.state.error ? (
      <pre className="error">{String(this.state.error)}</pre>
    ) : (
      this.props.children
    )
  }
}

/**
 * @param {{label: string, value: string | undefined}} props
 */
function Result({label, value}) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={value === undefined ? 'miss' : 'hit'}>
        {value === undefined ? 'nothing found' : value}
      </dd>
    </>
  )
}

/**
 * Show the text with every hidden or style-changed character highlighted.
 *
 * @param {{text: string}} props
 */
function Marks({text}) {
  const parts = []
  let plain = ''

  for (const character of text) {
    let mark
    if (selectorPattern.test(character)) {
      const hex = character.codePointAt(0).toString(16).toUpperCase()
      mark = (
        <mark key={parts.length} className="vs" title={'U+' + hex}>
          ◆
        </mark>
      )
    } else if (spaceVariants.has(character)) {
      mark = (
        <mark
          key={parts.length}
          className="nbsp"
          title={spaceVariants.get(character)}
        >
          ·
        </mark>
      )
    } else if (homoglyphs.has(character)) {
      const hex = character.codePointAt(0).toString(16).toUpperCase()
      mark = (
        <mark key={parts.length} className="glyph" title={'Cyrillic U+' + hex}>
          {character}
        </mark>
      )
    } else if ('“”’–—'.includes(character)) {
      mark = (
        <mark key={parts.length} className="punct">
          {character}
        </mark>
      )
    }

    if (mark) {
      if (plain) parts.push(plain)
      plain = ''
      parts.push(mark)
    } else {
      plain += character
    }
  }

  if (plain) parts.push(plain)
  return <pre className="marks">{parts}</pre>
}

/**
 * @param {string} text
 */
function countMarks(text) {
  const counts = {
    curly: 0,
    dashes: 0,
    homoglyphs: 0,
    nbsp: 0,
    otherSpaces: 0,
    selectors: 0
  }
  for (const character of text) {
    if (selectorPattern.test(character)) counts.selectors++
    else if (character === '\u00A0') counts.nbsp++
    else if (spaceVariants.has(character)) counts.otherSpaces++
    else if (homoglyphs.has(character)) counts.homoglyphs++
    else if ('“”’'.includes(character)) counts.curly++
    else if ('–—'.includes(character)) counts.dashes++
  }

  return counts
}
