/* eslint-disable no-bitwise */

/**
 * VSRMark v2: a multi-channel text watermark that does not rely on
 * unregistered variation sequences.
 *
 * Unicode 18.0 says a variation selector after a character it is not
 * registered for should be displayed visibly, so v1’s byte-per-character
 * selectors may stop being invisible.
 * v2 hides one frame in independent channels that only change style:
 *
 * * `punctuation` — straight vs curly double-quote pair, straight vs curly
 *   apostrophe inside a word, en vs em dash between spaces (1 bit each)
 * * `spaces` — the space between two words: U+0020, U+00A0 (no-break),
 *   U+2005 (four-per-em) or U+2004 (three-per-em), 2 bits each (or U+0020
 *   vs U+00A0, 1 bit each, with `spaceBits: 1`)
 * * `emoji` — U+FE0E vs U+FE0F after an emoji that registers both (1 bit
 *   each); valid sequences, but they change how the emoji looks
 * * `selectors` — v1-style selector after a visible character (8 bits each);
 *   not conformant under Unicode 18, off by default
 * * `homoglyphs` — Latin letter vs the Cyrillic letter that looks the same,
 *   such as `a` vs U+0430 (1 bit each); survives copying and normalization,
 *   but breaks search, spell checking and screen readers for those words and
 *   trips confusable checks, so it is off by default
 *
 * Each channel repeats the frame across all its slots, so any one surviving
 * channel decodes.
 * The decoder majority-votes the aligned copies it finds, then corrects
 * errors with Reed–Solomon.
 *
 * Frame: `[format << 4 | parity / 2] [length] [payload] [crc32] [parity bytes]`,
 * one Reed–Solomon codeword over GF(256), so at most 255 bytes.
 * Format 2 is UTF-8 text; formats 3 and 4 are a UUID in lowercase or
 * uppercase, stored as its 16 bytes instead of 36 characters.
 *
 * Ported from `TypeScript/vsrmark2.ts` in VSRMark.
 */

/**
 * @typedef {'emoji' | 'homoglyphs' | 'punctuation' | 'selectors' | 'spaces'} Channel
 *   Where hidden bits go.
 */

/**
 * @typedef EncodeOptions
 *   Configuration for VSRMark v2.
 * @property {ReadonlyArray<Channel> | null | undefined} [channels]
 *   Channels to write (default: `['punctuation', 'spaces', 'emoji']`).
 * @property {number | null | undefined} [parity=8]
 *   Reed–Solomon parity bytes, an even number from 0 to 30 (default: `8`);
 *   corrects `parity / 2` damaged bytes.
 * @property {1 | 2 | null | undefined} [spaceBits=2]
 *   Bits per word space (default: `2`);
 *   `2` doubles capacity using four space characters whose widths can differ
 *   slightly in some fonts, `1` only uses U+0020 and U+00A0.
 */

/**
 * @typedef Segment
 *   A piece of the carrier text.
 * @property {boolean} frozen
 *   Whether the segment must not change (such as code); it is left out of the
 *   carrier entirely, so a decoder must leave it out too.
 * @property {string} value
 *   Text.
 */

/**
 * @typedef Unit
 *   A base code point plus at most one variation selector after it.
 * @property {number} cp
 *   Base code point.
 * @property {number | undefined} vs
 *   Variation selector after it, if any.
 */

/**
 * @typedef Slot
 *   One place that holds hidden bits.
 * @property {() => number | undefined} read
 *   Read the value, `undefined` when there is none.
 * @property {(value: number) => undefined} write
 *   Write a value.
 */

/** @type {ReadonlyArray<Channel>} */
export const allChannels = [
  'punctuation',
  'spaces',
  'emoji',
  'selectors',
  'homoglyphs'
]
/** @type {ReadonlyArray<Channel>} */
export const defaultChannels = ['punctuation', 'spaces', 'emoji']

const formatText = 2
const formatUuidLower = 3
const formatUuidUpper = 4
const uuidLower = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const uuidUpper = /^[\dA-F]{8}(?:-[\dA-F]{4}){3}-[\dA-F]{12}$/
const defaultParity = 8
const maxParity = 30
const frameOverhead = 6

/** @type {Readonly<Record<Channel, number>>} */
const bitsPerSlot = {
  emoji: 1,
  homoglyphs: 1,
  punctuation: 1,
  selectors: 8,
  spaces: 1
}

