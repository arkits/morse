export interface MorseEntry {
  char: string;
  code: string;
  category: 'letter' | 'digit' | 'punctuation' | 'prosign';
  label?: string;
}

export const MORSE_ENTRIES: MorseEntry[] = [
  // Letters
  { char: 'A', code: '.-', category: 'letter' },
  { char: 'B', code: '-...', category: 'letter' },
  { char: 'C', code: '-.-.', category: 'letter' },
  { char: 'D', code: '-..', category: 'letter' },
  { char: 'E', code: '.', category: 'letter' },
  { char: 'F', code: '..-.', category: 'letter' },
  { char: 'G', code: '--.', category: 'letter' },
  { char: 'H', code: '....', category: 'letter' },
  { char: 'I', code: '..', category: 'letter' },
  { char: 'J', code: '.---', category: 'letter' },
  { char: 'K', code: '-.-', category: 'letter' },
  { char: 'L', code: '.-..', category: 'letter' },
  { char: 'M', code: '--', category: 'letter' },
  { char: 'N', code: '-.', category: 'letter' },
  { char: 'O', code: '---', category: 'letter' },
  { char: 'P', code: '.--.', category: 'letter' },
  { char: 'Q', code: '--.-', category: 'letter' },
  { char: 'R', code: '.-.', category: 'letter' },
  { char: 'S', code: '...', category: 'letter' },
  { char: 'T', code: '-', category: 'letter' },
  { char: 'U', code: '..-', category: 'letter' },
  { char: 'V', code: '...-', category: 'letter' },
  { char: 'W', code: '.--', category: 'letter' },
  { char: 'X', code: '-..-', category: 'letter' },
  { char: 'Y', code: '-.--', category: 'letter' },
  { char: 'Z', code: '--..', category: 'letter' },

  // Digits
  { char: '0', code: '-----', category: 'digit' },
  { char: '1', code: '.----', category: 'digit' },
  { char: '2', code: '..---', category: 'digit' },
  { char: '3', code: '...--', category: 'digit' },
  { char: '4', code: '....-', category: 'digit' },
  { char: '5', code: '.....', category: 'digit' },
  { char: '6', code: '-....', category: 'digit' },
  { char: '7', code: '--...', category: 'digit' },
  { char: '8', code: '---..', category: 'digit' },
  { char: '9', code: '----.', category: 'digit' },

  // Punctuation
  { char: '.', code: '.-.-.-', category: 'punctuation', label: 'Period' },
  { char: ',', code: '--..--', category: 'punctuation', label: 'Comma' },
  { char: '?', code: '..--..', category: 'punctuation', label: 'Question' },
  { char: "'", code: '.----.', category: 'punctuation', label: 'Apostrophe' },
  { char: '!', code: '-.-.--', category: 'punctuation', label: 'Exclamation' },
  { char: '/', code: '-..-.', category: 'punctuation', label: 'Slash' },
  { char: '(', code: '-.--.', category: 'punctuation', label: 'Open Paren' },
  { char: ')', code: '-.--.-', category: 'punctuation', label: 'Close Paren' },
  { char: '&', code: '.-...', category: 'punctuation', label: 'Ampersand' },
  { char: ':', code: '---...', category: 'punctuation', label: 'Colon' },
  { char: ';', code: '-.-.-.', category: 'punctuation', label: 'Semicolon' },
  { char: '=', code: '-...-', category: 'punctuation', label: 'Equals / BT' },
  { char: '+', code: '.-.-.', category: 'punctuation', label: 'Plus / AR' },
  { char: '-', code: '-....-', category: 'punctuation', label: 'Hyphen' },
  { char: '_', code: '..--.-', category: 'punctuation', label: 'Underscore' },
  { char: '"', code: '.-..-.', category: 'punctuation', label: 'Quote' },
  { char: '$', code: '...-..-', category: 'punctuation', label: 'Dollar' },
  { char: '@', code: '.--.-.', category: 'punctuation', label: 'At Sign' },

  // Common Prosigns (decode-priority for distinctive sequences)
  { char: 'SOS', code: '...---...', category: 'prosign', label: 'Distress' },
  { char: '<SK>', code: '...-.-', category: 'prosign', label: 'End of Contact' },
];

export const CHAR_TO_MORSE: Record<string, string> = {};
export const MORSE_TO_CHAR: Record<string, string> = {};

