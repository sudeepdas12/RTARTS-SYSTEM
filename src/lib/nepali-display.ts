/**
 * Non-destructive smart Nepali & legacy-font display helper.
 *
 * Automatically detects and formats text for screen, Excel export, print, and
 * PDF output without ever modifying stored database records:
 * 1. Genuine Unicode Nepali (Devanagari) -> preserved as-is.
 * 2. Preeti-garbled English saved in Unicode Devanagari (e.g. `NECO` legacy
 *    import artifacts) -> cleanly recovered back to readable English.
 * 3. Legacy ASCII font encodings (Preeti, PCS Nepali, Kantipur, Fontasy
 *    Himali, Sagarmatha) -> automatically detected and rendered as Unicode Nepali.
 * 4. Plain English text, emails, numbers, and IDs -> preserved as-is.
 */

export type NepaliDisplayEncoding =
  "auto" | "as_stored" | "preeti" | "pcs-nepali" | "kantipur" | "fontasy-himali" | "sagarmatha";

/** Shared Preeti-family character table (ascii -> Devanagari Unicode). */
const PREETI_MAP: Record<string, string> = {
  a: "ब",
  b: "द",
  c: "अ",
  d: "म",
  e: "भ",
  f: "ा",
  g: "न",
  h: "ज",
  i: "ष्",
  j: "व",
  k: "प",
  l: "ि",
  m: "m",
  n: "ल",
  o: "य",
  p: "उ",
  q: "त्र",
  r: "च",
  s: "क",
  t: "त",
  u: "ग",
  v: "ख",
  w: "ध",
  x: "ह",
  y: "थ",
  z: "श",

  A: "ब्",
  B: "द्य",
  C: "ऋ",
  D: "म्",
  E: "भ्",
  F: "ँ",
  G: "न्",
  H: "ज्",
  I: "क्ष्",
  J: "व्",
  K: "प्",
  L: "ी",
  M: "ः",
  N: "ल्",
  O: "इ",
  P: "ए",
  Q: "त्त",
  R: "च्",
  S: "क्",
  T: "त्",
  U: "ग्",
  V: "ख्",
  W: "ध्",
  X: "ह्",
  Y: "थ्",
  Z: "श्",

  "1": "ज्ञ",
  "2": "द्द",
  "3": "घ",
  "4": "द्ध",
  "5": "छ",
  "6": "ट",
  "7": "ठ",
  "8": "ड",
  "9": "ढ",
  "0": "ण्",

  "!": "१",
  "@": "२",
  "#": "३",
  $: "४",
  "%": "५",
  "^": "६",
  "&": "७",
  "*": "८",
  "(": "९",
  ")": "०",

  "-": "(",
  _: ")",
  "+": "ं",
  "=": ".",
  "[": "ृ",
  "]": "े",
  "{": "{",
  "}": "ै",
  "\\": "्",
  "|": "्र",
  ";": "स",
  ":": "स्",
  "'": "ु",
  '"': "ू",
  ",": ",",
  "<": "?",
  ".": "।",
  ">": "श्र",
  "/": "र",
  "?": "रु",
  "`": "ञ",
  "~": "ञ्",

  "¥": "र्‍",
  "‘": "ॅ",
  "«": "्र",
  ª: "ङ",
  "¿": "रू",
  Í: "ङ्क",
  Ë: "ङ्ग",
  Î: "ङ्ख",
  "‹": "ङ्घ",
  "°": "ङ्ढ",
  "§": "ट्ट",
  "¶": "ठ्ठ",
  Ý: "ट्ठ",
  "•": "ड्ड",
  ç: "ॐ",
  å: "द्व",
  ß: "द्म",
  "›": "द्र",
  "¢": "द्घ",
  Å: "हृ",
  Ì: "न्न",
  ˆ: "फ्",
  "‰": "झ्",
  "´": "झ",
  "¤": "झ्",
  "„": "ध्र",
  Ø: "्य",
  Ù: ";",
  Ú: "’",
  Û: "!",
  Ü: "%",
  æ: "“",
  Æ: "”",
  "˜": "ऽ",
  "÷": "/",
  "×": "×",
  "±": "+",
  Ö: "=",
  "…": "‘",
  "£": "घ्",
  "¡": "ज्ञ्",
  "©": "र",
};

