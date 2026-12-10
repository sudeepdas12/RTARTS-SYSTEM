import { describe, expect, it } from "vitest";
import {
  containsDevanagari,
  formatNepaliDisplayText,
  isNepaliTextColumn,
  type NepaliDisplayEncoding,
} from "./nepali-display";

describe("Smart non-destructive Nepali & legacy-font display formatting", () => {
  it("preserves plain English strings, brackets, apostrophes, emails, and IDs in default auto mode", () => {
    const englishSamples = [
      "Prabin Shrestha",
      "D'Souza & O'Connor Pvt. Ltd.",
      "Ram Bahadur Gurung [Verified]",
      "Account {pending}",
      "s/o Ram Bdr Shrestha",
      "Sita Devi K.C. (Pvt. Ltd.)",
      "client@example.com",
      "https://example.com/path?a=1",
      "1301060000012345",
      "0000000000010777",
      "",
    ];

    for (const sample of englishSamples) {
      expect(formatNepaliDisplayText(sample)).toBe(sample);
    }
    expect(formatNepaliDisplayText(null)).toBe("");
    expect(formatNepaliDisplayText(undefined)).toBe("");
  });

  it("never alters genuine Unicode Devanagari words or sentences", () => {
    const unicodeSamples = [
      "बद्री नाथ शर्मा",
      "नेपाल राष्ट्र बैंक",
      "Ram शर्मा",
      "काठमाडौँ महानगर",
      "प्रधानमन्त्री",
      "भक्तपुर",
      "मद्दत",
      "कमल",
      "जनक",
      "पवन",
      "घट्टेकुलो",
      "ईश्वर",
    ];

    const modes: NepaliDisplayEncoding[] = [
      "auto",
      "as_stored",
      "preeti",
      "pcs-nepali",
      "kantipur",
      "fontasy-himali",
      "sagarmatha",
    ];

    for (const mode of modes) {
      for (const sample of unicodeSamples) {
        expect(formatNepaliDisplayText(sample, mode)).toBe(sample);
      }
    }
  });

  it("auto-detects and renders legacy Preeti and PCS Nepali ASCII strings cleanly", () => {
    const legacyAutoCases: [string, string][] = [
      ["g]kfn", "नेपाल"],
      ["g]kfnL", "नेपाली"],
      ["d]/f gfd /fh x}", "मेरा नाम राज है"],
      ["xfd|f] b]z g]kfn xf] .", "हाम्रो देश नेपाल हो ।"],
      ["k|wfgdGqL", "प्रधानमन्त्री"],
      ["3§]s'nf]", "घट्टेकुलो"],
      ["7d]n", "ठमेल"],
      ["/fli^<o", "राष्ट्रिय"],
      ["ljz]if)f", "विशेषण"],
      ["ug{]", "गर्ने"],
      ["ug]{", "गर्ने"],
      ["O{Zj/", "ईश्वर"],
      ["k|mfO{", "फ्राई"],
      [":ofk|m'a]zL", "स्याफ्रुबेशी"],
      ["cfkm\\gf]", "आफ्नो"],
      ["kCof]", "पऱ्यो"],
      ["x]Yof]{", "हेर्थ्यो"],
      ["d@t", "मद्दत"],
      ["¥lif", "ऋषि"],
      ["s/o /fd", "s/o राम"],
      ["g]kfn client@example.com", "नेपाल client@example.com"],
    ];

    for (const [encoded, expected] of legacyAutoCases) {
      expect(formatNepaliDisplayText(encoded)).toBe(expected);
    }
  });

  it("recovers Preeti-garbled English shareholder names stored in legacy DB rows", () => {
    const recoveredCases: [string, string][] = [
      ["क्ल्क्ष्न्म्ज्ब् द्यज्ब्त्त्ब् ९ल्ब्।०", "SNIGDHA BHATTA (NA.)"],
      ["ःक्ष्च्ब् च्ब्न्ज्ग्द्यब्ल्क्ज्क्ष्", "MIRA RAGHUBANSHI"],
      ["एचबदष्ल क्जचभकतजब", "Prabin Shrestha"],
      ["ँ1 क्इँत्", "F1 SOFT"],
      ["द्य।इ।प्।", "B.O.K."],
      ["प्ब्त्ज्ब्ल्म्ग्", "KATHMANDU"],
    ];

    for (const [garbled, expected] of recoveredCases) {
      expect(formatNepaliDisplayText(garbled)).toBe(expected);
    }
  });

  it("repairs Preeti-digit and extended-glyph artifacts inside Nepali text while keeping real Nepali numerals", () => {
    const repairedCases: [string, string][] = [
      ["आत्माकृष्०ा श्रेष्७", "आत्माकृष्ण श्रेष्ठ"],
      ["s/o आत्माकृष्०ा श्रेष्७", "s/o आत्माकृष्ण श्रेष्ठ"],
      ["सूर्य नाराय०ा श्रेष्७", "सूर्य नारायण श्रेष्ठ"],
      ["पो.ब.नं. 568, का७मा८ौं", "पो.ब.नं. 568, काठमाडौं"],
      ["च 3ऽ787, नः३ल क्वा८ो, व८ा नं.17, का७मा०८ौ", "च 3-787, नःघल क्वाडो, वडा नं.17, काठमाण्डौ"],
      ["18ऽ310, ६ेéल ६ोल, का७मा०८ौ", "18-310, टेङल टोल, काठमाण्डौ"],
      [
        "३ 2।638।2, विनायक ६ोल, चावहिल, व८ा नं.7, का७मा८ौ",
        "घ 2.638.2, विनायक टोल, चावहिल, वडा नं.7, काठमाडौ",
      ],
      ["ख1।682, ि८ल्लीबजार, ३६ृेकुलो, का७मा८ौं ।", "ख1.682, डिल्लीबजार, घट्टेकुलो, काठमाडौं ।"],
      ["तिल बहादुर भ६ृराई", "तिल बहादुर भट्टराई"],
      ["ग७ृा३र", "गठ्ठाघर"],
      ["महावीर लाल क०ार्", "महावीर लाल कर्ण"],
      ["कोपु०८ोल, वा८र् नं. 1", "कोपुण्डोल, वार्ड नं. 1"],
      ["पू०ार् बहादुर श्रेष्७", "पूर्ण बहादुर श्रेष्ठ"],
      ["एअरपो६र्, का७मा०८ौ", "एअरपोर्ट, काठमाण्डौ"],
      ["उ४व प्रसाद ि३मिरे", "उद्धव प्रसाद घिमिरे"],
      ["७ुलोकान्५ा तामांग", "ठुलोकान्छा तामांग"],
      ["भगत लाल जोन्५ें", "भगत लाल जोन्छें"],
      ["युवराज जé रा०ा", "युवराज जङ राणा"],
      ["नयाñबजार, लालीगुñरास", "नयाँबजार, लालीगुँरास"],
      ["ग०ोश स्थान, विष्०ाु मन्दिर", "गणेश स्थान, विष्णु मन्दिर"],
      ["राषि्६्र्य वाणिज्य बैंक", "राष्ट्रिय वाणिज्य बैंक"],
      ["राष्६्र् बैंक", "राष्ट्र बैंक"],
      ["८०८ीराज भ०८ारी", "डण्डीराज भण्डारी"],
      ["नं.45,८०८ीबाबा", "नं.45,डण्डीबाबा"],
      ["ब्लक नं.555,३1", "ब्लक नं.555,घ1"],
      // Genuine Nepali numerals remain intact
      ["नेपाल २०८१", "नेपाल २०८१"],
      ["वडा नं. १५, काठमाडौँ", "वडा नं. १५, काठमाडौँ"],
      ["आ.व. २०७८/७९ को लाभांश", "आ.व. २०७८/७९ को लाभांश"],
      ["रु. ५,००० मात्र", "रु. ५,००० मात्र"],
      ["नं.१५ र नं.५००", "नं.१५ र नं.५००"],
    ];

    for (const [input, expected] of repairedCases) {
      expect(formatNepaliDisplayText(input)).toBe(expected);
    }
  });

  it("supports explicit as_stored, Preeti, PCS Nepali, Kantipur, Fontasy Himali, and Sagarmatha modes", () => {
    expect(formatNepaliDisplayText("g]kfn", "as_stored")).toBe("g]kfn");
    expect(formatNepaliDisplayText("s/o /fd 12345", "preeti")).toBe("s/o राम 12345");
    expect(formatNepaliDisplayText("g]kfn 123", "pcs-nepali")).toBe("नेपाल १२३");
    expect(formatNepaliDisplayText("1301060000012345", "pcs-nepali")).toBe("1301060000012345");
    expect(formatNepaliDisplayText("Xbo", "kantipur")).toBe("हृदय");
    expect(formatNepaliDisplayText("!fg", "fontasy-himali")).toBe("ज्ञान");
    expect(formatNepaliDisplayText("ufp¤", "fontasy-himali")).toBe("गाउँ");
    expect(formatNepaliDisplayText("g]kfn 123", "fontasy-himali")).toBe("नेपाल १२३");
    expect(formatNepaliDisplayText("Ån", "sagarmatha")).toBe("फल");
  });

  it("correctly detects Unicode Devanagari presence", () => {
    expect(containsDevanagari("नेपाल")).toBe(true);
    expect(containsDevanagari("Ram शर्मा")).toBe(true);
    expect(containsDevanagari("Prabin Shrestha")).toBe(false);
    expect(containsDevanagari("g]kfn")).toBe(false);
  });

  it("identifies human text columns vs identifiers and amounts safely", () => {
    expect(isNepaliTextColumn("Shareholder Name")).toBe(true);
    expect(isNepaliTextColumn("full_name")).toBe(true);
    expect(isNepaliTextColumn("Father's Name")).toBe(true);
    expect(isNepaliTextColumn("address")).toBe(true);
    expect(isNepaliTextColumn("Client Name", "full_name")).toBe(true);

    expect(isNepaliTextColumn("BOID")).toBe(false);
    expect(isNepaliTextColumn("Col 2", "boid")).toBe(false);
    expect(isNepaliTextColumn("bank_account_no")).toBe(false);
    expect(isNepaliTextColumn("pan_or_citizenship")).toBe(false);
    expect(isNepaliTextColumn("net_payable")).toBe(false);
    expect(isNepaliTextColumn("payment_status")).toBe(false);
  });
});