for (const entry of MORSE_ENTRIES) {
  if (entry.category !== 'prosign') {
    CHAR_TO_MORSE[entry.char] = entry.code;
  }
  if (!MORSE_TO_CHAR[entry.code]) {
    MORSE_TO_CHAR[entry.code] = entry.char;
  }
}

export interface MorseToken {
  index: number;
  char: string;
  code: string | null; // null for word space
  isSpace: boolean;
}

export interface ScheduledPulse {
  startMs: number;
  endMs: number;
  durationMs: number;
  tokenIndex: number;
  symbolIndex: number;
  symbol: '.' | '-';
  char: string;
}

export interface MorseTimeline {
  tokens: MorseToken[];
  pulses: ScheduledPulse[];
  totalDurationMs: number;
  unitMs: number;
  charGapUnitMs: number;
}

/**
 * Standard PARIS timing: 1 dot unit (ms) = 1200 / WPM.
 */
export function wpmToUnitMs(wpm: number): number {
  const clamped = Math.max(4, Math.min(60, wpm));
  return 1200 / clamped;
}

export function unitMsToWpm(unitMs: number): number {
  if (unitMs <= 0) return 0;
  return 1200 / unitMs;
}

export function textToMorseTokens(text: string): MorseToken[] {
  const normalized = text.toUpperCase().replace(/\s+/g, ' ').trim();
  const tokens: MorseToken[] = [];
  let idx = 0;

  for (const ch of normalized) {
    if (ch === ' ') {
      tokens.push({ index: idx++, char: ' ', code: null, isSpace: true });
      continue;
    }
    const code = CHAR_TO_MORSE[ch];
    if (code) {
      tokens.push({ index: idx++, char: ch, code, isSpace: false });
    }
  }
  return tokens;
}

export function textToMorseString(text: string): string {
  const tokens = textToMorseTokens(text);
  return tokens
    .map((t) => (t.isSpace ? '/' : t.code ?? ''))
    .join(' ')
    .replace(/\s+\/\s+/g, '  /  ');
}

export function decodeMorseSequence(code: string): string {
  if (!code) return '';
  return MORSE_TO_CHAR[code] ?? '';
}

export function formatMorseSymbols(code: string): string {
  return code.replace(/\./g, '·').replace(/-/g, '−');
}

/**
 * Builds an exact millisecond pulse schedule for transmitting text.
 * Supports optional Farnsworth timing (character speed >= effective speed).
 */
export function buildMorseTimeline(
  text: string,
  wpm: number,
  farnsworthWpm?: number,
): MorseTimeline {
  const tokens = textToMorseTokens(text);
  const unitMs = wpmToUnitMs(wpm);

  // Farnsworth stretches inter-character and inter-word gaps while keeping
  // intra-character dots/dashes crisp at `wpm`.
  let charGapUnitMs = unitMs;
  if (farnsworthWpm && farnsworthWpm < wpm) {
    const clampedF = Math.max(4, farnsworthWpm);
    // ARRL standard Farnsworth formula: ta = (60 / fwpm - 37.2 / wpm) / 19
    const taSec = (60 / clampedF - 37.2 / wpm) / 19;
    charGapUnitMs = Math.max(unitMs, taSec * 1000);
  }

  const pulses: ScheduledPulse[] = [];
  let cursorMs = 0;

  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    if (token.isSpace) {
      // Previous non-space char already added 3 * charGapUnitMs; word gap is 7 total => add 4 more.
      cursorMs += 4 * charGapUnitMs;
      continue;
    }

    const code = token.code ?? '';
    for (let s = 0; s < code.length; s++) {
      const symbol = code[s] as '.' | '-';
      const dur = symbol === '.' ? unitMs : 3 * unitMs;
      pulses.push({
        startMs: cursorMs,
        endMs: cursorMs + dur,
        durationMs: dur,
        tokenIndex: token.index,
        symbolIndex: s,
        symbol,
        char: token.char,
      });
      cursorMs += dur;
      if (s < code.length - 1) {
        cursorMs += unitMs; // intra-character gap = 1 dot
      }
    }

    // Add inter-character gap unless this is the final token
    if (t < tokens.length - 1) {
      cursorMs += 3 * charGapUnitMs;
    }
  }

  return {
    tokens,
    pulses,
    totalDurationMs: cursorMs,
    unitMs,
    charGapUnitMs,
  };
}