/**
 * PCS Nepali / Himalayan Times legacy ASCII character table
 * (uses digit keys for Nepali digits १-० and shifted symbols for ज्ञ, द्द, etc.).
 */
const PCS_NEPALI_MAP: Record<string, string> = {
  "~": "ङ",
  "!": "ज्ञ",
  "@": "द्द",
  "#": "घ",
  $: "द्ध",
  "%": "छ",
  "^": "ट",
  "&": "ठ",
  "*": "ड",
  "(": "ढ",
  ")": "ण्",
  _: ")",
  "+": "ं",
  "`": "ञ्",
  "1": "१",
  "2": "२",
  "3": "३",
  "4": "४",
  "5": "५",
  "6": "६",
  "7": "७",
  "8": "८",
  "9": "९",
  "0": "०",
  "-": "(",
  "=": ".",

  Q: "त्त",
  W: "ध्",
  E: "भ्",
  R: "च्",
  T: "त्",
  Y: "थ्",
  U: "ग्",
  I: "क्ष्",
  O: "इ",
  P: "ए",
  "}": "ै",
  "|": "्र",
  q: "त्र",
  w: "ध",
  e: "भ",
  r: "च",
  t: "त",
  y: "थ",
  u: "ग",
  i: "ष्",
  o: "य",
  p: "उ",
  "[": "ृ",
  "]": "े",
  "\\": "्",

  A: "ब्",
  S: "क्",
  D: "म्",
  F: "ा",
  G: "न्",
  H: "ज्",
  J: "व्",
  K: "प्",
  L: "ी",
  ":": "स्",
  '"': "ू",
  a: "ब",
  s: "क",
  d: "म",
  f: "ा",
  g: "न",
  h: "ज",
  j: "व",
  k: "प",
  l: "ि",
  ";": "स",
  "'": "ु",

  Z: "श्",
  X: "ह्",
  C: "ऱ्",
  V: "ख्",
  B: "द्य",
  N: "ल्",
  M: "ः",
  "<": "्र",
  ">": "श्र",
  "?": "रू",
  z: "श",
  x: "ह",
  c: "अ",
  v: "ख",
  b: "द",
  n: "ल",
  ",": ",",
  ".": "।",
  "/": "र",

  "¡": "ज्ञ्",
  "¢": "द्घ",
  "£": "घ्",
  "¤": "ँ",
  "¥": "ऋ",
  "§": "ट्ट",
  "©": "?",
  ª: "ञ",
  "®": "+",
  "°": "ङ्क",
  "´": "झ",
  "·": "ट्ठ",
  "¿": "रु",
  Æ: "”",
  Ò: "ू",
  Ô: "क्ष",
  Ø: "्य",
  Ù: "ह",
  ß: "द्म",
  å: "द्व",
  æ: "“",
  ç: "ॐ",
  é: "ङ्ग",
  í: "ष",
  ñ: "ङ",
  "÷": "/",
  ø: "य्",
  ú: "ू",
};

const KANTIPUR_MAP: Record<string, string> = {
  ...PREETI_MAP,
  X: "हृ",
};

const FONTASY_HIMALI_MAP: Record<string, string> = {
  ...PCS_NEPALI_MAP,
  X: "ह्",
  C: "ऋ",
};

const SAGARMATHA_MAP: Record<string, string> = {
  ...PREETI_MAP,
  Å: "फ",
};

const EXPLICIT_ENCODING_MAPS: Record<
  Exclude<NepaliDisplayEncoding, "auto" | "as_stored">,
  Record<string, string>
> = {
  preeti: PREETI_MAP,
  "pcs-nepali": PCS_NEPALI_MAP,
  kantipur: KANTIPUR_MAP,
  "fontasy-himali": FONTASY_HIMALI_MAP,
  sagarmatha: SAGARMATHA_MAP,
};

