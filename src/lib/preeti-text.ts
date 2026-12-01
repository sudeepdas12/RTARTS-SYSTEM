/*
 * Preeti-to-Unicode mapping and ordering rules adapted from
 * https://github.com/iammanoj807/nepali-unicode-tools (MIT License).
 * See licenses/preeti-converter.MIT for the license text.
 */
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

const MATRA = "ािीुूृेैोौ";
const MODS = "ंँः";
const CONS = "[\\u0915-\\u0939\\u0958-\\u095F]";
const CLIENT_TEXT_FIELDS = new Set([
  "name",
  "full_name",
  "shareholder_name",
  "holder_name",
  "unit_holder_name",
  "debenture_holder",
  "investor_name",
  "account_holder",
  "applicant_name",
  "father",
  "father_name",
  "father_s_name",
  "grandfather_name",
  "grand_father_name",
  "grandfather_s_name",
  "grand_father_s_name",
  "occupation",
  "profession",
  "occupation_profession",
  "designation",
  "address",
  "full_address",
  "permanent_address",
  "location",
  "province",
  "district",
  "municipality",
  "local_body",
  "gender",
  "sex",
  "m_f",
  "bank",
  "bank_name",
  "name_of_bank",
  "bank_financial_institution",
  "bank_title",
  "bank_branch",
  "branch",
  "branch_name",
  "branch_title",
]);

export function preetiToUnicode(input: string): string {
  let result = "";
  for (const character of input) {
    result += PREETI_MAP[character] ?? character;
  }

  result = result.replace(
    new RegExp(`(त्र|त्त|उ|भ|प)((?:[${MATRA}${MODS}]|्र|्)*)m`, "g"),
    (_match, base: string, middle: string) => {
      const replacements: Record<string, string> = {
        त्र: "क्र",
        त्त: "क्त",
        उ: "ऊ",
        भ: "झ",
        प: "फ",
      };
      return replacements[base] + middle;
    },
  );
  result = result.replace(/m/g, "");
  result = result.replace(/्ा/g, "");
  result = result.replace(new RegExp(`([${MATRA}${MODS}]+)(्${CONS})`, "g"), "$2$1");
  result = result.replace(/इ\{/g, "ई");
  result = result.replace(new RegExp(`ि((?:${CONS}्)*${CONS}(?:्र|्य)?)`, "g"), "$1ि");
  result = placeReph(result);
  result = result.replace(new RegExp(`([ंँ])([${MATRA}ः]+)`, "g"), "$2$1");

  return result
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

export function convertPreetiText(input: string): string {
  return input
    .split(/(\b(?:s\/o|d\/o|w\/o|c\/o)\b|\d+)/gi)
    .map((part) => (/^(?:s\/o|d\/o|w\/o|c\/o|\d+)$/i.test(part) ? part : preetiToUnicode(part)))
    .join("");
}

export function convertPreetiClientFields(row: Record<string, unknown>): Record<string, unknown> {
  const converted = { ...row };
  for (const [field, value] of Object.entries(converted)) {
    const normalizedField = field
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    if (CLIENT_TEXT_FIELDS.has(normalizedField) && typeof value === "string") {
      converted[field] = convertPreetiText(value);
    }
  }
  return converted;
}

function isConsonant(character: string | undefined): boolean {
  return character !== undefined && /[\u0915-\u0939\u0958-\u095F]/.test(character);
}

function placeReph(input: string): string {
  const characters = [...input];
  for (let index = 0; index < characters.length; index++) {
    if (characters[index] !== "{") continue;
    let consonantIndex = index - 1;
    while (
      consonantIndex >= 0 &&
      (MATRA.includes(characters[consonantIndex]) || MODS.includes(characters[consonantIndex]))
    ) {
      consonantIndex--;
    }

    if (consonantIndex < 0 || !isConsonant(characters[consonantIndex])) {
      characters[index] = "र्";
      continue;
    }

    let clusterStart = consonantIndex;
    while (
      clusterStart >= 2 &&
      characters[clusterStart - 1] === "्" &&
      isConsonant(characters[clusterStart - 2])
    ) {
      clusterStart -= 2;
    }
    characters.splice(index, 1);
    characters.splice(clusterStart, 0, "र", "्");
    index++;
  }
  return characters.join("");
}
