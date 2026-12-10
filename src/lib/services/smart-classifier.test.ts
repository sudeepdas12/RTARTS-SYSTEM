import { describe, it, expect } from "vitest";
import { smartClassify } from "./smart-classifier";

describe("Smart Shareholder Classification Engine (Ultra-Smart & Multi-Tier)", () => {
  describe("1. Natural Person (Public & Individuals)", () => {
    it('correctly classifies human names containing "kosh" when family lineage is present', () => {
      const rikosh = smartClassify({ full_name: "Rikosh Giri", father_name: "Himalaya Giri" });
      expect(rikosh.payee_classification).toBe("NATURAL_PERSON");
      expect(rikosh.payee_category).toBe("PUBLIC");
      expect(rikosh.tds_rate_dividend).toBe(0.05);
      expect(rikosh.tds_rate_debenture).toBe(0.06);

      const hikosh = smartClassify({ full_name: "Hikosh Giri", father_name: "Himalaya Giri" });
      expect(hikosh.payee_classification).toBe("NATURAL_PERSON");
      expect(hikosh.tds_rate_dividend).toBe(0.05);

      const kikosh = smartClassify({ full_name: "KIKOSH THAPA", father_name: "SANJU SINGH THAPA" });
      expect(kikosh.payee_classification).toBe("NATURAL_PERSON");

      const koshRaj = smartClassify({
        full_name: "KOSH RAJ ONTA",
        grandfather_name: "BHOJ RAJ ONTA",
      });
      expect(koshRaj.payee_classification).toBe("NATURAL_PERSON");

      const koshNath = smartClassify({
        full_name: "Kosh Nath Adhikari",
        citizenship_no: "105648411985",
      });
      expect(koshNath.payee_classification).toBe("NATURAL_PERSON");
    });

    it("correctly classifies minors with guardian details", () => {
      const minor = smartClassify({
        full_name: "Aayush Shrestha",
        guardian_name: "Suman Shrestha",
        guardian_relation: "Father",
      });
      expect(minor.payee_classification).toBe("NATURAL_PERSON");
      expect(minor.holder_type).toBe("Natural Person - Minor");
      expect(minor.tds_rate_dividend).toBe(0.05);
      expect(minor.tds_rate_debenture).toBe(0.06);
    });

    it("correctly classifies personal titles (Dr, Er, Prof, CA, Adv, Mr, Mrs)", () => {
      const dr = smartClassify({ full_name: "Dr. Ram Prasad Sharma" });
      expect(dr.payee_classification).toBe("NATURAL_PERSON");
      expect(dr.tds_rate_dividend).toBe(0.05);

      const er = smartClassify({ full_name: "Er. Krishna Karki" });
      expect(er.payee_classification).toBe("NATURAL_PERSON");

      const ca = smartClassify({ full_name: "CA. Binod Adhikari" });
      expect(ca.payee_classification).toBe("NATURAL_PERSON");
    });

    it("correctly classifies inline lineage phrases (s/o, d/o, w/o, minor)", () => {
      const so = smartClassify({ full_name: "Rikosh Giri s/o Himalaya Giri" });
      expect(so.payee_classification).toBe("NATURAL_PERSON");
      expect(so.tds_rate_dividend).toBe(0.05);

      const wo = smartClassify({ full_name: "Sunita Thapa w/o Rajesh Thapa" });
      expect(wo.payee_classification).toBe("NATURAL_PERSON");
    });

    it("correctly classifies joint human accounts", () => {
      const joint = smartClassify({ full_name: "Ram Bahadur Shrestha / Sita Kumari Shrestha" });
      expect(joint.payee_classification).toBe("NATURAL_PERSON");
      expect(joint.holder_type).toBe("Natural Person - Joint Holder");
      expect(joint.tds_rate_dividend).toBe(0.05);
    });

    it("correctly classifies based on human demographics (gender, marital status, occupation)", () => {
      const female = smartClassify({ full_name: "Anjali Sharma", gender: "FEMALE" });
      expect(female.payee_classification).toBe("NATURAL_PERSON");

      const student = smartClassify({ full_name: "Pradeep KC", occupation: "Student" });
      expect(student.payee_classification).toBe("NATURAL_PERSON");
    });

    it("correctly classifies standard Nepali surnames", () => {
      const santosh = smartClassify({ full_name: "Santosh Pokharel" });
      expect(santosh.payee_classification).toBe("NATURAL_PERSON");
      expect(santosh.tds_rate_dividend).toBe(0.05);
      expect(santosh.tds_rate_debenture).toBe(0.06);
    });
  });

  describe("2. Legal Person (Private Limited / Corporate Entities)", () => {
    it('strictly classifies PVT LTD companies with "Kosh" or "Lagani" as COMPANY_INSTITUTION', () => {
      const khimadevi = smartClassify({ full_name: "KHIMADEVI LAGANI KOSH PVT.LTD" });
      expect(khimadevi.payee_classification).toBe("COMPANY_INSTITUTION");
      expect(khimadevi.payee_category).toBe("INSTITUTION");
      expect(khimadevi.tds_rate_dividend).toBe(0.15);
      expect(khimadevi.tds_rate_debenture).toBe(0.15);

      const koshByawasthapan = smartClassify({ full_name: "KOSH BYAWASTHAPAN COMPANY" });
      expect(koshByawasthapan.payee_classification).toBe("COMPANY_INSTITUTION");
      expect(koshByawasthapan.tds_rate_debenture).toBe(0.15);

      const shubhaLagani = smartClassify({ full_name: "SHUBHA LAGANI PVT. LTD." });
      expect(shubhaLagani.payee_classification).toBe("COMPANY_INSTITUTION");
    });

    it("classifies banks, insurance, hydropower, cooperatives, and institutional organizations as COMPANY_INSTITUTION", () => {
      const bank = smartClassify({ full_name: "NABIL BANK LIMITED" });
      expect(bank.payee_classification).toBe("COMPANY_INSTITUTION");
      expect(bank.tds_rate_debenture).toBe(0.15);

      const hydro = smartClassify({ full_name: "CHILIME HYDROPOWER COMPANY LIMITED" });
      expect(hydro.payee_classification).toBe("COMPANY_INSTITUTION");

      const insurance = smartClassify({ full_name: "NECO INSURANCE LIMITED" });
      expect(insurance.payee_classification).toBe("COMPANY_INSTITUTION");

      const sahakari = smartClassify({
        full_name: "JANAKALYAN BACHAT TATHA RIN SAHAKARI SANSTHA LTD",
      });
      expect(sahakari.payee_classification).toBe("COMPANY_INSTITUTION");
    });

    it("classifies explicit BANK_FI or Bank metadata with 0% debenture TDS and 5% dividend TDS", () => {
      const bankFi = smartClassify({
        full_name: "NABIL BANK LIMITED",
        investor_type: "BANK_FI",
      });
      expect(bankFi.payee_classification).toBe("BANK_FI");
      expect(bankFi.payee_category).toBe("BANK_FI");
      expect(bankFi.tds_rate_debenture).toBe(0.0);
      expect(bankFi.tds_rate_dividend).toBe(0.05);

      const bfi = smartClassify({
        full_name: "GARIMA BIKAS BANK",
        payee_classification: "BANK_FI",
      });
      expect(bfi.payee_classification).toBe("BANK_FI");
      expect(bfi.tds_rate_debenture).toBe(0.0);
    });

    it("correctly identifies entities with missing father/grandfather names as requiring review when marked PUBLIC", () => {
      // "Global Vision" — no corporate suffix, no regulated-sector keyword, no lineage →
      // UNCLASSIFIED + REVIEW_REQUIRED. "VISION" is a personal given name in Nepal/India
      // and must NOT be treated as conclusive proof of an institution.
      const globalVision = smartClassify({
        full_name: "Global Vision",
        holder_type: "Public",
      });
      expect(globalVision.payee_classification).toBe("UNCLASSIFIED");
      expect(globalVision.classification_status).toBe("REVIEW_REQUIRED");

      // Standalone without metadata → same result
      const globalVisionRaw = smartClassify({ full_name: "Global Vision" });
      expect(globalVisionRaw.payee_classification).toBe("UNCLASSIFIED");
      expect(globalVisionRaw.classification_status).toBe("REVIEW_REQUIRED");
      // "sundaram" in Public quota has NO family lineage, NO citizenship -> UNCLASSIFIED with REVIEW_REQUIRED
      const sundaram = smartClassify({
        full_name: "sundaram",
        holder_type: "Public",
      });
      expect(sundaram.payee_classification).toBe("UNCLASSIFIED");
      expect(sundaram.classification_status).toBe("REVIEW_REQUIRED");

      // "Rajdevi" is ambiguous (could be municipality or female name) -> UNCLASSIFIED with REVIEW_REQUIRED
      const rajdevi = smartClassify({
        full_name: "Rajdevi",
        holder_type: "Public",
      });
      expect(rajdevi.payee_classification).toBe("UNCLASSIFIED");
      expect(rajdevi.classification_status).toBe("REVIEW_REQUIRED");

      // But real individuals with personal surnames or lineage stay NATURAL_PERSON
      const santosh = smartClassify({
        full_name: "Santosh Pokharel",
        holder_type: "Public",
      });
      expect(santosh.payee_classification).toBe("NATURAL_PERSON");
      expect(santosh.tds_rate_debenture).toBe(0.06);

      const ramPrasad = smartClassify({
        full_name: "Ram Prasad",
        father_name: "Hari Prasad",
        holder_type: "Public",
      });
      expect(ramPrasad.payee_classification).toBe("NATURAL_PERSON");
      expect(ramPrasad.tds_rate_debenture).toBe(0.06);
    });
  });

  describe("3. Tax Exempted Entities (SEBON Mutual Funds & Statutory Funds)", () => {
    it("classifies all SEBON Mutual Fund schemes as TAX_EXEMPT with 0% TDS", () => {
      const rbbFocus = smartClassify({ full_name: "RBB FOCUS 40" });
      expect(rbbFocus.payee_classification).toBe("TAX_EXEMPT");
      expect(rbbFocus.payee_category).toBe("MUTUAL_FUND");
      expect(rbbFocus.tds_rate_dividend).toBe(0.0);
      expect(rbbFocus.tds_rate_debenture).toBe(0.0);

      const mega = smartClassify({ full_name: "MEGA MUTUAL FUND -1" });
      expect(mega.payee_classification).toBe("TAX_EXEMPT");
      expect(mega.tds_rate_dividend).toBe(0.0);

      const niblSamriddhi = smartClassify({ full_name: "NIBL SAMRIDDHI FUND-II" });
      expect(niblSamriddhi.payee_classification).toBe("TAX_EXEMPT");
      expect(niblSamriddhi.tds_rate_dividend).toBe(0.0);

      const sanimaGrowth = smartClassify({ full_name: "SANIMA GROWTH FUND" });
      expect(sanimaGrowth.payee_classification).toBe("TAX_EXEMPT");

      const siddharthaSys = smartClassify({ full_name: "SIDDHARTHA SYSTEMATIC INVESTMENT SCHEME" });
      expect(siddharthaSys.payee_classification).toBe("TAX_EXEMPT");

      const himalayan8020 = smartClassify({ full_name: "HIMALAYAN 80-20" });
      expect(himalayan8020.payee_classification).toBe("TAX_EXEMPT");
      expect(himalayan8020.payee_category).toBe("MUTUAL_FUND");
      expect(himalayan8020.tds_rate_dividend).toBe(0.0);
      expect(himalayan8020.tds_rate_debenture).toBe(0.0);

      const himalayanColon = smartClassify({ full_name: "HIMALAYAN 80:20" });
      expect(himalayanColon.payee_classification).toBe("TAX_EXEMPT");
      expect(himalayanColon.tds_rate_debenture).toBe(0.0);

      const prabhuSelect = smartClassify({ full_name: "PRABHU SELECT FUND" });
      expect(prabhuSelect.payee_classification).toBe("TAX_EXEMPT");
      expect(prabhuSelect.tds_rate_debenture).toBe(0.0);

      const prabhuSmart = smartClassify({ full_name: "PRABHU SMART FUND" });
      expect(prabhuSmart.payee_classification).toBe("TAX_EXEMPT");
      expect(prabhuSmart.tds_rate_debenture).toBe(0.0);

      const sunriseBlue = smartClassify({ full_name: "SUNRISE BLUECHIP FUND" });
      expect(sunriseBlue.payee_classification).toBe("TAX_EXEMPT");

      const laxmiUnnati = smartClassify({ full_name: "LAXMI UNNATI KOSH" });
      expect(laxmiUnnati.payee_classification).toBe("TAX_EXEMPT");

      const kumariDhan = smartClassify({ full_name: "KUMARI DHANABRIDDHI YOJANA" });
      expect(kumariDhan.payee_classification).toBe("TAX_EXEMPT");

      const shubhaLaxmi = smartClassify({ full_name: "Shubha Laxmi Kosh" });
      expect(shubhaLaxmi.payee_classification).toBe("TAX_EXEMPT");
    });

    it("classifies statutory retirement and pension trusts as TAX_EXEMPT with 0% TDS", () => {
      const cit = smartClassify({ full_name: "NAGARIK LAGANI KOSH" });
      expect(cit.payee_classification).toBe("TAX_EXEMPT");
      expect(cit.tds_rate_dividend).toBe(0.0);
      expect(cit.tds_rate_debenture).toBe(0.0);

      const epf = smartClassify({ full_name: "KARMACHARI SANCHAYA KOSH" });
      expect(epf.payee_classification).toBe("TAX_EXEMPT");

      const ssf = smartClassify({ full_name: "SAMAJIK SURAKSHA KOSH" });
      expect(ssf.payee_classification).toBe("TAX_EXEMPT");

      const nblTrust = smartClassify({
        full_name: "NEPAL BANK KARMACHARI AWAKASH KOSH BYAWASTHAPAN TRUST",
      });
      // Bank staff trusts: exemption is a tax-advisor decision, so never auto-apply it silently.
      expect(nblTrust.classification_status).toBe("REVIEW_REQUIRED");
    });
  });

  describe("3c. Regression: misclassification found in review", () => {
    it("does not treat ordinary trading/company names as mutual funds", () => {
      expect(smartClassify({ full_name: "SUPER TRADERS" }).payee_classification).toBe(
        "COMPANY_INSTITUTION",
      );
      expect(smartClassify({ full_name: "ABC FOCUS PVT LTD" }).payee_classification).toBe(
        "COMPANY_INSTITUTION",
      );
      expect(smartClassify({ full_name: "SELECT" }).payee_classification).toBe("UNCLASSIFIED");
    });
    it("routes keyword/surname collisions to review instead of guessing a company", () => {
      for (const name of ["SITA CAPITAL THAPA", "RAM SARKAR"]) {
        const r = smartClassify({ full_name: name });
        expect(r.payee_classification).toBe("UNCLASSIFIED");
        expect(r.classification_status).toBe("REVIEW_REQUIRED");
      }
    });
    it("lets explicit Foreign / Mutual Fund metadata outrank name heuristics", () => {
      expect(
        smartClassify({ full_name: "GROWTH HOLDINGS", holder_type: "Mutual Fund" })
          .payee_classification,
      ).toBe("TAX_EXEMPT");
      const f = smartClassify({
        full_name: "RAM SHARMA",
        father_name: "HARI SHARMA",
        holder_type: "Foreign",
      });
      expect(f.holder_type).toBe("Foreign");
      expect(f.classification_status).toBe("REVIEW_REQUIRED"); // foreign individual vs entity
    });
    it("name-only exemptions outside the known funds need review; known funds do not", () => {
      expect(smartClassify({ full_name: "ANITA PENSION FUND" }).classification_status).toBe(
        "REVIEW_REQUIRED",
      );
      expect(smartClassify({ full_name: "NAGARIK LAGANI KOSH" }).classification_status).toBe(
        "AUTO_CLASSIFIED",
      );
    });
    it("never implies a tax rate for unclassified payees", () => {
      const r = smartClassify({ full_name: "JOHN DOE" });
      expect(r.tds_rate_dividend).toBeNull();
      expect(r.tds_rate_debenture).toBeNull();
    });
  });

  describe("3b. Regression: Nepali given names that share tokens with fund scheme names", () => {
    it('does NOT classify "YOJANA <surname>" as Mutual Fund (YOJANA is a common Nepali given name)', () => {
      // Five names from RMF1 Original that were incorrectly classified as MUTUAL_FUND
      const cases = [
        { full_name: "YOJANA ACHARYA", father_name: "LAXUMAN ACHARYA" },
        { full_name: "Yojana Shrestha", father_name: "Nrsingh Bahadur Shrestha" },
        { full_name: "Yojana Baral", father_name: "Bishnu Prasad Baral" },
        { full_name: "Yojana Subedi", father_name: "Kedarnath Subedi" },
      ];
      for (const input of cases) {
        const result = smartClassify(input);
        expect(result.payee_classification, `${input.full_name} should be NATURAL_PERSON`).toBe(
          "NATURAL_PERSON",
        );
        expect(result.payee_category, `${input.full_name} should be PUBLIC`).toBe("PUBLIC");
        expect(result.tds_rate_dividend, `${input.full_name} dividend TDS should be 5%`).toBe(0.05);
        expect(result.tds_rate_debenture, `${input.full_name} debenture TDS should be 6%`).toBe(
          0.06,
        );
      }
    });

    it('does NOT classify "LUK MAYA THAPA" as Mutual Fund (LUK is a Nepali given name fragment)', () => {
      const result = smartClassify({
        full_name: "LUK MAYA THAPA",
        father_name: "KESHOR BAHADUR THAPA",
      });
      expect(result.payee_classification).toBe("NATURAL_PERSON");
      expect(result.payee_category).toBe("PUBLIC");
      expect(result.tds_rate_dividend).toBe(0.05);
    });

    it("still classifies genuine mutual fund names correctly (NABIL BALANCED FUND-II, NIBL SAMRIDDHI FUND-II)", () => {
      const balanced = smartClassify({ full_name: "NABIL BALANCED FUND-II" });
      expect(balanced.payee_classification).toBe("TAX_EXEMPT");
      expect(balanced.payee_category).toBe("MUTUAL_FUND");
      expect(balanced.tds_rate_dividend).toBe(0.0);
      expect(balanced.tds_rate_debenture).toBe(0.0);

      const samriddhi = smartClassify({ full_name: "NIBL SAMRIDDHI FUND-II" });
      expect(samriddhi.payee_classification).toBe("TAX_EXEMPT");
      expect(samriddhi.tds_rate_dividend).toBe(0.0);
    });

    it("classifies CIT-Citizen Unit Scheme as TAX_EXEMPT (statutory fund via CIT match)", () => {
      const cit = smartClassify({ full_name: "CIT- Citizen Unit Scheme" });
      expect(cit.payee_classification).toBe("TAX_EXEMPT");
      expect(cit.tds_rate_dividend).toBe(0.0);
      expect(cit.tds_rate_debenture).toBe(0.0);
    });

    it('does NOT classify "RAM BAHADUR THAPA 50" as Mutual Fund / TAX_EXEMPT', () => {
      const personWith50 = smartClassify({
        full_name: "RAM BAHADUR THAPA 50",
        father_name: "KRISHNA BAHADUR THAPA",
      });
      expect(personWith50.payee_classification).toBe("NATURAL_PERSON");
      expect(personWith50.payee_category).toBe("PUBLIC");
      expect(personWith50.tds_rate_dividend).toBe(0.05);

      const genuineNmb50 = smartClassify({ full_name: "NMB 50" });
      expect(genuineNmb50.payee_classification).toBe("TAX_EXEMPT");
      expect(genuineNmb50.tds_rate_dividend).toBe(0.0);
    });
  });

  describe("4. Promoter & Local Segments", () => {
    it("classifies individual promoter correctly", () => {
      const prom = smartClassify({
        full_name: "Hari Prasad Sharma",
        father_name: "Krishna Prasad Sharma",
        lot_name: "PROMOTER LOT 1",
      });
      expect(prom.payee_classification).toBe("NATURAL_PERSON");
      expect(prom.payee_category).toBe("PROMOTER");
      expect(prom.payee_segment).toBe("PROMOTER");
      expect(prom.tds_rate_dividend).toBe(0.05);
      expect(prom.tds_rate_debenture).toBe(0.06);
    });

    it("classifies local resident correctly", () => {
      const local = smartClassify({
        full_name: "Pasang Tamang",
        father_name: "Dorje Tamang",
        lot_name: "LOCAL AFFECTED AREA",
      });
      expect(local.payee_classification).toBe("NATURAL_PERSON");
      expect(local.payee_category).toBe("LOCAL");
      expect(local.payee_segment).toBe("LOCAL");
      expect(local.tds_rate_dividend).toBe(0.05);
    });
  });

  describe("5. Database Classification Precedence (Tier 0)", () => {
    it("respects explicit database classification even when full name is present", () => {
      const dbCompany = smartClassify({
        full_name: "Ram Bahadur Shrestha",
        payee_classification: "COMPANY_INSTITUTION",
      });
      expect(dbCompany.payee_classification).toBe("COMPANY_INSTITUTION");
      expect(dbCompany.payee_category).toBe("INSTITUTION");
      expect(dbCompany.tds_rate_debenture).toBe(0.15);

      const dbTaxExempt = smartClassify({
        full_name: "Shrestha Enterprises",
        payee_classification: "TAX_EXEMPT",
      });
      expect(dbTaxExempt.payee_classification).toBe("TAX_EXEMPT");
      expect(dbTaxExempt.tds_rate_dividend).toBe(0.0);

      const dbPublicLegal = smartClassify({
        full_name: "Government Entity",
        payee_classification: "PUBLIC_LEGAL_PERSON",
      });
      expect(dbPublicLegal.payee_classification).toBe("PUBLIC_LEGAL_PERSON");
    });
  });

  describe("6. Edge Cases & Metadata Precedence", () => {
    it("handles PRIVATE PROMOTER without erroneously categorizing as institution", () => {
      const privatePromoter = smartClassify({
        full_name: "Bishnu Prasad",
        holder_type: "PRIVATE PROMOTER",
      });
      expect(privatePromoter.payee_classification).toBe("NATURAL_PERSON");
      expect(privatePromoter.payee_category).toBe("PROMOTER");
    });

    it("correctly classifies FOREIGN metadata", () => {
      const foreign = smartClassify({
        full_name: "John Doe",
        holder_type: "FOREIGN INVESTOR",
      });
      expect(foreign.payee_classification).toBe("COMPANY_INSTITUTION");
      expect(foreign.payee_category).toBe("FOREIGN");
    });
  });

  describe("7. Absence of Father/Guardian & Lineage Verification (Tier 8 Fallback Safety)", () => {
    it("flags ambiguous entities with no father, guardian, citizenship, or surname as UNCLASSIFIED", () => {
      // All three: no corporate suffix, no regulated-sector keyword, no lineage.
      // The absence of father/grandfather is the primary signal. Name keywords alone are unreliable
      // (VISION is a personal given name; SUNDARAM / RAJDEVI are personal names).
      const opaqueEntities = ["RAJDEVI", "Sundaram", "VALLEY", "Global Vision"];
      for (const name of opaqueEntities) {
        const res = smartClassify({ full_name: name });
        expect(res.payee_classification, `${name} must not be assumed NATURAL_PERSON`).toBe(
          "UNCLASSIFIED",
        );
        expect(res.payee_category, `${name} category must be UNKNOWN`).toBe("UNKNOWN");
        expect(res.holder_type, `${name} holder_type must be null`).toBeNull();
        expect(res.rule_matched).toContain("Unclassified");
      }
    });

    it("correctly classifies institutional entities with trade terms, brand names, and trusts", () => {
      const institutions = [
        { name: "R.N. Kharid Bikri", expectedMatched: "Kharid Bikri" },
        { name: "SANIMA RELIANCE", expectedMatched: "SANIMA RELIANCE" },
        { name: "PATHIVARA MATA", expectedMatched: "PATHIVARA MATA" },
        { name: "TECHNO INFRA AND INVESTMENT PVT LTD.", expectedMatched: "Corporate Registration" },
        { name: "SWASTIK INVESTMENT AND DEVELOPERS PVT.", expectedMatched: "Institutional" },
        { name: "DYNAMIC INVESTMENT AND DEVELOPERS PVT.", expectedMatched: "Institutional" },
        { name: "Garima Capital", expectedMatched: "Institutional" },
        { name: "JYOTI BIKASH BANK", expectedMatched: "Institutional" },
        { name: "SALPA BIKASH BANK LTD", expectedMatched: "Corporate Registration" },
      ];

      for (const inst of institutions) {
        const res = smartClassify({ full_name: inst.name });
        expect(res.payee_classification, `${inst.name} must be COMPANY_INSTITUTION`).toBe(
          "COMPANY_INSTITUTION",
        );
      }
    });

    it("still classifies natural persons correctly when father name is missing but surname or credentials exist", () => {
      const personWithSurname = smartClassify({ full_name: "Santosh Pokharel" });
      expect(personWithSurname.payee_classification).toBe("NATURAL_PERSON");
      expect(personWithSurname.payee_category).toBe("PUBLIC");

      const personWithCitizenship = smartClassify({
        full_name: "Sita Kumari",
        citizenship_no: "27-01-72-12345",
      });
      expect(personWithCitizenship.payee_classification).toBe("NATURAL_PERSON");
      expect(personWithCitizenship.payee_category).toBe("PUBLIC");

      const personWithTitle = smartClassify({ full_name: "Dr. Ram Prasad" });
      expect(personWithTitle.payee_classification).toBe("NATURAL_PERSON");
      expect(personWithTitle.payee_category).toBe("PUBLIC");
    });

    it("decodes Preeti-garbled names and detects Nepali middle-name & initial-surname individuals safely", () => {
      const snigdha = smartClassify({ full_name: "क्ल्क्ष्न्म्ज्ब् द्यज्ब्त्त्ब् ९ल्ब्।०" });
      expect(snigdha.payee_classification).toBe("NATURAL_PERSON");

      const mira = smartClassify({ full_name: "ःक्ष्च्ब् च्ब्न्ज्ग्द्यब्ल्क्ज्क्ष्" });
      expect(mira.payee_classification).toBe("NATURAL_PERSON");

      for (const person of [
        "TIKA BAHADUR SANJEL",
        "RAMESHOWAR PRASAD KOIRALA",
        "SHREEJANA K.C.",
        "PRABIN PATHAK",
      ]) {
        expect(smartClassify({ full_name: person }).payee_classification).toBe("NATURAL_PERSON");
      }

      for (const ambiguous of ["C TEN", "S.S BINAYAK", "SAMBRIDDHA", "B.O.K."]) {
        const res = smartClassify({ full_name: ambiguous });
        expect(res.payee_classification).toBe("UNCLASSIFIED");
        expect(res.classification_status).toBe("REVIEW_REQUIRED");
      }
    });
  });
});
