import { describe, expect, it } from "vitest";
import { convertPreetiClientFields, convertPreetiText, preetiToUnicode } from "./preeti-text";

describe("Preeti text conversion", () => {
  it("converts standard Preeti text and reorders its vowel signs", () => {
    expect(preetiToUnicode("g]kfn")).toBe("नेपाल");
    expect(preetiToUnicode("d]/f gfd /fh x}")).toBe("मेरा नाम राज है");
  });

  it("preserves relationship prefixes and numeric identifiers", () => {
    expect(convertPreetiText("s/o /fd 12345")).toBe("s/o राम 12345");
  });

  it("leaves existing Unicode Nepali text unchanged", () => {
    expect(convertPreetiText("बद्री नाथ शर्मा")).toBe("बद्री नाथ शर्मा");
  });

  it("converts client text fields without changing identifiers or contact details", () => {
    const row = {
      "Shareholder Name": "g]kfn",
      "Father's Name": "d]/f",
      ADDRESS: "g]kfn",
      BOID: "1234567890123456",
      PHONE: "9800000000",
      EMAIL: "client@example.com",
    };

    expect(convertPreetiClientFields(row)).toEqual({
      "Shareholder Name": "नेपाल",
      "Father's Name": "मेरा",
      ADDRESS: "नेपाल",
      BOID: "1234567890123456",
      PHONE: "9800000000",
      EMAIL: "client@example.com",
    });
  });
});
