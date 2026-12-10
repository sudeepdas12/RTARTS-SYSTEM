import {
  containsDevanagari,
  formatNepaliDisplayText,
  isNepaliTextColumn,
  type NepaliDisplayEncoding,
} from "@/lib/nepali-display";

export interface PdfReportOptions {
  title: string;
  subtitle?: string;
  companyName?: string;
  companyAddress?: string;
  watermark?: "DRAFT" | "CONFIDENTIAL" | "FINAL" | null;
  generatedBy?: string;
  displayEncoding?: NepaliDisplayEncoding;
}

export interface PdfColumn {
  header: string;
  dataKey: string;
  width?: number;
}

function sanitizePdfText(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

let cachedDevanagariFontBase64: string | null = null;

async function loadDevanagariFontBase64(): Promise<string | null> {
  if (cachedDevanagariFontBase64) return cachedDevanagariFontBase64;
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch("/fonts/NotoSansDevanagari.ttf");
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    cachedDevanagariFontBase64 = btoa(binary);
    return cachedDevanagariFontBase64;
  } catch {
    return null;
  }
}

export const PdfGenerator = {
  /**
   * Generates a professional PDF report with header, footer, watermark, and data table.
   * Automatically embeds Noto Sans Devanagari when Unicode Nepali text is present.
   */
  async generate(
    options: PdfReportOptions,
    columns: PdfColumn[],
    data: Record<string, unknown>[],
  ): Promise<void> {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import("jspdf"),
      import("jspdf-autotable"),
    ]);
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const now = new Date();
    const encoding: NepaliDisplayEncoding = options.displayEncoding ?? "auto";

    const formatCell = (val: unknown, col: PdfColumn): string => {
      const text = sanitizePdfText(val);
      if (!text || encoding === "as_stored") return text;
      return isNepaliTextColumn(col.header, col.dataKey)
        ? formatNepaliDisplayText(text, encoding)
        : text;
    };

    const companyTitle = sanitizePdfText(options.companyName || "RTARTS System");
    const companyAddr = sanitizePdfText(options.companyAddress || "");
    const titleText = sanitizePdfText(options.title);
    const subtitleText = sanitizePdfText(options.subtitle || "");

    const formattedBody = data.map((row) =>
      columns.map((column) => formatCell(row[column.dataKey], column)),
    );

    const needsDevanagariFont =
      containsDevanagari(companyTitle) ||
      containsDevanagari(companyAddr) ||
      containsDevanagari(titleText) ||
      containsDevanagari(subtitleText) ||
      formattedBody.some((row) => row.some((cell) => containsDevanagari(cell)));

    let activeFont = "helvetica";
    if (needsDevanagariFont) {
      const fontBase64 = await loadDevanagariFontBase64();
      if (fontBase64) {
        doc.addFileToVFS("NotoSansDevanagari.ttf", fontBase64);
        doc.addFont("NotoSansDevanagari.ttf", "NotoSansDevanagari", "normal");
        doc.addFont("NotoSansDevanagari.ttf", "NotoSansDevanagari", "bold");
        activeFont = "NotoSansDevanagari";
      }
    }

    // ── Header ──────────────────────────────────────────────
    doc.setFillColor(15, 23, 42); // dark navy
    doc.rect(0, 0, pageWidth, 22, "F");

    doc.setTextColor(255, 255, 255);
    doc.setFont(activeFont, "bold");
    doc.setFontSize(14);
    doc.text(companyTitle, 14, 10);

    doc.setFont(activeFont, "normal");
    doc.setFontSize(8);
    doc.text(companyAddr, 14, 16);

    // Title on right
    doc.setFontSize(12);
    doc.setFont(activeFont, "bold");
    doc.text(titleText, pageWidth - 14, 10, { align: "right" });

    if (options.subtitle) {
      doc.setFontSize(9);
      doc.setFont(activeFont, "normal");
      doc.text(subtitleText, pageWidth - 14, 16, { align: "right" });
    }

    doc.setTextColor(0, 0, 0);

    // ── Generation info ──────────────────────────────────────
    doc.setFontSize(8);
    doc.setFont(activeFont, "normal");
    doc.setTextColor(100, 100, 100);
    doc.text(
      `Generated: ${now.toLocaleDateString()} ${now.toLocaleTimeString()}  |  By: ${sanitizePdfText(options.generatedBy || "System")}  |  Records: ${data.length}`,
      14,
      28,
    );
    doc.setTextColor(0, 0, 0);

    // ── Data Table ───────────────────────────────────────────
    autoTable(doc, {
      startY: 32,
      columns: columns.map((c) => ({ header: sanitizePdfText(c.header), dataKey: c.dataKey })),
      body: formattedBody,
      styles: {
        font: activeFont,
        fontSize: 7.5,
        cellPadding: 2,
      },
      headStyles: {
        font: activeFont,
        fillColor: [30, 64, 175],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 8,
      },
      alternateRowStyles: {
        fillColor: [241, 245, 249],
      },
      didDrawPage: (hookData) => {
        const pageCount = (doc as any).internal.getNumberOfPages();
        const currentPage = hookData.pageNumber;

        // ── Watermark ────────────────────────────────────────
        if (options.watermark) {
          doc.saveGraphicsState();
          doc.setGState(new (doc as any).GState({ opacity: 0.07 }));
          doc.setFontSize(60);
          doc.setFont("helvetica", "bold");
          doc.setTextColor(0, 0, 0);
          doc.text(options.watermark, pageWidth / 2, pageHeight / 2, {
            align: "center",
            angle: 45,
          });
          doc.restoreGraphicsState();
        }

        // ── Footer ───────────────────────────────────────────
        doc.setFillColor(241, 245, 249);
        doc.rect(0, pageHeight - 10, pageWidth, 10, "F");
        doc.setFont(activeFont, "normal");
        doc.setFontSize(7);
        doc.setTextColor(100, 100, 100);
        doc.text("RTARTS — Registrar to Shares & Transfer Agent System", 14, pageHeight - 4);
        doc.text(`Page ${currentPage} of ${pageCount}`, pageWidth - 14, pageHeight - 4, {
          align: "right",
        });
      },
    });

    // ── Save / Download ──────────────────────────────────────
    const safeTitle = options.title.replace(/\s+/g, "_").toLowerCase();
    doc.save(`${safeTitle}_${now.toISOString().split("T")[0]}.pdf`);
  },
};