const MATRA = "ािीुूृेैोौ";
const MODS = "ंँः";
const CONS_CLASS = "[\\u0915-\\u0939\\u0958-\\u095F]";
const CONS_TEST_REGEX = /[\u0915-\u0939\u0958-\u095F]/;
const MATRA_MOD_HALANT_REGEX = new RegExp(`([${MATRA}${MODS}]+)(्${CONS_CLASS})`, "g");
const IKAR_REORDER_REGEX = new RegExp(`ि((?:${CONS_CLASS}्)*${CONS_CLASS}(?:्र|्य)?)`, "g");
const MOD_BEFORE_MATRA_REGEX = new RegExp(`([ंँ])([${MATRA}ः]+)`, "g");
const COMBINER_PREFIX_REGEX = new RegExp(`(त्र|त्त|उ|भ|प)((?:[${MATRA}${MODS}]|्र|्)*)m`, "g");
const COMBINER_REPLACEMENT: Record<string, string> = {
  त्र: "क्र",
  त्त: "क्त",
  उ: "ऊ",
  भ: "झ",
  प: "फ",
};

function placeReph(input: string): string {
  const chars = [...input];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "{") continue;
    let cIdx = i - 1;
    while (cIdx >= 0 && (MATRA.includes(chars[cIdx]) || MODS.includes(chars[cIdx]))) {
      cIdx--;
    }
    if (cIdx < 0 || !CONS_TEST_REGEX.test(chars[cIdx])) {
      chars[i] = "र्";
      continue;
    }
    let start = cIdx;
    while (start >= 2 && chars[start - 1] === "्" && CONS_TEST_REGEX.test(chars[start - 2])) {
      start -= 2;
    }
    chars.splice(i, 1);
    chars.splice(start, 0, "र", "्");
    i++;
  }
  return chars.join("");
}

