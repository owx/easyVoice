/**
 * Sentence → segment splitting for Edge TTS.
 *
 * Segments are cut at sentence punctuation first, then — only when a single sentence is
 * still longer than `targetLength` — at word boundaries, so a chunk never starts or ends
 * mid-word. Word breaking uses the ICU data built into Node (`Intl.Segmenter`); it replaced
 * `@node-rs/jieba`, an 11 MB native module whose only job here was `jieba.cut()`.
 */

const TARGET_LENGTH = 500

interface WordSegmenter {
  segment(input: string): Iterable<{ segment: string }>
}

function makeSegmenter(locale?: string): WordSegmenter | null {
  try {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (locale?: string, options?: { granularity: string }) => WordSegmenter
      }
    ).Segmenter
    return Segmenter ? new Segmenter(locale, { granularity: 'word' }) : null
  } catch {
    return null
  }
}

/** `zh` uses ICU's Chinese dictionary; the default locale handles the rest. */
const segmenters = { zh: makeSegmenter('zh'), default: makeSegmenter() }

const CJK_FALLBACK = /[\p{Script=Han}]|[\p{L}\p{N}]+|[^\p{L}\p{N}\s]+|\s+/gu

/** Word-ish units of `text`. Never throws; falls back to a coarse regex split. */
function cutWords(text: string): string[] {
  const segmenter = /[\u3400-\u9fff]/.test(text) ? segmenters.zh : segmenters.default
  if (segmenter) {
    try {
      const out: string[] = []
      for (const part of segmenter.segment(text)) {
        if (part.segment) out.push(part.segment)
      }
      if (out.length) return out
    } catch {
      // fall through to the regex split
    }
  }
  return text.match(CJK_FALLBACK) ?? [text]
}

export function splitText(text: string, targetLength = TARGET_LENGTH) {
  if (text.length < targetLength) return { length: 1, segments: [text] }
  const segments: string[] = []
  let currentSegment = ''
  let sentences = text.split(/([。！？.!?])/)

  for (let i = 0; i < sentences.length; i += 2) {
    const sentence = (sentences[i] || '') + (sentences[i + 1] || '')
    if (!sentence.trim()) continue

    if ((currentSegment + sentence).length <= targetLength) {
      currentSegment += sentence
    } else {
      if (currentSegment) {
        segments.push(currentSegment.trim())
      }
      currentSegment = sentence
    }
  }

  if (currentSegment) {
    segments.push(currentSegment.trim())
  }

  const finalSegments = []
  for (let segment of segments) {
    if (segment.length <= targetLength) {
      finalSegments.push(segment)
    } else {
      const words = cutWords(segment)
      let subSegment = ''
      for (let word of words) {
        if ((subSegment + word).length <= targetLength) {
          subSegment += word
        } else {
          if (subSegment) finalSegments.push(subSegment)
          subSegment = word
        }
      }
      if (subSegment) finalSegments.push(subSegment)
    }
  }

  return { length: finalSegments.length, segments: finalSegments }
}
