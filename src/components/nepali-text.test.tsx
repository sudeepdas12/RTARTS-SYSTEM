import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { NepaliText } from "./nepali-text";

describe("<NepaliText /> smart automatic rendering", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("automatically renders readable text for English, Unicode Nepali, legacy fonts, and garbled Preeti English", () => {
    render(
      <div>
        <NepaliText text="Prabin Shrestha" />
        <NepaliText text="बद्री नाथ शर्मा" />
        <NepaliText text="g]kfn" />
        <NepaliText text="/fli^<o" />
        <NepaliText text="क्ल्क्ष्न्म्ज्ब् द्यज्ब्त्त्ब् ९ल्ब्।०" />
        <NepaliText text="आत्माकृष्०ा श्रेष्७" />
      </div>,
    );

    const englishEl = screen.getByText("Prabin Shrestha");
    expect(englishEl.getAttribute("lang")).toBeNull();

    const unicodeEl = screen.getByText("बद्री नाथ शर्मा");
    expect(unicodeEl.getAttribute("lang")).toBe("ne");

    const preetiEl = screen.getByText("नेपाल");
    expect(preetiEl.getAttribute("lang")).toBe("ne");
    expect(preetiEl.getAttribute("title")).toBe("नेपाल (Stored: g]kfn)");

    const pcsEl = screen.getByText("राष्ट्रिय");
    expect(pcsEl.getAttribute("lang")).toBe("ne");
    expect(pcsEl.getAttribute("title")).toBe("राष्ट्रिय (Stored: /fli^<o)");

    const recoveredEl = screen.getByText("SNIGDHA BHATTA (NA.)");
    expect(recoveredEl.getAttribute("lang")).toBeNull();
    expect(recoveredEl.getAttribute("title")).toBe(
      "SNIGDHA BHATTA (NA.) (Stored: क्ल्क्ष्न्म्ज्ब् द्यज्ब्त्त्ब् ९ल्ब्।०)",
    );

    const repairedEl = screen.getByText("आत्माकृष्ण श्रेष्ठ");
    expect(repairedEl.getAttribute("lang")).toBe("ne");
    expect(repairedEl.getAttribute("title")).toBe("आत्माकृष्ण श्रेष्ठ (Stored: आत्माकृष्०ा श्रेष्७)");
  });
});
