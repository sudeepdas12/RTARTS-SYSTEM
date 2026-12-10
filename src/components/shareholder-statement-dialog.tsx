import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Download, User, Building2, Printer, Search, Filter, RotateCcw } from "lucide-react";
import { ExcelExporter } from "@/lib/excel-exporter";
import { format } from "date-fns";
import { toast } from "sonner";
import { fmtNprWords } from "@/lib/nepal-currency";
import { adDateToBsString } from "@/lib/nepali-calendar";
import { formatNepaliDisplayText } from "@/lib/nepali-display";
import { NepaliText } from "@/components/nepali-text";

function escapeHtml(str: any): string {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

interface ShareholderStatementDialogProps {
  boid?: string | null;
  clientId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShareholderStatementDialog({
  boid,
  clientId,
  open,
  onOpenChange,
}: ShareholderStatementDialogProps) {
  const [selectedCompany, setSelectedCompany] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const isUuid = (val?: string | null) =>
    Boolean(
      val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim()),
    );

  const { data: clientInfo, isLoading: isClientLoading } = useQuery({
    queryKey: ["shareholder-info", boid, clientId],
    queryFn: async () => {
      if (!boid && !clientId) return null;
      const target = (clientId || boid || "").trim();
      const digits = target.replace(/[^0-9]/g, "");

      // 1. Direct UUID match (by client id)
      if (isUuid(target)) {
        const { data } = await supabase
          .from("clients")
          .select("*, company:companies(company_name, company_code)")
          .eq("id", target)
          .maybeSingle();
        if (data) return data;
      }

      // 2. Exact 16-digit numeric BOID match
      if (digits.length === 16) {
        const { data } = await supabase
          .from("clients")
          .select("*, company:companies(company_name, company_code)")
          .eq("boid", digits)
          .limit(1)
          .maybeSingle();
        if (data) return data;
      }

      // 3. Exact identifier match (boid, pan_or_citizenship, phone, bank_account_no, client_code)
      const { data: exactMatch } = await supabase
        .from("clients")
        .select("*, company:companies(company_name, company_code)")
        .or(
          `boid.eq.${target},pan_or_citizenship.eq.${target},phone.eq.${target},bank_account_no.eq.${target},client_code.eq.${target}`,
        )
        .limit(1)
        .maybeSingle();
      if (exactMatch) return exactMatch;

      // 4. Fuzzy / ilike match (full_name, pan_or_citizenship)
      const { data: fuzzyMatch } = await supabase
        .from("clients")
        .select("*, company:companies(company_name, company_code)")
        .or(`full_name.ilike.%${target}%,pan_or_citizenship.ilike.%${target}%`)
        .limit(1)
        .maybeSingle();

      return fuzzyMatch || null;
    },
    enabled: open && (!!boid || !!clientId),
  });

  const resolvedClientId = clientInfo?.id || clientId;
  const resolvedBoid = clientInfo?.boid || boid;

  const { data: statementRecords = [], isLoading: isStatementLoading } = useQuery({
    queryKey: [
      "shareholder-statement-ledger",
      resolvedClientId,
      resolvedBoid,
      clientInfo?.pan_or_citizenship,
    ],
    queryFn: async () => {
      if (!resolvedClientId && !resolvedBoid) return [];

      // Find all client records belonging to this BOID and/or PAN (across all companies)
      let clientIds = [resolvedClientId].filter(Boolean) as string[];
      const activeBoid =
        clientInfo?.boid ||
        (resolvedBoid && resolvedBoid.replace(/[^0-9]/g, "").length === 16
          ? resolvedBoid.replace(/[^0-9]/g, "")
          : null);
      if (activeBoid) {
        const digits = activeBoid.replace(/[^0-9]/g, "");
        const boidFilters = [`boid.eq.${activeBoid}`];
        if (digits.length === 16 && digits !== activeBoid) {
          boidFilters.push(`boid.eq.${digits}`);
        }
        const { data: sameBoidClients } = await (supabase as any)
          .from("clients")
          .select("id")
          .or(boidFilters.join(","));
        if (sameBoidClients?.length) {
          clientIds = Array.from(new Set([...clientIds, ...sameBoidClients.map((c: any) => c.id)]));
        }
      }

      if (clientInfo?.pan_or_citizenship) {
        const { data: samePanClients } = await (supabase as any)
          .from("clients")
          .select("id")
          .eq("pan_or_citizenship", clientInfo.pan_or_citizenship);
        if (samePanClients?.length) {
          clientIds = Array.from(new Set([...clientIds, ...samePanClients.map((c: any) => c.id)]));
        }
      }

      if (clientIds.length === 0) return [];

      // 1. Fetch Payables across all modules in parallel for maximum speed
      const [{ data: interestRows }, { data: dividendRows }, { data: mutualFundRows }] =
        await Promise.all([
          (supabase as any)
            .from("interest_payables")
            .select("*, company:companies(company_name, company_code)")
            .in("client_id", clientIds),
          (supabase as any)
            .from("dividend_payables")
            .select("*, company:companies(company_name, company_code)")
            .in("client_id", clientIds),
          (supabase as any)
            .from("mutual_fund_payables")
            .select("*, company:companies(company_name, company_code)")
            .in("client_id", clientIds),
        ]);

      // 2. Collect all payable IDs to ensure 100% of payments (by client OR by payable) are linked
      const allPayableIds = [
        ...(interestRows || []),
        ...(dividendRows || []),
        ...(mutualFundRows || []),
      ].map((r: any) => r.id);

      const paymentMap = new Map<string, any>();
      const { data: paymentRowsByClient } = await (supabase as any)
        .from("payments")
        .select("*")
        .in("client_id", clientIds);
      for (const p of paymentRowsByClient || []) {
        if (p.payable_id) paymentMap.set(p.payable_id, p);
      }

      if (allPayableIds.length > 0) {
        const { data: paymentRowsByPayable } = await (supabase as any)
          .from("payments")
          .select("*")
          .in("payable_id", allPayableIds);
        for (const p of paymentRowsByPayable || []) {
          if (p.payable_id) paymentMap.set(p.payable_id, p);
        }
      }

      const records: Array<{
        id: string;
        type: string;
        companyId: string | null;
        companyName: string;
        companyCode: string;
        fiscalYear: string;
        kitta: number;
        baseKitta?: number;
        bonusKitta?: number;
        totalKitta?: number;
        grossAmount: number;
        taxAmount: number;
        bonusTax?: number;
        bonusTaxDeducted?: boolean;
        netAmount: number;
        paidAmount: number;
        remainingAmount: number;
        status: string;
        paymentDate: string | null;
        paymentRef: string | null;
        bankDetails: string | null;
        remarks: string | null;
      }> = [];

      for (const r of interestRows || []) {
        const linkedPay = paymentMap.get(r.id);
        const derivedKitta =
          Number(r.shares_held || r.kitta || 0) ||
          Math.round(Number(r.gross_interest || 0) / (1000 * 0.085 * (183 / 365))) ||
          0;
        let displayStatus =
          r.payment_status || (linkedPay?.status === "Completed" ? "Paid" : "Pending");
        if (displayStatus === "Pending" && linkedPay?.status === "Reversed") {
          displayStatus = "RTS Payable (Reversed)";
        } else if (displayStatus === "Pending" && linkedPay?.status === "Failed") {
          displayStatus = "Failed";
        }

        const netAmt = Number(r.net_payable || 0);
        let paidAmt = Number(
          r.paid_amount != null
            ? r.paid_amount
            : displayStatus === "Paid"
              ? netAmt
              : linkedPay?.status === "Completed"
                ? Number(linkedPay.amount) || netAmt
                : 0,
        );
        let remAmt = Number(
          r.remaining_amount != null
            ? r.remaining_amount
            : displayStatus === "Paid"
              ? 0
              : Math.max(0, netAmt - paidAmt),
        );
        if (displayStatus === "Paid") {
          paidAmt = netAmt;
          remAmt = 0;
        } else if (displayStatus === "Pending" && paidAmt === 0) {
          remAmt = netAmt;
        }

        records.push({
          id: r.id,
          type: "Debenture Interest",
          companyId: r.company_id || null,
          companyCode: r.company?.company_code || "DEB",
          companyName: r.company?.company_name || "Debentures",
          fiscalYear: r.fiscal_year || "2082/83",
          kitta: derivedKitta,
          baseKitta: derivedKitta,
          bonusKitta: 0,
          totalKitta: derivedKitta,
          grossAmount: Number(r.gross_interest || 0),
          taxAmount: Number(r.tax_amount || 0),
          bonusTax: 0,
          netAmount: netAmt,
          paidAmount: paidAmt,
          remainingAmount: remAmt,
          status: displayStatus,
          paymentDate: r.payment_date || linkedPay?.payment_date || null,
          paymentRef:
            r.payment_reference ||
            linkedPay?.payment_reference ||
            linkedPay?.connectips_ref ||
            (displayStatus === "Paid" ? "RECON-AUTO" : null),
          bankDetails: r.bank_account_no ? `${r.bank_name || ""} (${r.bank_account_no})` : null,
          remarks: [r.remarks, linkedPay?.reversal_reason].filter(Boolean).join(" • ") || null,
        });
      }

      for (const r of dividendRows || []) {
        const linkedPay = paymentMap.get(r.id);
        const bonusQty = Number(r.bonus_issued || r.bonus_actual || 0);
        const hasBonus = bonusQty > 0;
        const grossCash = Number(r.gross_dividend || 0);

        let divType: string = r.dividend_type || "Cash Dividend";
        if (hasBonus && grossCash > 0) {
          divType = "Bonus & Cash Dividend";
        } else if (hasBonus) {
          divType = "Bonus Share";
        } else if (divType === "Stock Dividend" && !hasBonus) {
          divType = "Cash Dividend";
        }

        let displayStatus =
          r.payment_status || (linkedPay?.status === "Completed" ? "Paid" : "Pending");
        if (displayStatus === "Pending" && linkedPay?.status === "Reversed") {
          displayStatus = "RTS Payable (Reversed)";
        } else if (displayStatus === "Pending" && linkedPay?.status === "Failed") {
          displayStatus = "Failed";
        }

        const netAmt = Number(r.net_payable || 0);
        let paidAmt = Number(
          r.paid_amount != null
            ? r.paid_amount
            : displayStatus === "Paid"
              ? netAmt
              : linkedPay?.status === "Completed"
                ? Number(linkedPay.amount) || netAmt
                : 0,
        );
        let remAmt = Number(
          r.remaining_amount != null
            ? r.remaining_amount
            : displayStatus === "Paid"
              ? 0
              : Math.max(0, netAmt - paidAmt),
        );
        if (displayStatus === "Paid") {
          paidAmt = netAmt;
          remAmt = 0;
        } else if (displayStatus === "Pending" && paidAmt === 0) {
          remAmt = netAmt;
        }

        const bonusNote = hasBonus
          ? `Bonus Allotted: ${bonusQty.toLocaleString()} Kitta${r.bonus_rate ? ` (${r.bonus_rate}%)` : ""}`
          : null;
        const combinedRemarks =
          [r.remarks, bonusNote, linkedPay?.reversal_reason].filter(Boolean).join(" • ") || null;

        const baseKitta = Number(r.shares_held || 0);
        const bonusKitta = bonusQty;
        const totalKitta = Number(r.after_bonus_kitta || baseKitta + bonusKitta || baseKitta || 0);
        const bonusTax = Number(r.bonus_tax || 0);
        const cashTax = Number(r.tax_amount || 0);
        // In Nepal, when a company declares both Bonus Shares and Cash Dividend:
        // Case A: Bonus tax is deducted from cash dividend (netAmt ≈ grossCash - cashTax - bonusTax).
        // Case B: Company pays out net cash dividend without deducting bonus tax (netAmt ≈ grossCash - cashTax).
        // To maintain strict accounting balance (Gross - TDS = Net), only include bonusTax in cash TDS if deducted.
        const bonusTaxDeducted =
          bonusTax > 0 && Math.abs(grossCash - cashTax - bonusTax - netAmt) < 0.05;
        const totalTds = bonusTaxDeducted ? cashTax + bonusTax : cashTax;

        records.push({
          id: r.id,
          type: divType,
          companyId: r.company_id || null,
          companyCode: r.company?.company_code || "EQ",
          companyName: r.company?.company_name || "Equities",
          fiscalYear: r.fiscal_year || "2081/82",
          kitta: totalKitta || baseKitta,
          baseKitta: baseKitta || totalKitta,
          bonusKitta,
          totalKitta: totalKitta || baseKitta,
          grossAmount: grossCash,
          taxAmount: totalTds,
          bonusTax,
          bonusTaxDeducted,
          netAmount: netAmt,
          paidAmount: paidAmt,
          remainingAmount: remAmt,
          status: displayStatus,
          paymentDate: r.payment_date || linkedPay?.payment_date || null,
          paymentRef:
            r.payment_reference ||
            linkedPay?.payment_reference ||
            linkedPay?.connectips_ref ||
            null,
          bankDetails: r.bank_account_no ? `${r.bank_name || ""} (${r.bank_account_no})` : null,
          remarks: combinedRemarks,
        });
      }

      for (const r of mutualFundRows || []) {
        const linkedPay = paymentMap.get(r.id);
        const netAmt = Number(r.net_payable || 0);
        let displayStatus =
          r.payment_status || (linkedPay?.status === "Completed" ? "Paid" : "Pending");
        if (displayStatus === "Pending" && linkedPay?.status === "Reversed") {
          displayStatus = "RTS Payable (Reversed)";
        } else if (displayStatus === "Pending" && linkedPay?.status === "Failed") {
          displayStatus = "Failed";
        }

        let paidAmt = Number(
          r.paid_amount != null
            ? r.paid_amount
            : displayStatus === "Paid"
              ? netAmt
              : linkedPay?.status === "Completed"
                ? Number(linkedPay.amount) || netAmt
                : 0,
        );
        let remAmt = Number(
          r.remaining_amount != null
            ? r.remaining_amount
            : displayStatus === "Paid"
              ? 0
              : Math.max(0, netAmt - paidAmt),
        );
        if (displayStatus === "Paid") {
          paidAmt = netAmt;
          remAmt = 0;
        } else if (displayStatus === "Pending" && paidAmt === 0) {
          remAmt = netAmt;
        }

        const baseKitta = Number(r.shares_held || 0);
        const distType = r.dividend_type
          ? `Mutual Fund (${r.dividend_type})`
          : "Mutual Fund Dividend";

        records.push({
          id: r.id,
          type: distType,
          companyId: r.company_id || null,
          companyCode: r.company?.company_code || "MF",
          companyName: r.company?.company_name || "Mutual Funds",
          fiscalYear: r.fiscal_year || "2082/83",
          kitta: baseKitta,
          baseKitta,
          bonusKitta: 0,
          totalKitta: baseKitta,
          grossAmount: Number(r.gross_dividend || 0),
          taxAmount: Number(r.tax_amount || 0),
          bonusTax: 0,
          netAmount: netAmt,
          paidAmount: paidAmt,
          remainingAmount: remAmt,
          status: displayStatus,
          paymentDate: r.payment_date || linkedPay?.payment_date || null,
          paymentRef:
            r.payment_reference ||
            linkedPay?.payment_reference ||
            linkedPay?.connectips_ref ||
            (displayStatus === "Paid" ? "RECON-AUTO" : null),
          bankDetails: r.bank_account_no ? `${r.bank_name || ""} (${r.bank_account_no})` : null,
          remarks: r.remarks || null,
        });
      }

      // 5. Fetch Historical AGM Yearly Snapshots across all fiscal years (e.g. 2075/76 - 2081/82)
      if (resolvedBoid) {
        try {
          const { data: agmSnaps } = await (supabase as any)
            .from("agm_yearly_snapshots")
            .select("*, company:companies(company_name, company_code)")
            .eq("boid", resolvedBoid)
            .order("fiscal_year", { ascending: false });

          // Track which fiscal years already have an identical cash dividend row in dividendRows
          const existingDivFySet = new Set(
            (dividendRows || []).map(
              (d: any) => `${d.fiscal_year || ""}_${Number(d.gross_dividend || 0).toFixed(2)}`,
            ),
          );

          for (const s of agmSnaps || []) {
            const snapGross = Number(s.gross_cash_dividend || 0);
            const snapTax = Number(s.cash_tax_withheld || 0) + Number(s.bonus_tax_withheld || 0);
            const snapNet = Number(s.net_cash_payable || 0);
            const snapBonus = Number(s.issued_whole_bonus || 0);
            const snapKitta = Number(s.base_kitta || s.post_event_kitta || 0);

            // Avoid double-counting if an exact matching fiscal year and gross cash is in dividendRows
            const dupKey = `${s.fiscal_year || ""}_${snapGross.toFixed(2)}`;
            if (snapGross > 0 && existingDivFySet.has(dupKey)) {
              continue;
            }

            let distType = "Cash Dividend";
            if (snapBonus > 0 && snapGross > 0) {
              distType = "Bonus & Cash Dividend";
            } else if (snapBonus > 0) {
              distType = "Bonus Share";
            } else if (s.event_name && s.event_name.toLowerCase().includes("right")) {
              distType = "Right Issue";
            }

            let status = "Pending";
            if (snapNet > 0) {
              status = "Pending";
            } else if (snapBonus > 0) {
              status = `Bonus Allotted (${snapBonus.toLocaleString()} Kitta)`;
            } else if (snapKitta === 0 && Number(s.carried_new_fraction || 0) > 0) {
              status = `Fraction (${Number(s.carried_new_fraction).toFixed(4)} Kitta)`;
            } else {
              status = "Settled";
            }

            const companyObj = s.company || null;
            const compName =
              companyObj?.company_name ||
              (clientInfo as any)?.company?.company_name ||
              "Historical Company";
            const compCode =
              companyObj?.company_code || (clientInfo as any)?.company?.company_code || "HIST";
            const compId = s.company_id || (clientInfo as any)?.company_id || null;

            const isSettled = snapNet === 0 || s.payment_status === "Paid";
            const paidAmt = isSettled ? snapNet : 0;
            const remAmt = isSettled ? 0 : snapNet;

            const baseKitta = Number(s.base_kitta || 0);
            const bonusKitta = snapBonus;
            const totalKitta = Number(
              s.post_event_kitta || baseKitta + bonusKitta || snapKitta || 0,
            );
            const bonusTax = Number(s.bonus_tax_withheld || 0);

            records.push({
              id: s.id,
              type: distType,
              companyId: compId,
              companyCode: compCode,
              companyName: compName,
              fiscalYear: s.fiscal_year || "Historical",
              kitta: totalKitta || baseKitta || snapKitta,
              baseKitta: baseKitta || snapKitta,
              bonusKitta,
              totalKitta: totalKitta || snapKitta,
              grossAmount: snapGross,
              taxAmount: snapTax,
              bonusTax,
              netAmount: snapNet,
              paidAmount: paidAmt,
              remainingAmount: remAmt,
              status: status,
              paymentDate: null,
              paymentRef: s.event_name || null,
              bankDetails: clientInfo?.bank_account_no
                ? `${clientInfo?.bank_name || ""} (${clientInfo?.bank_account_no})`
                : null,
              remarks: [s.event_name, s.remarks].filter(Boolean).join(" — ") || null,
            });
          }
        } catch (agmErr) {
          console.warn("Could not fetch AGM historical snapshots for statement:", agmErr);
        }
      }

      // Sort chronologically (latest fiscal year first, then by date and company)
      records.sort((a, b) => {
        const fyComp = (b.fiscalYear || "").localeCompare(a.fiscalYear || "");
        if (fyComp !== 0) return fyComp;
        if (a.paymentDate && b.paymentDate) {
          const dateComp = b.paymentDate.localeCompare(a.paymentDate);
          if (dateComp !== 0) return dateComp;
        }
        return (a.companyName || "").localeCompare(b.companyName || "");
      });

      return records;
    },
    enabled: open && (!!resolvedClientId || !!resolvedBoid),
  });

  const distinctCompanies = useMemo(() => {
    const map = new Map<string, { code: string; name: string }>();
    for (const r of statementRecords) {
      const key = r.companyName;
      if (key && !map.has(key)) {
        map.set(key, { code: r.companyCode, name: r.companyName });
      }
    }
    return Array.from(map.values());
  }, [statementRecords]);

  const filteredRecords = useMemo(() => {
    return statementRecords.filter((r) => {
      const matchCompany = selectedCompany === "all" || r.companyName === selectedCompany;
      const matchStatus =
        statusFilter === "all" ||
        (statusFilter === "Paid" && r.status === "Paid") ||
        (statusFilter === "Pending" && (r.status === "Pending" || r.status.includes("Pending"))) ||
        (statusFilter === "Partial" && r.status === "Partial") ||
        (statusFilter === "Failed" &&
          (r.status.toLowerCase().includes("failed") ||
            r.status.toLowerCase().includes("reject") ||
            r.status.toLowerCase().includes("reversed")));
      const matchSearch =
        !searchQuery ||
        (r.fiscalYear && r.fiscalYear.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (r.type && r.type.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (r.paymentRef && r.paymentRef.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (r.companyName && r.companyName.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (r.remarks && r.remarks.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchCompany && matchStatus && matchSearch;
    });
  }, [statementRecords, selectedCompany, statusFilter, searchQuery]);

  const totals = useMemo(() => {
    let gross = 0,
      tax = 0,
      net = 0,
      paid = 0,
      pending = 0;
    for (const r of filteredRecords) {
      gross += r.grossAmount;
      tax += r.taxAmount;
      net += r.netAmount;
      paid += Number(r.paidAmount || 0);
      pending += Number(r.remainingAmount || 0);
    }
    return {
      gross: Math.round(gross * 100) / 100,
      tax: Math.round(tax * 100) / 100,
      net: Math.round(net * 100) / 100,
      paid: Math.round(paid * 100) / 100,
      pending: Math.round(pending * 100) / 100,
    };
  }, [filteredRecords]);

  const isMultiCompany = useMemo(() => {
    const distinct = new Set(filteredRecords.map((r) => r.companyName || r.companyCode));
    return distinct.size > 1;
  }, [filteredRecords]);

  const latestHoldingKitta = useMemo(() => {
    if (!filteredRecords.length || isMultiCompany) return 0;
    const active = filteredRecords.find((r) => Number(r.totalKitta || r.kitta) > 0);
    return active ? Number(active.totalKitta || active.kitta) : 0;
  }, [filteredRecords, isMultiCompany]);

  // Distinct resolution of PAN vs Citizenship Number
  const resolvedPan = useMemo(() => {
    const rawPan = (clientInfo?.pan_no || "").trim();
    if (rawPan) return rawPan;
    const rawPoc = (clientInfo?.pan_or_citizenship || "").trim();
    if (rawPoc && /^\d{9}$/.test(rawPoc)) {
      return rawPoc;
    }
    return null;
  }, [clientInfo]);

  const resolvedCitizenship = useMemo(() => {
    const rawCtz = (clientInfo?.citizenship_no || "").trim();
    if (rawCtz) return rawCtz;
    const rawPoc = (clientInfo?.pan_or_citizenship || "").trim();
    const rawPan = (clientInfo?.pan_no || "").trim();
    if (rawPoc && rawPoc !== rawPan && !/^\d{9}$/.test(rawPoc)) {
      return rawPoc;
    }
    return null;
  }, [clientInfo]);

  const handleExport = () => {
    if (!statementRecords.length) return;
    const displayName = formatNepaliDisplayText(clientInfo?.full_name || "Shareholder");
    const displayFatherName = clientInfo?.father_name
      ? formatNepaliDisplayText(clientInfo.father_name)
      : undefined;
    ExcelExporter.exportModernStatement({
      fileName: `Statement_${resolvedBoid || displayName || "Shareholder"}_${format(new Date(), "yyyyMMdd")}`,
      title: "Shareholder Payout & Distribution Statement",
      subtitle: `Official Historical Entitlement Ledger${selectedCompany !== "all" ? ` — ${selectedCompany}` : " — Consolidated Portfolio"}`,
      shareholder: {
        name: displayName || "Shareholder",
        fatherName: displayFatherName,
        boid: resolvedBoid || "—",
        pan: resolvedPan || "—",
        citizenship: resolvedCitizenship || "—",
        holderType: clientInfo?.holder_type || "Natural Person - Public",
        bankName: clientInfo?.bank_name ? formatNepaliDisplayText(clientInfo.bank_name) : "—",
        bankAccountNo: clientInfo?.bank_account_no || "—",
        phone: clientInfo?.phone || undefined,
      },
      summary: totals,
      records: filteredRecords,
    });
    toast.success("Executive-grade statement exported to Excel.");
  };

  const handlePrint = () => {
    // Dedicated, bulletproof iframe printer: eliminates blank pages and host app duplicates
    const printFrame = document.createElement("iframe");
    printFrame.style.position = "fixed";
    printFrame.style.right = "0";
    printFrame.style.bottom = "0";
    printFrame.style.width = "0";
    printFrame.style.height = "0";
    printFrame.style.border = "none";
    document.body.appendChild(printFrame);

    const fmtNpr = (v: number) =>
      `NPR ${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const dateStr = format(new Date(), "dd MMM yyyy, HH:mm");
    const fontOrigin = typeof window !== "undefined" ? window.location.origin : "";
    const printableName = formatNepaliDisplayText(clientInfo?.full_name || "—");
    const printableFatherName = clientInfo?.father_name
      ? formatNepaliDisplayText(clientInfo.father_name)
      : "";

    const rowsHtml = filteredRecords
      .map(
        (r, i) => `
      <tr>
        <td style="text-align: center; font-family: monospace;">${i + 1}</td>
        <td style="font-weight: 600; font-family: monospace;">${escapeHtml(r.fiscalYear)}</td>
        <td>
          <div style="font-weight: 700; color: #0f2744;">${escapeHtml(r.companyName)}</div>
          ${r.companyCode ? `<div style="font-size: 8.5px; color: #64748b; font-family: monospace;">${escapeHtml(r.companyCode)}</div>` : ""}
        </td>
        <td>
          <span class="badge badge-type">${escapeHtml(r.type)}</span>
          ${r.remarks ? `<div style="font-size: 8px; color: #64748b; margin-top: 2px; max-width: 140px; word-break: break-word;">${escapeHtml(r.remarks)}</div>` : ""}
        </td>
        <td style="text-align: right; font-weight: 600; font-family: monospace;">
          ${
            r.bonusKitta && r.bonusKitta > 0
              ? `
            <div><strong>${(r.totalKitta || r.kitta).toLocaleString()}</strong></div>
            <div style="font-size: 7.5px; color: #64748b; font-weight: 400;">Base: ${(r.baseKitta || 0).toLocaleString()} | +Bonus: ${r.bonusKitta.toLocaleString()}</div>
          `
              : `${r.kitta > 0 ? r.kitta.toLocaleString() : "—"}`
          }
        </td>
        <td style="text-align: right; font-family: monospace;">${r.grossAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
        <td style="text-align: right; color: #d97706; font-family: monospace;">
          ${r.taxAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          ${r.bonusTax && r.bonusTax > 0 ? `<div style="font-size: 7.5px; color: #92400e;">(Bonus Tax: ${r.bonusTax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}${r.bonusTaxDeducted ? "" : " not deducted"})</div>` : ""}
        </td>
        <td style="text-align: right; font-weight: 700; font-family: monospace; color: #0f172a;">${r.netAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
        <td style="text-align: right; font-weight: 700; font-family: monospace; color: #059669;">${r.paidAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
        <td style="text-align: right; font-weight: 700; font-family: monospace; color: ${r.remainingAmount > 0 ? "#e11d48" : "#64748b"};">${r.remainingAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
        <td><span class="badge ${r.status === "Paid" ? "badge-paid" : r.status === "Partial" ? "badge-partial" : "badge-pending"}">${escapeHtml(r.status)}</span></td>
        <td style="font-size: 9px; color: #475569;">
          ${r.paymentDate ? `<div>${format(new Date(r.paymentDate), "dd MMM yyyy")} <span style="font-size: 7.5px; color: #64748b;">(${adDateToBsString(r.paymentDate)} BS)</span></div>` : ""}
          ${r.paymentRef ? `<div style="font-family: monospace; font-size: 8px; color: #64748b;">${escapeHtml(r.paymentRef)}</div>` : ""}
          ${!r.paymentDate && !r.paymentRef ? "—" : ""}
        </td>
      </tr>
    `,
      )
      .join("");

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Statement_${resolvedBoid || "Shareholder"}</title>
        <style>
          @font-face {
            font-family: "Noto Sans Devanagari";
            src: url("${fontOrigin}/fonts/NotoSansDevanagari.ttf") format("truetype");
            font-weight: 100 900;
            font-style: normal;
          }
          @page {
            size: A4 portrait;
            margin: 12mm 14mm 14mm 14mm;
          }
          * {
            box-sizing: border-box;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Devanagari", "Nirmala UI", "Mangal", "Kalimati", Roboto, Arial, sans-serif;
            color: #0f172a;
            background: #ffffff;
            margin: 0;
            padding: 0;
            font-size: 10.5px;
            line-height: 1.35;
          }
          .doc-header {
            border-bottom: 2px solid #0f2744;
            padding-bottom: 8px;
            margin-bottom: 12px;
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
          }
          .brand-title {
            font-size: 15px;
            font-weight: 800;
            color: #0f2744;
            letter-spacing: -0.01em;
            text-transform: uppercase;
          }
          .brand-subtitle {
            font-size: 12px;
            font-weight: 700;
            color: #1e293b;
            margin-top: 2px;
          }
          .brand-nepali {
            font-size: 10px;
            color: #64748b;
            margin-top: 1px;
          }
          .meta-stamp {
            text-align: right;
            font-size: 9px;
            color: #64748b;
          }
          .meta-stamp strong {
            display: block;
            color: #0f2744;
            font-size: 10px;
          }
          .shareholder-card {
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            padding: 8px 12px;
            margin-bottom: 10px;
            display: grid;
            grid-template-columns: 1.2fr 1.1fr 0.9fr 1.1fr 1.2fr;
            gap: 8px;
          }
          .info-col label {
            display: block;
            font-size: 8.5px;
            text-transform: uppercase;
            color: #64748b;
            font-weight: 700;
            letter-spacing: 0.03em;
          }
          .info-col span {
            font-size: 11px;
            font-weight: 700;
            color: #0f172a;
          }
          .info-col .boid {
            font-family: monospace;
            color: #0284c7;
            font-size: 12px;
          }
          .metrics-strip {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 8px;
            margin-bottom: 12px;
          }
          .metric-tile {
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            padding: 6px 10px;
            background: #ffffff;
          }
          .metric-tile.paid {
            border-color: #a7f3d0;
            background: #f0fdf4;
          }
          .metric-tile.pending {
            border-color: #fecdd3;
            background: #fff1f2;
          }
          .metric-tile-label {
            font-size: 8.5px;
            color: #64748b;
            font-weight: 700;
            text-transform: uppercase;
          }
          .metric-tile-val {
            font-size: 12.5px;
            font-weight: 800;
            font-family: monospace;
            margin-top: 2px;
          }
          .metric-tile-val.paid { color: #059669; }
          .metric-tile-val.pending { color: #e11d48; }
          .metric-tile-val.tax { color: #d97706; }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 12px;
            font-size: 9.5px;
          }
          th {
            background: #f1f5f9;
            color: #1e293b;
            text-align: left;
            padding: 6px 8px;
            font-weight: 700;
            border-top: 1px solid #cbd5e1;
            border-bottom: 2px solid #64748b;
            white-space: nowrap;
          }
          td {
            padding: 5px 8px;
            border-bottom: 1px solid #e2e8f0;
            color: #1e293b;
          }
          tr:nth-child(even) td { background: #fafafa; }
          tr { page-break-inside: avoid; }
          thead { display: table-header-group; }
          tfoot tr td {
            background: #f1f5f9 !important;
            border-top: 2px solid #0f2744;
            border-bottom: 2px solid #0f2744;
            font-weight: 800;
            font-size: 10px;
          }
          .badge {
            display: inline-block;
            padding: 1.5px 5px;
            border-radius: 3px;
            font-size: 8.5px;
            font-weight: 600;
            text-transform: uppercase;
          }
          .badge-type {
            background: #f1f5f9;
            border: 1px solid #cbd5e1;
            color: #334155;
          }
          .badge-paid { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
          .badge-pending { background: #fef3c7; color: #92400e; border: 1px solid #fcd34d; }
          .badge-partial { background: #dbeafe; color: #1e40af; border: 1px solid #93c5fd; }
          .disclaimer-block {
            margin-top: 24px;
            border-top: 1px dashed #cbd5e1;
            padding-top: 10px;
            display: flex;
            justify-content: space-between;
            align-items: flex-end;
            font-size: 8.5px;
            color: #64748b;
          }
          .sig-box {
            text-align: center;
            width: 180px;
            border-top: 1.5px solid #1e293b;
            padding-top: 5px;
            font-size: 9.5px;
            font-weight: 700;
            color: #0f172a;
            margin-top: 36px;
            line-height: 1.4;
          }
        </style>
      </head>
      <body>
        <div class="doc-header">
          <div>
            <div class="brand-title">RTA/RTS System</div>
            <div class="brand-subtitle">Shareholder Payout & Distribution Statement</div>
            <div class="brand-nepali">लाभांश तथा ब्याज भुक्तानी विवरण — एकीकृत लगानीकर्ता खाता</div>
            ${selectedCompany !== "all" ? `<div style="font-size: 9px; color: #0284c7; font-weight: 600; margin-top: 2px;">Filtered Entity: ${selectedCompany}</div>` : ""}
          </div>
          <div class="meta-stamp">
            <strong style="color: #0f2744; font-size: 9px; letter-spacing: 0.5px;">RBB MERCHANT BANKING LIMITED</strong>
            <div style="font-size: 8.5px; color: #475569;">RTA/RTS Department · Central Office</div>
            <div style="font-size: 8.5px; color: #64748b;">Generated: ${dateStr}</div>
            <div style="font-size: 8.5px; color: #64748b;">Total Records: ${filteredRecords.length}</div>
          </div>
        </div>

        <div class="shareholder-card">
          <div class="info-col">
            <label>Shareholder Name</label>
            <span>${escapeHtml(printableName)}</span>
            ${printableFatherName ? `<div style="font-size: 8.5px; color: #64748b;">s/o ${escapeHtml(printableFatherName)}</div>` : ""}
          </div>
          <div class="info-col">
            <label>BOID (16-Digit Demat)</label>
            <span class="boid">${escapeHtml(resolvedBoid || "—")}</span>
            <div style="font-size: 8.5px; color: #64748b;">${escapeHtml(clientInfo?.holder_type || "Natural Person - Public")}</div>
          </div>
          <div class="info-col">
            <label>PAN Number</label>
            <span style="font-family: monospace;">${escapeHtml(resolvedPan || "—")}</span>
            <div style="font-size: 8.5px; color: #64748b;">${resolvedPan ? "Registered" : "Not Registered"}</div>
          </div>
          <div class="info-col">
            <label>Citizenship No.</label>
            <span style="font-family: monospace; font-size: 10px;">${escapeHtml(resolvedCitizenship || "—")}</span>
            ${clientInfo?.phone ? `<div style="font-size: 8.5px; color: #64748b;">Ph: ${escapeHtml(clientInfo.phone)}</div>` : ""}
          </div>
          <div class="info-col">
            <label>Registered Bank Account</label>
            <span style="font-size: 10px;">${escapeHtml(clientInfo?.bank_name || "—")}</span>
            <div style="font-size: 9px; font-family: monospace; color: #475569;">${escapeHtml(clientInfo?.bank_account_no || "—")}</div>
          </div>
        </div>

        <div class="metrics-strip">
          <div class="metric-tile">
            <div class="metric-tile-label">Total Gross Entitlements</div>
            <div class="metric-tile-val">${fmtNpr(totals.gross)}</div>
          </div>
          <div class="metric-tile">
            <div class="metric-tile-label">Total TDS Tax Withheld</div>
            <div class="metric-tile-val tax">${fmtNpr(totals.tax)}</div>
          </div>
          <div class="metric-tile paid">
            <div class="metric-tile-label" style="color: #059669;">Total Net Settled (Paid)</div>
            <div class="metric-tile-val paid">${fmtNpr(totals.paid)}</div>
          </div>
          <div class="metric-tile pending">
            <div class="metric-tile-label" style="color: #e11d48;">Total Pending (Due)</div>
            <div class="metric-tile-val pending">${fmtNpr(totals.pending)}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th style="width: 25px; text-align: center;">S.N.</th>
              <th style="width: 55px;">FY</th>
              <th>Company / Scheme</th>
              <th>Type</th>
              <th style="text-align: right;">Holding (Kitta)</th>
              <th style="text-align: right;">Gross (NPR)</th>
              <th style="text-align: right;">TDS (NPR)</th>
              <th style="text-align: right;">Net (NPR)</th>
              <th style="text-align: right;">Paid (NPR)</th>
              <th style="text-align: right;">Due (NPR)</th>
              <th style="width: 55px;">Status</th>
              <th>Payment Ref / Date</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="4" style="text-align: right; text-transform: uppercase;">Active Holding / Entitlements</td>
              <td style="text-align: right; font-family: monospace;">${latestHoldingKitta > 0 ? latestHoldingKitta.toLocaleString() : "—"}</td>
              <td style="text-align: right; font-family: monospace;">${totals.gross.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td style="text-align: right; font-family: monospace; color: #d97706;">${totals.tax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td style="text-align: right; font-family: monospace; color: #0f172a;">${totals.net.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td style="text-align: right; font-family: monospace; color: #059669;">${totals.paid.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td style="text-align: right; font-family: monospace; color: #e11d48;">${totals.pending.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
              <td colspan="2" style="font-size: 8.5px; color: #64748b;">${filteredRecords.length} total entries</td>
            </tr>
          </tfoot>
        </table>

        <div style="margin-top: 10px; padding: 6px 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 9.5px; font-weight: 600; color: #1e293b;">
          <span style="color: #0f2744; text-transform: uppercase; font-size: 8.5px; letter-spacing: 0.03em;">Net Entitlement in Words:</span> ${fmtNprWords(totals.net)}
        </div>

        <div class="disclaimer-block">
          <div style="max-width: 65%;">
            <div style="margin-bottom: 3px;">• This statement is a verified system-generated record of historical entitlement earnings, TDS deductions, and payment settlements maintained in the registry.</div>
            <div>• For queries regarding Demat (BOID) linkage, payment credit, or bank account updates, please contact the RTA/RTS Department, RBB Merchant Banking Limited.</div>
          </div>
          <div class="sig-box">
            Authorized Signatory<br>
            <span style="font-weight: 600; font-size: 8.5px; color: #334155;">RTA/RTS Department</span><br>
            <span style="font-weight: 700; font-size: 8.5px; color: #0f2744;">RBB Merchant Banking Limited</span>
          </div>
        </div>
      </body>
      </html>
    `;

    const frameDoc = printFrame.contentWindow?.document;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(html);
      frameDoc.close();
      printFrame.contentWindow?.focus();
      setTimeout(() => {
        printFrame.contentWindow?.print();
        setTimeout(() => {
          if (document.body.contains(printFrame)) {
            document.body.removeChild(printFrame);
          }
        }, 3000);
      }, 300);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto print-statement-modal">
        <DialogHeader className="flex flex-row items-center justify-between pb-2 border-b">
          <div>
            <DialogTitle className="text-lg font-bold flex items-center gap-2">
              <User className="w-5 h-5 text-primary print:hidden" />
              RTA/RTS System — Shareholder Payout & Distribution Statement
            </DialogTitle>
            <DialogDescription className="text-xs">
              Complete historical transaction ledger across all fiscal years and schemes.
              {selectedCompany !== "all" && ` • Filter: ${selectedCompany}`}
            </DialogDescription>
          </div>
          <div className="hidden print:block text-right text-[10px] text-muted-foreground font-mono">
            <div>CONFIDENTIAL & PROPRIETARY</div>
            <div>Generated: {format(new Date(), "dd MMM yyyy, HH:mm")}</div>
          </div>
          {statementRecords.length > 0 && (
            <div className="flex items-center gap-2 no-print print:hidden">
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs cursor-pointer no-print print:hidden"
                onClick={handlePrint}
              >
                <Printer className="w-3.5 h-3.5 mr-1.5" />
                Print
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs cursor-pointer no-print print:hidden"
                onClick={handleExport}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Export (Excel)
              </Button>
            </div>
          )}
        </DialogHeader>

        {/* Shareholder Metadata Header */}
        <div className="bg-muted/30 p-3.5 rounded-lg border text-xs grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
          <div>
            <span className="text-muted-foreground block text-[11px]">Shareholder Name</span>
            <span className="font-bold text-foreground text-sm truncate block">
              <NepaliText text={clientInfo?.full_name} />
            </span>
            {clientInfo?.father_name && (
              <span className="text-[10px] text-muted-foreground block truncate">
                s/o <NepaliText text={clientInfo.father_name} />
              </span>
            )}
          </div>
          <div>
            <span className="text-muted-foreground block text-[11px]">BOID (Demat No.)</span>
            <span className="font-mono font-bold text-primary block">{resolvedBoid || "—"}</span>
            <span className="text-[10px] text-muted-foreground block truncate">
              {clientInfo?.holder_type || "Natural Person - Public"}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground block text-[11px]">PAN Number</span>
            <span className="font-mono font-bold text-foreground block">
              {resolvedPan || <span className="font-normal text-muted-foreground">—</span>}
            </span>
            <span className="text-[10px] text-muted-foreground block">
              {resolvedPan ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  Registered
                </span>
              ) : (
                "Not Registered"
              )}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground block text-[11px]">Citizenship No</span>
            <span
              className="font-mono font-bold text-foreground block truncate"
              title={resolvedCitizenship || "—"}
            >
              {resolvedCitizenship || <span className="font-normal text-muted-foreground">—</span>}
            </span>
            {clientInfo?.phone && (
              <span className="text-[10px] text-muted-foreground block truncate">
                Phone: {clientInfo.phone}
              </span>
            )}
          </div>
          <div>
            <span className="text-muted-foreground block text-[11px]">Registered Bank Account</span>
            <span
              className="font-medium text-foreground truncate block"
              title={clientInfo?.bank_name || "—"}
            >
              {clientInfo?.bank_name || "—"}
            </span>
            <span className="font-mono text-[10px] text-muted-foreground block">
              {clientInfo?.bank_account_no || "—"}
            </span>
          </div>
        </div>

        {/* Summary Metric Strips */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <Card className="p-2.5 bg-card">
            <span className="text-[11px] text-muted-foreground block">Total Gross Earnings</span>
            <span className="text-sm font-bold font-mono">
              NPR {totals.gross.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
            </span>
          </Card>
          <Card className="p-2.5 bg-card">
            <span className="text-[11px] text-muted-foreground block">
              Total Tax (TDS) Withheld
            </span>
            <span className="text-sm font-bold font-mono text-amber-600">
              NPR {totals.tax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
            </span>
          </Card>
          <Card className="p-2.5 bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200">
            <span className="text-[11px] text-emerald-700 dark:text-emerald-400 block">
              Total Net Paid (Settled)
            </span>
            <span className="text-sm font-bold font-mono text-emerald-600">
              NPR {totals.paid.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
            </span>
          </Card>
          <Card className="p-2.5 bg-rose-50/50 dark:bg-rose-950/20 border-rose-200">
            <span className="text-[11px] text-rose-700 dark:text-rose-400 block">
              Total Pending (Due)
            </span>
            <span className="text-sm font-bold font-mono text-rose-600">
              NPR {totals.pending.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
            </span>
          </Card>
        </div>

        {/* Interactive Filter & Search Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 bg-muted/30 p-2.5 rounded-lg border text-xs no-print print:hidden">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[280px]">
            {distinctCompanies.length > 1 && (
              <Select value={selectedCompany} onValueChange={setSelectedCompany}>
                <SelectTrigger className="h-8 w-52 text-xs bg-background">
                  <SelectValue placeholder="All Companies" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Companies / Schemes (360°)</SelectItem>
                  {distinctCompanies.map((c) => (
                    <SelectItem key={c.name} value={c.name}>
                      {c.code ? `${c.code} — ` : ""}
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-8 w-36 text-xs bg-background">
                <SelectValue placeholder="All Statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="Paid">Paid / Settled</SelectItem>
                <SelectItem value="Pending">Pending / Due</SelectItem>
                <SelectItem value="Partial">Partial</SelectItem>
                <SelectItem value="Failed">Failed / Reversed</SelectItem>
              </SelectContent>
            </Select>

            <div className="relative flex-1 min-w-[160px] max-w-xs">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search FY, Ref, Scheme..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-8 text-xs bg-background"
              />
            </div>

            {(statusFilter !== "all" || selectedCompany !== "all" || searchQuery) && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                onClick={() => {
                  setStatusFilter("all");
                  setSelectedCompany("all");
                  setSearchQuery("");
                }}
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1" />
                Reset
              </Button>
            )}
          </div>

          <div className="text-right text-[11px] text-muted-foreground font-medium shrink-0">
            Showing <strong className="text-foreground">{filteredRecords.length}</strong> of{" "}
            {statementRecords.length} record(s)
          </div>
        </div>

        {/* Historical Distribution Table */}
        <div className="border rounded-lg overflow-hidden bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 text-xs">
                <TableHead>Fiscal Year</TableHead>
                <TableHead>Scheme / Company</TableHead>
                <TableHead className="text-right">Holding Progression (Kitta)</TableHead>
                <TableHead>Distribution Type</TableHead>
                <TableHead className="text-right">Gross (NPR)</TableHead>
                <TableHead className="text-right">TDS (NPR)</TableHead>
                <TableHead className="text-right">Net Payable</TableHead>
                <TableHead className="text-right">Paid (NPR)</TableHead>
                <TableHead className="text-right">Remaining (NPR)</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Payment Ref / Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isStatementLoading ? (
                <TableRow>
                  <TableCell
                    colSpan={11}
                    className="text-center py-8 text-xs text-muted-foreground"
                  >
                    Loading historical statement...
                  </TableCell>
                </TableRow>
              ) : filteredRecords.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={11}
                    className="text-center py-8 text-xs text-muted-foreground"
                  >
                    No distribution or payment records found for this shareholder.
                  </TableCell>
                </TableRow>
              ) : (
                filteredRecords.map((r) => (
                  <TableRow key={r.id} className="text-xs hover:bg-muted/30">
                    <TableCell className="font-semibold font-mono">{r.fiscalYear}</TableCell>
                    <TableCell className="font-medium">
                      <div className="font-semibold">{r.companyName}</div>
                      {r.companyCode && (
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {r.companyCode}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono font-semibold text-primary">
                      {r.bonusKitta && r.bonusKitta > 0 ? (
                        <div className="flex flex-col items-end">
                          <span className="font-bold text-foreground text-xs">
                            {(r.totalKitta || r.kitta).toLocaleString()}
                          </span>
                          <span className="text-[10px] text-muted-foreground font-normal">
                            Base: {(r.baseKitta || 0).toLocaleString()}
                          </span>
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">
                            +{r.bonusKitta.toLocaleString()} Bonus
                          </span>
                        </div>
                      ) : r.kitta > 0 ? (
                        r.kitta.toLocaleString()
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-[10px]">
                        {r.type}
                      </Badge>
                      {r.remarks && (
                        <div
                          className="text-[10px] text-muted-foreground mt-0.5 max-w-[200px] truncate"
                          title={r.remarks}
                        >
                          {r.remarks}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {r.grossAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-right font-mono text-amber-600">
                      <div>{r.taxAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</div>
                      {r.bonusTax && r.bonusTax > 0 ? (
                        <div className="text-[9.5px] text-muted-foreground font-normal">
                          (Bonus Tax:{" "}
                          {r.bonusTax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                          {r.bonusTaxDeducted ? "" : " not deducted"})
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right font-mono font-bold text-foreground">
                      {r.netAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-right font-mono font-bold text-emerald-600">
                      {r.paidAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell
                      className={`text-right font-mono font-bold ${
                        r.remainingAmount > 0 ? "text-rose-600" : "text-muted-foreground"
                      }`}
                    >
                      {r.remainingAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          r.status === "Paid"
                            ? "default"
                            : r.status.toLowerCase().includes("reject") ||
                                r.status.toLowerCase().includes("reversed") ||
                                r.status.toLowerCase().includes("failed")
                              ? "destructive"
                              : "secondary"
                        }
                        className={
                          r.status === "Paid"
                            ? "bg-emerald-600 hover:bg-emerald-700 text-white text-[10px]"
                            : r.status === "Partial"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border-amber-300 text-[10px]"
                              : "text-[10px]"
                        }
                      >
                        {r.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-[11px]">
                      {r.paymentDate && (
                        <div className="text-foreground font-medium">
                          {format(new Date(r.paymentDate), "dd MMM yyyy")}
                        </div>
                      )}
                      {r.paymentRef && (
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {r.paymentRef}
                        </div>
                      )}
                      {!r.paymentDate && !r.paymentRef && "—"}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
            {filteredRecords.length > 0 && (
              <TableFooter>
                <TableRow className="bg-muted/60 font-semibold text-xs border-t-2">
                  <TableCell colSpan={2} className="uppercase tracking-wider font-bold">
                    Grand Total ({filteredRecords.length} record
                    {filteredRecords.length !== 1 ? "s" : ""})
                  </TableCell>
                  <TableCell
                    className="text-right font-mono font-bold text-primary"
                    title={
                      isMultiCompany
                        ? "Consolidated Portfolio (Various Holdings)"
                        : "Latest Active Holding Balance"
                    }
                  >
                    {latestHoldingKitta > 0 ? latestHoldingKitta.toLocaleString() : "—"}
                  </TableCell>
                  <TableCell />
                  <TableCell className="text-right font-mono font-bold">
                    {totals.gross.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell className="text-right font-mono font-bold text-amber-600">
                    {totals.tax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell className="text-right font-mono font-bold text-foreground">
                    {totals.net.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell className="text-right font-mono font-bold text-emerald-600">
                    {totals.paid.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell className="text-right font-mono font-bold text-rose-600">
                    {totals.pending.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell colSpan={2} className="text-right text-[11px] text-muted-foreground">
                    Settled: NPR {totals.paid.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </TableCell>
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </div>

        <div className="mt-3 p-3 bg-muted/20 border rounded-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-muted-foreground print:hidden">
          <div className="space-y-1 max-w-xl">
            <p>
              • This statement is a verified system-generated record of historical entitlement
              earnings, TDS deductions, and payment settlements maintained in the registry.
            </p>
            <p>
              • For any queries regarding Demat (BOID) linkage, unclaimed entitlements, or bank
              account updates, please contact the RTA/RTS Department, RBB Merchant Banking Limited.
            </p>
          </div>
          <div className="text-right sm:border-l sm:pl-4 shrink-0">
            <span className="text-[10px] uppercase tracking-wider text-foreground font-bold block">
              Authorized Record
            </span>
            <span className="text-[11px] text-primary font-semibold block">RTA/RTS Department</span>
            <span className="text-[11px] text-foreground font-bold block">
              RBB Merchant Banking Limited
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
