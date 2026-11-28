// Turns what someone says into text, with the browser's own speech recognition (the Web
// Speech API). It's free and needs no key. Chrome and Edge send the sound to Google's
// speech service, and Safari to Apple's, so people turn it on themselves after reading that.
// Each person only ever transcribes their own microphone.

export type TranscribeLang = 'en-PH' | 'fil-PH' | 'en-US'

export const TRANSCRIBE_LANGS: {id: TranscribeLang; label: string}[] = [
  {id: 'en-PH', label: 'English (Philippines)'},
  {id: 'fil-PH', label: 'Filipino'},
  {id: 'en-US', label: 'English (US)'},
]

const LANG_KEY = 'kumpooni.transcribe.lang'

export function transcribeLang(): TranscribeLang {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (TRANSCRIBE_LANGS.some(l => l.id === saved)) return saved as TranscribeLang
  } catch {
    // Private mode.
  }
  return 'en-PH'
}

export function setTranscribeLang(lang: TranscribeLang) {
  try {
    localStorage.setItem(LANG_KEY, lang)
  } catch {
    // Private mode. The choice lasts for this visit.
  }
}

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: {resultIndex: number; results: ArrayLike<{isFinal: boolean; 0: {transcript: string}}>}) => void) | null
  onerror: ((e: {error: string}) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

function recognitionClass(): (new () => Recognition) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition}
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** True when this browser can turn speech into text. Firefox can't. */
export const canTranscribe = () => !!recognitionClass()

export type Transcriber = {
  stop: () => void
  /** Everything heard so far, as one text. */
  text: () => string
}

/**
 * Listens to the microphone until stop(). Calls onLine with each finished sentence.
 * Browsers stop listening after a pause, so this starts again by itself.
 * onBlocked is called if the microphone or the speech service isn't allowed.
 */
export function startTranscriber(opts: {
  lang: TranscribeLang
  onLine?: (text: string) => void
  onBlocked?: (reason: string) => void
}): Transcriber | null {
  const Ctor = recognitionClass()
  if (!Ctor) return null
  const lines: string[] = []
  let stopped = false
  let failures = 0
  let current: Recognition | null = null

  const begin = () => {
    if (stopped) return
    const r = new Ctor()
    current = r
    r.lang = opts.lang
    r.continuous = true
    r.interimResults = false
    r.onresult = e => {
      failures = 0
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]
        const said = result?.isFinal ? result[0]?.transcript?.trim() : ''
        if (said) {
          lines.push(said)
          opts.onLine?.(said)
        }
      }
    }
    r.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        stopped = true
        opts.onBlocked?.(e.error)
      }
    }
    r.onend = () => {
      if (stopped) return
      // Start again after the pause. Give up after many quick failures in a row.
      failures++
      if (failures > 20) {
        stopped = true
        opts.onBlocked?.('stopped')
        return
      }
      window.setTimeout(begin, failures > 3 ? 1000 : 150)
    }
    try {
      r.start()
    } catch {
      window.setTimeout(begin, 500)
    }
  }
  begin()

  return {
    stop: () => {
      stopped = true
      try {
        current?.stop()
      } catch {
        // Already stopped.
      }
    },
    text: () => lines.join(' '),
  }
}