// CRC32

const crc32Table = new Uint32Array(256)

for (let index = 0; index < 256; index++) {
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

// Reed–Solomon over GF(256), primitive polynomial 0x11d, first root α^0.
// Polynomials are arrays of coefficients, highest degree first.

const gfExp = new Uint8Array(512)
const gfLog = new Uint8Array(256)

{
  let x = 1

  for (let index = 0; index < 255; index++) {
    gfExp[index] = x
    gfLog[x] = index
    x <<= 1
    if (x & 0x1_00) x ^= 0x1_1d
  }

  for (let index = 255; index < 512; index++) {
    gfExp[index] = gfExp[index - 255]
  }
}

/**
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function gfMul(x, y) {
  return x === 0 || y === 0 ? 0 : gfExp[gfLog[x] + gfLog[y]]
}

/**
 * @param {number} x
 * @param {number} power
 * @returns {number}
 */
function gfPow(x, power) {
  return gfExp[(((gfLog[x] * power) % 255) + 255) % 255]
}

/**
 * @param {number} x
 *   Non-zero element.
 * @returns {number}
 */
function gfInverse(x) {
  return gfExp[255 - gfLog[x]]
}

/**
 * @param {Array<number>} p
 * @param {number} x
 * @returns {Array<number>}
 */
function polyScale(p, x) {
  return p.map(function (c) {
    return gfMul(c, x)
  })
}

/**
 * @param {Array<number>} p
 * @param {Array<number>} q
 * @returns {Array<number>}
 */
function polyAdd(p, q) {
  /** @type {Array<number>} */
  const r = Array.from({length: Math.max(p.length, q.length)}, () => 0)
  for (const [index, c] of p.entries()) r[index + r.length - p.length] = c
  for (const [index, c] of q.entries()) r[index + r.length - q.length] ^= c
  return r
}

/**
 * @param {Array<number>} p
 * @param {Array<number>} q
 * @returns {Array<number>}
 */
function polyMul(p, q) {
  /** @type {Array<number>} */
  const r = Array.from({length: p.length + q.length - 1}, () => 0)

  for (const [j, qc] of q.entries()) {
    for (const [index, pc] of p.entries()) r[index + j] ^= gfMul(pc, qc)
  }

  return r
}

/**
 * @param {Array<number>} p
 * @param {number} x
 * @returns {number}
 */
function polyEval(p, x) {
  let y = p[0]
  for (let index = 1; index < p.length; index++) y = gfMul(y, x) ^ p[index]
  return y
}

/**
 * @param {Uint8Array} message
 *   Data bytes.
 * @param {number} nsym
 *   Parity bytes.
 * @returns {Uint8Array}
 *   Codeword: the data followed by parity.
 */
export function rsEncode(message, nsym) {
  let gen = [1]
  for (let index = 0; index < nsym; index++) {
    gen = polyMul(gen, [1, gfPow(2, index)])
  }

  const out = [...message, ...Array.from({length: nsym}, () => 0)]

  for (let index = 0; index < message.length; index++) {
    const coef = out[index]
    for (let j = 1; j < gen.length; j++) out[index + j] ^= gfMul(gen[j], coef)
  }

  return Uint8Array.from([...message, ...out.slice(message.length)])
}

/**
 * @param {Array<number>} codeword
 * @param {number} nsym
 * @returns {Array<number>}
 *   Syndromes, padded with a leading zero.
 */
function rsSyndromes(codeword, nsym) {
  const synd = [0]
  for (let index = 0; index < nsym; index++) {
    synd.push(polyEval(codeword, gfPow(2, index)))
  }

  return synd
}

/**
 * Berlekamp–Massey.
 *
 * @param {Array<number>} synd
 * @param {number} nsym
 * @returns {Array<number> | undefined}
 */
function rsErrorLocator(synd, nsym) {
  let errLoc = [1]
  let oldLoc = [1]

  for (let index = 0; index < nsym; index++) {
    const k = index + 1
    let delta = synd[k]

    for (let j = 1; j < errLoc.length; j++) {
      delta ^= gfMul(errLoc[errLoc.length - 1 - j], synd[k - j])
    }

    oldLoc = [...oldLoc, 0]

    if (delta !== 0) {
      if (oldLoc.length > errLoc.length) {
        const newLoc = polyScale(oldLoc, delta)
        oldLoc = polyScale(errLoc, gfInverse(delta))
        errLoc = newLoc
      }

      errLoc = polyAdd(errLoc, polyScale(oldLoc, delta))
    }
  }

  while (errLoc[0] === 0) errLoc.shift()
  return (errLoc.length - 1) * 2 > nsym ? undefined : errLoc
}

/**
 * Correct a codeword.
 *
 * @param {Uint8Array} codeword
 *   Codeword.
 * @param {number} nsym
 *   Parity bytes.
 * @returns {Uint8Array | undefined}
 *   Corrected data bytes (parity removed), or `undefined` if uncorrectable.
 */
export function rsDecode(codeword, nsym) {
  const message = [...codeword]
  const k = message.length - nsym
  const synd = rsSyndromes(message, nsym)

  if (synd.every((s) => s === 0)) return Uint8Array.from(message.slice(0, k))

  const errLoc = rsErrorLocator(synd, nsym)
  if (!errLoc) return

  // Chien search.
  const reversed = [...errLoc].reverse()
  /** @type {Array<number>} */
  const errPos = []
  for (let index = 0; index < message.length; index++) {
    if (polyEval(reversed, gfPow(2, index)) === 0) {
      errPos.push(message.length - 1 - index)
    }
  }

  if (errPos.length !== errLoc.length - 1) return

  // Forney.
  const coefPos = errPos.map((p) => message.length - 1 - p)
  let errataLoc = [1]
  for (const c of coefPos) {
    errataLoc = polyMul(errataLoc, polyAdd([1], [gfPow(2, c), 0]))
  }

  const errEval = polyMul([...synd].reverse(), errataLoc).slice(
    -errataLoc.length
  )
  const x = coefPos.map((c) => gfPow(2, c - 255))

  for (const [index, xi] of x.entries()) {
    const xiInv = gfInverse(xi)
    let locPrime = 1

    for (const [j, xj] of x.entries()) {
      if (j !== index) locPrime = gfMul(locPrime, 1 ^ gfMul(xiInv, xj))
    }

    // `locPrime` is never zero: the positions are distinct.
    const y = gfMul(xi, polyEval(errEval, xiInv))
    message[errPos[index]] ^= gfMul(y, gfInverse(locPrime))
  }

  if (rsSyndromes(message, nsym).some((s) => s !== 0)) return
  return Uint8Array.from(message.slice(0, k))
}

// Frame

/**
 * @param {string} secret
 *   Secret.
 * @param {number} parity
 *   Parity bytes.
 * @returns {Uint8Array}
 *   Codeword.
 */
function buildFrame(secret, parity) {
  if (
    !Number.isInteger(parity) ||
    parity < 0 ||
    parity > maxParity ||
    parity % 2 !== 0
  ) {
    throw new Error(
      'Unexpected `parity` ' +
        parity +
        ', expected an even integer from 0 to ' +
        maxParity
    )
  }

  let format = formatText
  let payload = new TextEncoder().encode(secret)

  if (uuidLower.test(secret) || uuidUpper.test(secret)) {
    format = uuidLower.test(secret) ? formatUuidLower : formatUuidUpper
    const pairs = /** @type {RegExpMatchArray} */ (
      secret.replaceAll('-', '').match(/../g)
    )
    payload = Uint8Array.from(pairs, function (hex) {
      return Number.parseInt(hex, 16)
    })
  }

  const max = 255 - frameOverhead - parity

  if (payload.length > max) {
    throw new Error(
      'Unexpected `text` for VSRMark v2, expected ' +
        max +
        ' UTF-8 bytes or fewer at parity ' +
        parity
    )
  }

  const data = new Uint8Array(payload.length + frameOverhead)
  data[0] = (format << 4) | (parity / 2)
  data[1] = payload.length
  data.set(payload, 2)
  const crc = crc32(data.subarray(0, 2 + payload.length))
  new DataView(data.buffer).setUint32(2 + payload.length, crc)
  return rsEncode(data, parity)
}

/**
 * @param {Uint8Array} codeword
 *   Codeword.
 * @param {number} header
 *   Expected header byte.
 * @param {number} length
 *   Expected payload length.
 * @param {number} parity
 *   Parity bytes.
 * @returns {string | undefined}
 *   Secret.
 */
function parseFrame(codeword, header, length, parity) {
  const data = rsDecode(codeword, parity)
  if (!data || data[0] !== header || data[1] !== length) return
  const end = 2 + length
  const stored = new DataView(data.buffer).getUint32(end)
  if (stored !== crc32(data.subarray(0, end))) return

  const payload = data.subarray(2, end)
  const format = header >> 4

  if (format === formatText) {
    try {
      return new TextDecoder('utf8', {fatal: true}).decode(payload)
    } catch {}

    return
  }

  if (length !== 16) return
  const hex = [...payload]
    .map(function (byte) {
      return byte.toString(16).padStart(2, '0')
    })
    .join('')
  const uuid = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-')
  return format === formatUuidUpper ? uuid.toUpperCase() : uuid
}

// Units

/**
 * @param {number | undefined} cp
 * @returns {boolean}
 */
function isVariationSelector(cp) {
  return variationSelectorToByte(cp) !== undefined
}

/**
 * @param {number | undefined} cp
 * @returns {number | undefined}
 */
function variationSelectorToByte(cp) {
  if (cp === undefined) return
  if (cp >= 0xfe_00 && cp <= 0xfe_0f) return cp - 0xfe_00
  if (cp >= 0xe_01_00 && cp <= 0xe_01_ef) return 16 + cp - 0xe_01_00
}

/**
 * @param {number} byte
 * @returns {number}
 */
function byteToVariationSelector(byte) {
  return byte < 16 ? 0xfe_00 + byte : 0xe_01_00 + byte - 16
}

/**
 * @param {string} value
 *   Text.
 * @returns {Array<Unit>}
 *   Units.
 */
function toUnits(value) {
  /** @type {Array<Unit>} */
  const units = []

  for (const character of value) {
    const cp = /** @type {number} */ (character.codePointAt(0))
    const last = units.at(-1)

    if (isVariationSelector(cp)) {
      // A second or orphan selector is dropped.
      if (last && last.vs === undefined) last.vs = cp
      continue
    }

    units.push({cp, vs: undefined})
  }

  return units
}

/**
 * @param {Array<Unit>} units
 * @returns {string}
 */
function fromUnits(units) {
  return units
    .map(function (unit) {
      return String.fromCodePoint(
        ...(unit.vs === undefined ? [unit.cp] : [unit.cp, unit.vs])
      )
    })
    .join('')
}

const whitespace = /\s/u
const letter = /\p{L}/u
// Never followed by a v1-style selector: whitespace, format characters, marks,
// and anything emoji.
const noSelectorBase =
  /[\s\p{Cf}\p{M}\p{Emoji_Modifier}\p{Extended_Pictographic}]/u

/**
 * @param {Unit | undefined} unit
 * @param {RegExp} test
 * @returns {boolean}
 */
function matches(unit, test) {
  return unit !== undefined && test.test(String.fromCodePoint(unit.cp))
}

// Emoji with both a text (FE0E) and an emoji (FE0F) presentation sequence: a
// conservative BMP subset meant to match `emoji-variation-sequences.txt`.
// Digits, `#` and `*` are left out: keycap bases without U+20E3 render
// inconsistently.
const emojiRanges = [
  [0xa9, 0xa9],
  [0xae, 0xae],
  [0x20_3c, 0x20_3c],
  [0x20_49, 0x20_49],
  [0x21_22, 0x21_22],
  [0x21_39, 0x21_39],
  [0x21_94, 0x21_99],
  [0x21_a9, 0x21_aa],
  [0x23_1a, 0x23_1b],
  [0x23_28, 0x23_28],
  [0x23_cf, 0x23_cf],
  [0x23_ed, 0x23_ef],
  [0x23_f1, 0x23_f2],
  [0x23_f8, 0x23_fa],
  [0x24_c2, 0x24_c2],
  [0x25_aa, 0x25_ab],
  [0x25_b6, 0x25_b6],
  [0x25_c0, 0x25_c0],
  [0x25_fb, 0x25_fe],
  [0x26_00, 0x26_04],
  [0x26_0e, 0x26_0e],
  [0x26_11, 0x26_11],
  [0x26_14, 0x26_15],
  [0x26_18, 0x26_18],
  [0x26_1d, 0x26_1d],
  [0x26_20, 0x26_20],
  [0x26_22, 0x26_23],
  [0x26_26, 0x26_26],
  [0x26_2a, 0x26_2a],
  [0x26_2e, 0x26_2f],
  [0x26_38, 0x26_3a],
  [0x26_40, 0x26_40],
  [0x26_42, 0x26_42],
  [0x26_48, 0x26_53],
  [0x26_5f, 0x26_60],
  [0x26_63, 0x26_63],
  [0x26_65, 0x26_66],
  [0x26_68, 0x26_68],
  [0x26_7b, 0x26_7b],
  [0x26_7e, 0x26_7f],
  [0x26_92, 0x26_97],
  [0x26_99, 0x26_99],
  [0x26_9b, 0x26_9c],
  [0x26_a0, 0x26_a1],
  [0x26_a7, 0x26_a7],
  [0x26_aa, 0x26_ab],
  [0x26_b0, 0x26_b1],
  [0x26_bd, 0x26_be],
  [0x26_c4, 0x26_c5],
  [0x26_c8, 0x26_c8],
  [0x26_cf, 0x26_cf],
  [0x26_d1, 0x26_d1],
  [0x26_d3, 0x26_d4],
  [0x26_e9, 0x26_ea],
  [0x26_f0, 0x26_f5],
  [0x26_f7, 0x26_fa],
  [0x26_fd, 0x26_fd],
  [0x27_02, 0x27_02],
  [0x27_08, 0x27_09],
  [0x27_0c, 0x27_0d],
  [0x27_0f, 0x27_0f],
  [0x27_12, 0x27_12],
  [0x27_14, 0x27_14],
  [0x27_16, 0x27_16],
  [0x27_1d, 0x27_1d],
  [0x27_21, 0x27_21],
  [0x27_33, 0x27_34],
  [0x27_44, 0x27_44],
  [0x27_47, 0x27_47],
  [0x27_53, 0x27_53],
  [0x27_57, 0x27_57],
  [0x27_63, 0x27_64],
  [0x27_a1, 0x27_a1],
  [0x29_34, 0x29_35],
  [0x2b_05, 0x2b_07],
  [0x2b_1b, 0x2b_1c],
  [0x2b_50, 0x2b_50],
  [0x2b_55, 0x2b_55],
  [0x30_30, 0x30_30],
  [0x30_3d, 0x30_3d],
  [0x32_97, 0x32_97],
  [0x32_99, 0x32_99]
]

/**
 * @param {number} cp
 * @returns {boolean}
 */
function isEmojiBase(cp) {
  return emojiRanges.some(function (range) {
    return cp >= range[0] && cp <= range[1]
  })
}

/**
 * @param {Unit | undefined} unit
 *   Unit after an emoji.
 * @returns {boolean}
 *   Whether changing the emoji’s selector would break a longer sequence.
 */
function continuesEmoji(unit) {
  if (!unit) return false
  return (
    unit.cp === 0x20_0d ||
    unit.cp === 0x20_e3 ||
    (unit.cp >= 0x1_f3_fb && unit.cp <= 0x1_f3_ff)
  )
}

const doubleQuotes = new Set([0x22, 0x20_1c, 0x20_1d])
const apostrophes = new Set([0x27, 0x20_19])
const dashes = new Set([0x2d, 0x20_13, 0x20_14])
// Word spaces by slot value, chosen to look like a normal space: U+00A0 has
// the same width, U+2005 is 1/4 em (within about half a pixel of a space at
// 16px in common fonts) and U+2004 is 1/3 em (about 1–1.5px wider).
// Only U+00A0 changes line breaking.
// A copy that turns U+00A0 into a plain space (as browsers do) flips only the
// low bit, and `spaceBits: 1` uses just the first two.
const spaceAlphabet = [0x20, 0xa0, 0x20_05, 0x20_04]
const wordSpaces = new Set(spaceAlphabet)

// Each channel lists its slots in text order. Whether something is a slot must
// not depend on what other channels write, so the decoder finds the slots the
// encoder wrote.

/**
 * @param {Array<Unit>} units
 * @returns {Array<Slot>}
 */
function punctuationSlots(units) {
  /** @type {Array<{index: number, slot: Slot}>} */
  const found = []
  /** @type {Array<number>} */
  const quotes = []

  for (const [index, unit] of units.entries()) {
    if (doubleQuotes.has(unit.cp)) quotes.push(index)
  }

  for (let k = 0; k + 1 < quotes.length; k += 2) {
    const open = units[quotes[k]]
    const close = units[quotes[k + 1]]
    found.push({
      index: quotes[k],
      slot: {
        read: () => (open.cp === 0x22 ? 0 : 1),
        write(value) {
          open.cp = value ? 0x20_1c : 0x22
          close.cp = value ? 0x20_1d : 0x22
        }
      }
    })
  }

  for (const [index, unit] of units.entries()) {
    const before = units[index - 1]
    const after = units[index + 1]

    if (
      apostrophes.has(unit.cp) &&
      matches(before, letter) &&
      matches(after, letter)
    ) {
      found.push({
        index,
        slot: {
          read: () => (unit.cp === 0x20_19 ? 1 : 0),
          write(value) {
            unit.cp = value ? 0x20_19 : 0x27
          }
        }
      })
    } else if (
      dashes.has(unit.cp) &&
      before !== undefined &&
      wordSpaces.has(before.cp) &&
      after !== undefined &&
      wordSpaces.has(after.cp)
    ) {
      found.push({
        index,
        slot: {
          read: () => (unit.cp === 0x20_14 ? 1 : 0),
          write(value) {
            unit.cp = value ? 0x20_14 : 0x20_13
          }
        }
      })
    }
  }

  return found
    .sort(function (a, b) {
      return a.index - b.index
    })
    .map(function (d) {
      return d.slot
    })
}

/**
 * @param {Array<Unit>} units
 * @returns {Array<Slot>}
 */
function spaceSlots(units) {
  /** @type {Array<Slot>} */
  const slots = []

  for (const [index, unit] of units.entries()) {
    const before = units[index - 1]
    const after = units[index + 1]

    if (
      wordSpaces.has(unit.cp) &&
      before !== undefined &&
      after !== undefined &&
      !matches(before, whitespace) &&
      !matches(after, whitespace)
    ) {
      slots.push({
        read: () => spaceAlphabet.indexOf(unit.cp),
        write(value) {
          unit.cp = spaceAlphabet[value]
        }
      })
    }
  }

  return slots
}

/**
 * @param {Array<Unit>} units
 * @returns {Array<Slot>}
 */
function emojiSlots(units) {
  /** @type {Array<Slot>} */
  const slots = []

  for (const [index, unit] of units.entries()) {
    if (isEmojiBase(unit.cp) && !continuesEmoji(units[index + 1])) {
      slots.push({
        read() {
          if (unit.vs === 0xfe_0f) return 1
          if (unit.vs === 0xfe_0e) return 0
        },
        write(value) {
          unit.vs = value ? 0xfe_0f : 0xfe_0e
        }
      })
    }
  }

  return slots
}

/**
 * @param {Array<Unit>} units
 * @returns {Array<Slot>}
 */
function selectorSlots(units) {
  /** @type {Array<Slot>} */
  const slots = []

  for (const unit of units) {
    if (!matches(unit, noSelectorBase)) {
      slots.push({
        read: () => variationSelectorToByte(unit.vs),
        write(value) {
          unit.vs = byteToVariationSelector(value)
        }
      })
    }
  }

  return slots
}

// Latin letters and the Cyrillic letters drawn the same in common fonts.
const homoglyphPairs = [
  [0x61, 0x4_30],
  [0x63, 0x4_41],
  [0x65, 0x4_35],
  [0x69, 0x4_56],
  [0x6a, 0x4_58],
  [0x6f, 0x4_3e],
  [0x70, 0x4_40],
  [0x73, 0x4_55],
  [0x78, 0x4_45],
  [0x79, 0x4_43],
  [0x41, 0x4_10],
  [0x42, 0x4_12],
  [0x43, 0x4_21],
  [0x45, 0x4_15],
  [0x48, 0x4_1d],
  [0x49, 0x4_06],
  [0x4a, 0x4_08],
  [0x4b, 0x4_1a],
  [0x4d, 0x4_1c],
  [0x4f, 0x4_1e],
  [0x50, 0x4_20],
  [0x53, 0x4_05],
  [0x54, 0x4_22],
  [0x58, 0x4_25]
]
/** @type {Map<number, number>} */
const latinToCyrillic = new Map()
/** @type {Map<number, number>} */
const cyrillicToLatin = new Map()

for (const [latin, cyrillic] of homoglyphPairs) {
  latinToCyrillic.set(latin, cyrillic)
  cyrillicToLatin.set(cyrillic, latin)
}

const latinScript = /\p{Script=Latin}/u
const combiningMark = /\p{M}/u
const wordCharacter = /[\p{L}\p{M}]/u
// Tokens that look like URLs, emails, paths, identifiers or numbers: copies of
// them must keep working, so they are never touched.
const technicalToken = /[\d#$%&*+/<=>@[\\\]^_`{|}~]|[.:]\p{L}/u

/**
 * @param {Array<Unit>} units
 * @returns {Array<Slot>}
 */
function homoglyphSlots(units) {
  /** @type {Array<Slot>} */
  const slots = []
  let start = 0

  while (start < units.length) {
    let end = start
    while (end < units.length && !matches(units[end], whitespace)) end++

    const token = String.fromCodePoint(
      ...units.slice(start, end).map(function (unit) {
        return unit.cp
      })
    )

    if (!technicalToken.test(token)) {
      let wordStart = start

      while (wordStart < end) {
        let wordEnd = wordStart
        while (wordEnd < end && matches(units[wordEnd], wordCharacter)) {
          wordEnd++
        }

        homoglyphWordSlots(units, wordStart, wordEnd, slots)
        wordStart = wordEnd + 1
      }
    }

    start = end + 1
  }

  return slots
}

/**
 * Add the slots of one word.
 *
 * A word qualifies when all its letters are Latin or Cyrillic look-alikes and
 * at least one Latin letter has no look-alike, so other scripts are left
 * alone and swaps never change which words qualify.
 *
 * @param {Array<Unit>} units
 * @param {number} start
 * @param {number} end
 * @param {Array<Slot>} slots
 * @returns {undefined}
 */
function homoglyphWordSlots(units, start, end, slots) {
  const word = units.slice(start, end)
  let anchored = false

  for (const unit of word) {
    if (combiningMark.test(String.fromCodePoint(unit.cp))) continue
    if (cyrillicToLatin.has(unit.cp)) continue
    if (!latinScript.test(String.fromCodePoint(unit.cp))) return
    if (!latinToCyrillic.has(unit.cp)) anchored = true
  }

  if (!anchored) return

  for (let index = start; index < end; index++) {
    const unit = units[index]

    // A mark after the letter would compose differently under normalization.
    if (
      (latinToCyrillic.has(unit.cp) || cyrillicToLatin.has(unit.cp)) &&
      !matches(units[index + 1], combiningMark)
    ) {
      const latin = cyrillicToLatin.get(unit.cp) ?? unit.cp

      slots.push({
        read: () => (cyrillicToLatin.has(unit.cp) ? 1 : 0),
        write(value) {
          unit.cp = value
            ? /** @type {number} */ (latinToCyrillic.get(latin))
            : latin
        }
      })
    }
  }
}

/** @type {Readonly<Record<Channel, (units: Array<Unit>) => Array<Slot>>>} */
const slotFinders = {
  emoji: emojiSlots,
  homoglyphs: homoglyphSlots,
  punctuation: punctuationSlots,
  selectors: selectorSlots,
  spaces: spaceSlots
}

// Bits

/**
 * @param {Array<number>} bits
 * @param {number} start
 * @returns {number}
 */
function readByte(bits, start) {
  let value = 0
  for (let index = 0; index < 8; index++) {
    value = (value << 1) | bits[start + index]
  }

  return value
}

/**
 * Majority-vote the full copies of an `size`-bit frame aligned with `start`
 * whose first 16 bits (the header) match the copy at `start`.
 *
 * @param {Array<number>} bits
 * @param {number} start
 * @param {number} size
 * @returns {Uint8Array}
 */
function voteFrame(bits, start, size) {
  /** @type {Array<number>} */
  const copies = []

  for (let copy = start % size; copy + size <= bits.length; copy += size) {
    if (
      readByte(bits, copy) === readByte(bits, start) &&
      readByte(bits, copy + 8) === readByte(bits, start + 8)
    ) {
      copies.push(copy)
    }
  }

  const out = new Uint8Array(size / 8)

  for (let bit = 0; bit < size; bit++) {
    let ones = 0
    for (const copy of copies) ones += bits[copy + bit]
    const value =
      ones * 2 === copies.length
        ? bits[start + bit]
        : Number(ones * 2 > copies.length)
    out[bit >> 3] |= value << (7 - (bit & 7))
  }

  return out
}

/**
 * @param {Array<number>} bits
 * @returns {string | undefined}
 */
function decodeBits(bits) {
  /** @type {Set<string>} */
  const tried = new Set()

  for (let start = 0; start + 16 <= bits.length; start++) {
    const header = readByte(bits, start)
    const format = header >> 4
    if (format < formatText || format > formatUuidUpper) continue
    const parity = (header & 0x0f) * 2
    const length = readByte(bits, start + 8)
    const size = (frameOverhead + length + parity) * 8
    const key = size + ':' + (start % size)
    if (size > 255 * 8 || start + size > bits.length || tried.has(key)) {
      continue
    }

    tried.add(key)
    const secret = parseFrame(
      voteFrame(bits, start, size),
      header,
      length,
      parity
    )
    if (secret !== undefined) return secret
  }
}

// API

/**
 * @param {Array<Unit>} units
 * @param {Channel} channel
 * @param {number} width
 *   Bits per slot.
 * @returns {Array<number>}
 */
function readChannel(units, channel, width) {
  /** @type {Array<number>} */
  const bits = []

  for (const slot of slotFinders[channel](units)) {
    const value = slot.read()
    if (value === undefined) continue
    for (let bit = width - 1; bit >= 0; bit--) bits.push((value >> bit) & 1)
  }

  return bits
}

/**
 * Hide `secret` in `segments`, treated as one carrier.
 *
 * Every requested channel with room for one frame gets it, repeated across all
 * its slots; other channels are left alone.
 * Old hidden selectors are removed (the author’s emoji presentation selectors
 * are kept).
 * Frozen segments are left out of the carrier and returned unchanged.
 *
 * @param {string} secret
 *   Secret.
 * @param {ReadonlyArray<Segment>} segments
 *   Carrier.
 * @param {Readonly<EncodeOptions> | null | undefined} [options]
 *   Configuration (optional).
 * @returns {Array<string>}
 *   New value of each segment.
 */
export function encodeSegments(secret, segments, options) {
  const settings = options || {}
  const spaceBits = settings.spaceBits ?? 2

  if (spaceBits !== 1 && spaceBits !== 2) {
    throw new Error(
      'Unexpected `spaceBits` ' + spaceBits + ', expected `1` or `2`'
    )
  }

  const frame = buildFrame(secret, settings.parity ?? defaultParity)
  /** @type {Array<number>} */
  const bits = []
  for (const byte of frame) {
    for (let bit = 7; bit >= 0; bit--) bits.push((byte >> bit) & 1)
  }

  const grouped = segments.map(function (segment) {
    return segment.frozen ? [] : toUnits(segment.value)
  })
  const units = grouped.flat()

  for (const unit of units) {
    const keep =
      (unit.vs === 0xfe_0e || unit.vs === 0xfe_0f) && isEmojiBase(unit.cp)
    if (!keep) unit.vs = undefined
  }

  for (const channel of settings.channels || defaultChannels) {
    const width = channel === 'spaces' ? spaceBits : bitsPerSlot[channel]
    const slots = slotFinders[channel](units)
    if (slots.length * width < bits.length) continue
    let index = 0

    for (const slot of slots) {
      let value = 0
      for (let bit = 0; bit < width; bit++) {
        value = (value << 1) | bits[index++ % bits.length]
      }

      slot.write(value)
    }
  }

  return grouped.map(function (units, index) {
    return segments[index].frozen ? segments[index].value : fromUnits(units)
  })
}

/**
 * The secret each channel yields on its own.
 *
 * @param {string} text
 *   Text.
 * @returns {Partial<Record<Channel, string>>}
 *   Secrets by channel.
 */
export function decodeChannels(text) {
  const units = toUnits(text)
  /** @type {Partial<Record<Channel, string>>} */
  const result = {}

  for (const channel of allChannels) {
    // Spaces may hold 2 bits per slot or 1 (`spaceBits`): try both.
    const widths = channel === 'spaces' ? [2, 1] : [bitsPerSlot[channel]]

    for (const width of widths) {
      const secret = decodeBits(readChannel(units, channel, width))

      if (secret !== undefined) {
        result[channel] = secret
        break
      }
    }
  }

  return result
}

/**
 * The hidden secret, from whichever channel survived.
 *
 * @param {string} text
 *   Text.
 * @returns {string | undefined}
 *   Secret.
 */
export function decode(text) {
  const found = decodeChannels(text)
  for (const channel of allChannels) {
    if (found[channel] !== undefined) return found[channel]
  }
}