function mapLegacyToUnicode(input: string, mapping: Record<string, string>): string {
  let result = "";
  for (const ch of input) {
    result += mapping[ch] ?? ch;
  }

  result = result.replace(
    COMBINER_PREFIX_REGEX,
    (_m, base: string, mid: string) => (COMBINER_REPLACEMENT[base] ?? base) + mid,
  );

  result = result
    .replace(/m/g, "")
    .replace(/्ा/g, "")
    .replace(MATRA_MOD_HALANT_REGEX, "$2$1")
    .replace(/इ\{/g, "ई")
    .replace(IKAR_REORDER_REGEX, "$1ि");

  result = placeReph(result);

  return result
    .replace(MOD_BEFORE_MATRA_REGEX, "$2$1")
    .replace(/ेा/g, "ो")
    .replace(/ैा/g, "ौ")
    .replace(/ाे/g, "ो")
    .replace(/ाै/g, "ौ")
    .replace(/अो/g, "ओ")
    .replace(/अौ/g, "औ")
    .replace(/अा/g, "आ")
    .replace(/एे/g, "ऐ")
    .replace(/([ािीुूृेैोौंँ])\1/g, "$1");
}

function convertSegmentWithMapping(
  str: string,
  mapping: Record<string, string>,
  preserveMultiDigitNumbers: boolean,
): string {
  const splitRegex = preserveMultiDigitNumbers
    ? /(\b(?:s\/o|d\/o|w\/o|c\/o)\b|[^\s@]+@[^\s@]+\.[^\s@]+|(?:(?<=^|\s))\d{2,}(?=$|\s))/gi
    : /(\b(?:s\/o|d\/o|w\/o|c\/o)\b|[^\s@]+@[^\s@]+\.[^\s@]+)/gi;
  const skipRegex = preserveMultiDigitNumbers
    ? /^(?:s\/o|d\/o|w\/o|c\/o|[^\s@]+@[^\s@]+\.[^\s@]+|\d{2,})$/i
    : /^(?:s\/o|d\/o|w\/o|c\/o|[^\s@]+@[^\s@]+\.[^\s@]+)$/i;

  return str
    .split(splitRegex)
    .map((part) => (skipRegex.test(part) ? part : mapLegacyToUnicode(part, mapping)))
    .join("");
}

/**
 * Inverse Preeti table ordered longest-match first so multi-char Devanagari
 * sequences (`त्त्`, `न्न्`, `झ्`, `झ`, `फ`, `ष`) recover before single glyphs.
 */
const EXPLICIT_INVERSE_PAIRS: [string, string][] = [
  ["त्त्", "TT"],
  ["न्न्", "GG"],
  ["झ्", "Em"],
  ["झ", "em"],
  ["फ", "km"],
  ["ष", "if"],
];

const INVERSE_PREETI_PAIRS: [string, string][] = [
  ...EXPLICIT_INVERSE_PAIRS,
  ...Object.entries(PREETI_MAP)
    .filter(([k]) => !["m", "©", "¤", "‘", "«", "˜", "…", "×", "{", "‰", "´"].includes(k))
    .map(([k, v]): [string, string] => [v, k]),
].sort((a, b) => b[0].length - a[0].length);

const ENGLISH_ABBREVS = new Set([
  "KC",
  "GC",
  "BC",
  "DC",
  "BK",
  "BM",
  "MC",
  "MD",
  "PL",
  "PD",
  "BDR",
  "PVT",
  "LTD",
  "MR",
  "MRS",
  "MS",
  "DR",
  "ER",
  "JR",
  "SR",
  "CO",
  "NA",
  "ST",
  "RD",
  "ND",
  "TH",
  "INC",
  "LLC",
  "LLP",
  "KM",
  "NP",
  "SJB",
  "NMB",
  "RBB",
  "RKD",
  "BOK",
  "F1",
  "B",
  "O",
  "K",
  "P",
]);

function unpreetiDevanagari(str: string): string {
  const normalized = str
    .replace(/ीँ/g, "FL")
    .replace(
      /([\u0915-\u0939\u0958-\u095F]्)+[\u0915-\u0939\u0958-\u095F]ि/g,
      (m) => "ि" + m.slice(0, -1),
    )
    .replace(/([\u0915-\u0939\u0958-\u095F])ि्/g, "ि$1्");

  let out = "";
  let i = 0;
  while (i < normalized.length) {
    let matched = false;
    for (const [dev, asc] of INVERSE_PREETI_PAIRS) {
      if (normalized.startsWith(dev, i)) {
        out += asc;
        i += dev.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out += normalized[i];
      i++;
    }
  }
  return out.replace(/([A-Z]{2,})0([A-Z]{2,})/g, "$1O$2").trim();
}

function matchWordCasing(original: string, fixed: string): string {
  if (original === original.toUpperCase()) return fixed.toUpperCase();
  if (original === original.toLowerCase()) return fixed.toLowerCase();
  return fixed.charAt(0).toUpperCase() + fixed.slice(1).toLowerCase();
}

/** Restore lowercase 'm' stripped from specific English words by the legacy converter. */
function polishRecoveredEnglish(text: string): string {
  const simpleFixes: [RegExp, string][] = [
    [/\bkathandu\b/gi, "kathmandu"],
    [/\binvestents\b/gi, "investments"],
    [/\binvestent\b/gi, "investment"],
    [/\bcopanies\b/gi, "companies"],
    [/\bcopany\b/gi, "company"],
    [/\bdevelopents\b/gi, "developments"],
    [/\bdevelopent\b/gi, "development"],
    [/\bmanageent\b/gi, "management"],
    [/\bterathu\b/gi, "terhathum"],
    [/\blaxi\b/gi, "laxmi"],
    [/\bkuari\b/gi, "kumari"],
    [/\bkuar\b/gi, "kumar"],
  ];

  let out = text;
  for (const [pattern, replacement] of simpleFixes) {
    out = out.replace(pattern, (orig) => matchWordCasing(orig, replacement));
  }
  return out;
}

/**
 * Detect and recover English names/entities that were mistakenly stored as
 * Preeti-converted Unicode Devanagari (e.g., `क्ल्क्ष्न्म्ज्ब् द्यज्ब्त्त्ब् ९ल्ब्।०` ->
 * `SNIGDHA BHATTA (NA.)`). Genuine Unicode Nepali strings return `null`.
 */
function recoverGarbledPreetiEnglish(str: string): string | null {
  const devChars = (str.match(/[\u0900-\u097F।]/g) || []).length;
  if (devChars === 0) return null;

  const decoded = unpreetiDevanagari(str);
  const withoutKnownAlnum = decoded.replace(/\bF1\b/g, "FOne");
  if (/[A-Za-z][0-9]|[0-9][A-Za-z]/.test(withoutKnownAlnum)) return null;

  const cleanRel = decoded.replace(/\b(?:s\/o|d\/o|w\/o|c\/o|n\/a)\b/gi, "so");
  if (/['"]/.test(cleanRel)) return null;

  for (const sw of cleanRel.match(/[A-Za-z]+\/[A-Za-z]+/g) || []) {
    const [a, b] = sw.split("/");
    if (!(a.length >= 2 && b.length >= 2 && /[AEIOUYaeiouy]/.test(a) && /[AEIOUYaeiouy]/.test(b))) {
      return null;
    }
  }

  if (!/^[A-Za-z0-9\s.,()&/'`"+-]+$/.test(decoded)) return null;

  const viramaRatio = (str.match(/्/g) || []).length / devChars;
  const words = decoded
    .split(/[\s.,()&/'`+-]+/)
    .filter((w) => /[A-Za-z]/.test(w) || ENGLISH_ABBREVS.has(w.toUpperCase()));
  if (words.length === 0) return null;

  const substantiveWords = words.filter((w) => {
    if (ENGLISH_ABBREVS.has(w.toUpperCase())) return false;
    if (w.length <= 1) return false;
    if (/^[A-Z]{2,3}$/.test(w) && !/[AEIOUY]/.test(w) && viramaRatio >= 0.25) {
      return false;
    }
    return true;
  });

  const hasTerminalVirama = /(?:^|\s|।)[^\s।]*्(?=$|\s|।)/.test(str);
  const isDottedInitials = /^(?:[A-Z]\.){2,}$/.test(decoded.trim());

  if (substantiveWords.length === 0) {
    if (viramaRatio < 0.25 && !hasTerminalVirama && !isDottedInitials) {
      return null;
    }
  } else {
    const longWords = substantiveWords.filter((w) => w.length >= 3);
    if (
      longWords.length > 0 &&
      longWords.filter((w) => /[AEIOUYaeiouy]/.test(w)).length / longWords.length < 0.8
    ) {
      return null;
    }
    if (
      substantiveWords.filter((w) => /[AEIOUYaeiouy]/.test(w)).length / substantiveWords.length <
      0.75
    ) {
      return null;
    }
  }

  const hasCorruptedArtifact =
    viramaRatio >= 0.12 ||
    hasTerminalVirama ||
    isDottedInitials ||
    /[\u0915-\u0939]ः[\u0915-\u0939]/.test(str) ||
    (str.match(/[ाुूृेैोौ]/g) || []).length === 0 ||
    /[बभदगचजतपन]्?[बभमयकत]/.test(str) ||
    /ष/.test(str) ||
    /ीँ|ँ[१-९1-9]/.test(str);

  if (!hasCorruptedArtifact) return null;

  return polishRecoveredEnglish(decoded.replace(/`/g, ""));
}

/**
 * Automatically detect whether a plain ASCII string uses a legacy Nepali font
 * (Preeti or PCS Nepali) and convert it, while leaving normal English intact.
 */
function smartAutoConvertAsciiLegacy(str: string): string {
  if (!str.trim()) return str;
  if (/^[\d\s.,+\-/():@#%&*]+$/.test(str)) return str;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str.trim()) || /^https?:\/\/\S+$/i.test(str.trim())) {
    return str;
  }

  // Exclude emails, URLs, benign English brackets, and apostrophes before inspecting font punctuation
  const stripped = str
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " ")
    .replace(/\[[A-Za-z0-9\s_-]+\]/g, " ")
    .replace(/\{[A-Za-z0-9\s_-]+\}/g, " ")
    .replace(/\b(?:[A-Z]'[A-Z][a-zA-Z]+|[A-Za-z]+'s)\b/g, " ");

  const hasExtendedNepaliGlyph = /[¿§¶Ý•çåß›¢ÅÌˆ‰´¤„ØÙÚÛÜæÆ˜÷±Ö£¡©ª«¥ñøíéúÒÔ]/.test(stripped);
  const hasBracketOrPipeInWord = /(?:[a-zA-Z0-9][\]}[|\\{^@`~+]|[\]}[\\|{^@`~][a-zA-Z0-9])/.test(
    stripped,
  );
  const hasNepaliSlashWord = /(?:^|\s)\/(?:fd|fh|fli|[a-zA-Z]{2,}[\]|}\\{fL'])/.test(stripped);
  const hasNepaliSemicolonQuoteWord = /(?:^|\s)[;':"][a-zA-Z]+|[a-z][;'"]$/.test(stripped);
  const hasParenLetter = /(?:^|\s)-[a-zA-Z]_(?=$|\s)|[a-zA-Z]\)[a-zA-Z]/.test(stripped);
  const hasStandaloneNepaliSymbol = /(?:^|\s)#\/[a-zA-Z+}]/.test(stripped);

  if (
    !hasExtendedNepaliGlyph &&
    !hasBracketOrPipeInWord &&
    !hasNepaliSlashWord &&
    !hasNepaliSemicolonQuoteWord &&
    !hasParenLetter &&
    !hasStandaloneNepaliSymbol
  ) {
    return str;
  }

  const isPcsNepali =
    /[a-zA-Z/\\\]}[]\^[a-zA-Z<]|\^[a-zA-Z<]/.test(str) ||
    /[a-zA-Z][)@][a-zA-Z]/.test(str) ||
    /[a-zA-Z0-9^]<[a-zA-Z]/.test(str) ||
    /#\/[a-zA-Z]/.test(str) ||
    /¤m|¥l|Co[f\]}]|P\][a-z]/.test(str) ||
    /[ñéíúÒÔ]/.test(str);

  return convertSegmentWithMapping(str, isPcsNepali ? PCS_NEPALI_MAP : PREETI_MAP, !isPcsNepali);
}

const PREETI_DIGIT_CONSONANT_MAP: Record<string, string> = {
  "१": "ज्ञ",
  "२": "द्द",
  "३": "घ",
  "४": "द्ध",
  "५": "छ",
  "६": "ट",
  "७": "ठ",
  "८": "ड",
  "९": "ढ",
  "०": "ण्",
};

const DEV_CONS = "[\\u0915-\\u0939\\u0958-\\u095F]";
const LEADING_IKAR_SHIFT_REGEX = new RegExp(
  `(^|[\\s,(/-]|(?<=[ा-ौ]))ि((?:${DEV_CONS}्)*${DEV_CONS}(?:्र|्य)?)`,
  "g",
);
const INTERNAL_IKAR_SHIFT_REGEX = new RegExp(`ि((?:्${DEV_CONS}){1,2})(?:्(?=य))?`, "g");
const TRAILING_REPH_SHIFT_REGEX = new RegExp(
  `(?<!्)(${DEV_CONS}(?:[ािीुूृेैोौंँ])*)(?<!्)र्(?=$|[\\s,.-])`,
  "g",
);

function repairCorruptedDevanagariToken(tok: string): string {
  // Preserve pure Devanagari numerals, dates, and fiscal years (e.g. "२०८१", "१५", "२०७८/७९")
  if (/^[०-९]+$/.test(tok)) return tok;
  // Require either Devanagari letters/marks OR mixed ASCII digits (e.g. house block "३1" -> "घ1")
  if (!/[\u0900-\u0963\u0970-\u097F0-9]/.test(tok)) return tok;
  // Preserve 3+ trailing Devanagari digits (e.g. unspaced year "नेपाल२०८१")
  if (/^[\u0900-\u0963\u0970-\u097F]+[०-९]{3,}$/.test(tok)) return tok;

  let fixed = tok;
  let changedDigits = false;

  if (/[०-९]/.test(fixed)) {
    changedDigits = true;
    fixed = fixed
      .replace(/६ृ/g, "ट्ट")
      .replace(/७ृ/g, "ठ्ठ")
      .replace(/०ो/g, "णे")
      .replace(/^रा०ा$/, "राणा")
      .replace(/०ा([िीुूृेैोौ]?[ंँः]?)/g, "ण$1")
      .replace(/[०-९]/g, (d) => PREETI_DIGIT_CONSONANT_MAP[d] ?? d);
  }

  if (!changedDigits) {
    return fixed;
  }

  // Normalize ordering glitches introduced while Preeti digits blocked earlier rules
  return fixed
    .replace(new RegExp(`(${DEV_CONS}्${DEV_CONS})्(?=$)`, "g"), "$1")
    .replace(INTERNAL_IKAR_SHIFT_REGEX, "$1ि")
    .replace(LEADING_IKAR_SHIFT_REGEX, "$1$2ि")
    .replace(TRAILING_REPH_SHIFT_REGEX, "र्$1");
}

/**
 * Repair partial/legacy Devanagari strings where Preeti digit-consonants (`०`-`९`),
 * extended glyphs (`é` -> `ङ`, `ñ` -> `ँ`), or address delimiters (`ऽ` -> `-`, `12।354` -> `12.354`)
 * leaked into Unicode Nepali text, while leaving genuine Nepali numerals intact.
 */
function repairCorruptedDevanagari(str: string): string {
  let out = str
    .replace(/(?<=[0-9०-९])।(?=[0-9०-९])/g, ".")
    .replace(/(?<=[0-9०-९.])ऽ|ऽ(?=[0-9०-९.])/g, "-")
    .replace(/é/g, "ङ")
    .replace(/ñ/g, "ँ");

  if (/[०-९éñ]/.test(str) || /(?:\dऽ|ऽ\d)/.test(str)) {
    out = out.replace(/ऽ/g, "-");
  }

  // Restore standalone house-block codes ("३ 2.638.2" -> "घ 2.638.2", "५ 2-189" -> "छ 2-189")
  out = out.replace(
    /(^|[\s,(/-])([३५])(?=\s*\d+(?:[.-]\d+|[-.]))/g,
    (_m, pre: string, d: string) => pre + (d === "३" ? "घ" : "छ"),
  );

  // Split around whitespace and numeric delimiters so tokens like "नं.१५" stay untouched
  return out
    .split(/(\s+|[.,;()[\]/|:-]+)/)
    .map((part) => (/[०-९]/.test(part) ? repairCorruptedDevanagariToken(part) : part))
    .join("");
}

/** Check whether a string already contains Unicode Devanagari characters. */
export function containsDevanagari(value: string | null | undefined): boolean {
  if (!value) return false;
  return /[\u0900-\u097F]/.test(value);
}

/**
 * Format text for non-destructive display, export, print, or PDF output.
 * Defaults to `"auto"` smart detection so English, Unicode Nepali, legacy
 * Preeti/PCS ASCII fonts, and Preeti-garbled English rows all render cleanly.
 */
export function formatNepaliDisplayText(
  value: string | number | null | undefined,
  encoding: NepaliDisplayEncoding = "auto",
): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (!str) return "";

  if (encoding === "as_stored") {
    return str;
  }

  if (encoding === "auto") {
    if (containsDevanagari(str)) {
      return recoverGarbledPreetiEnglish(str) ?? repairCorruptedDevanagari(str);
    }
    return smartAutoConvertAsciiLegacy(str);
  }

  // Explicit legacy mode: preserve existing Unicode Devanagari unless empty
  if (containsDevanagari(str)) {
    return str;
  }

  if (/^\d+$/.test(str.trim())) {
    return str;
  }

  const mapping = EXPLICIT_ENCODING_MAPS[encoding];
  const preserveNumbers = encoding !== "pcs-nepali" && encoding !== "fontasy-himali";

  return convertSegmentWithMapping(str, mapping, preserveNumbers);
}

const HUMAN_TEXT_COLUMN_KEYWORDS = [
  "name",
  "shareholder",
  "payee",
  "client",
  "father",
  "grandfather",
  "address",
  "province",
  "district",
  "municipality",
  "occupation",
  "bank",
  "branch",
  "nominee",
  "guardian",
  "remark",
  "note",
  "description",
  "particular",
  "title",
];

const IDENTIFIER_OR_METRIC_EXCLUSIONS = [
  "boid",
  "pan",
  "citizenship",
  "account_no",
  "account no",
  "bank_account",
  "status",
  "tax",
  "kitta",
  "amount",
  "payable",
  "dividend",
  "interest",
  "date",
  "code",
  "id",
  "phone",
  "mobile",
  "email",
  "type",
  "class",
];

/** Identify human-language columns vs numeric/code identifiers for auto-formatting. */
export function isNepaliTextColumn(columnKeyOrHeader: string, mappedField?: string): boolean {
  const candidates = [mappedField, columnKeyOrHeader]
    .map((v) => v?.trim().toLowerCase() ?? "")
    .filter(Boolean);
  if (candidates.length === 0) return false;

  for (const normalized of candidates) {
    if (
      IDENTIFIER_OR_METRIC_EXCLUSIONS.some(
        (excl) => normalized === excl || normalized.includes(excl),
      ) &&
      !normalized.includes("bank_name") &&
      !normalized.includes("bank name") &&
      !normalized.includes("bank_branch") &&
      !normalized.includes("bank branch")
    ) {
      return false;
    }
  }

  return candidates.some((normalized) =>
    HUMAN_TEXT_COLUMN_KEYWORDS.some((kw) => normalized.includes(kw)),
  );
}
