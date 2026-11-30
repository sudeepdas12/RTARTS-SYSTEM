import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState, useEffect, useCallback } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { supabase, fetchAllRows } from "@/lib/services/database";
import { useAuth } from "@/hooks/use-auth";
import { useDebounce } from "@/hooks/use-debounce";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Pencil,
  Plus,
  Trash2,
  Download,
  Upload,
  CheckCircle2,
  Calculator,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FileSpreadsheet,
  FileText,
  BarChart3,
  Search,
  Users,
  Coins,
  Receipt,
  Wallet,
  Building2,
  Filter,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { exportToExcel, importFromExcel } from "@/lib/xlsx-utils";
import { SummaryReportService } from "@/lib/services/summary-report.service";
import { STANDARD_PERIODS, type PeriodPreset } from "@/lib/services/period-calculator";
import { ShareholderStatementDialog } from "@/components/shareholder-statement-dialog";
import { normalizeBoid } from "@/lib/validation-engine";
import {
  getTaxRateFromRules,
  investorCategoryToClassification,
  loadTaxRules,
} from "@/lib/services/tax-rules.service";
import { fmtNpr } from "@/lib/nepal-currency";
import { DualDate } from "@/components/dual-date";
import { validateNepaliBankAccount } from "@/lib/nepal-banks";
import { MarkPaidDialog } from "@/components/payables/mark-paid-dialog";

export const Route = createFileRoute("/_authenticated/mutual-fund")({
  component: MutualFundPage,
});

type PaymentStatus = "Pending" | "Paid" | "Partial";
type DividendType = "Cash" | "Bonus" | "Both";

interface Payable {
  id: string;
  company_id: string | null;
  client_id: string | null;
  shares_held: number | null;
  kitta?: number | null;
  dividend_rate: number | null;
  dividend_type: string | null;
  gross_dividend: number | null;
  tax_amount: number | null;
  net_payable: number | null;
  paid_amount?: number | null;
  remaining_amount?: number | null;
  payment_status: PaymentStatus;
  payment_date: string | null;
  payment_reference: string | null;
  fiscal_year: string | null;
  bonus_actual?: number | null;
  bonus_issued?: number | null;
  bonus_fraction?: number | null;
  after_bonus_kitta?: number | null;
  bonus_tax?: number | null;
  bank_name?: string | null;
  bank_account_no?: string | null;
  lot_name?: string | null;
  payee_classification?: string | null;
  upload_id?: string | null;
  created_at: string;
  client?: {
    id: string;
    client_code: string;
    full_name: string;
    boid: string | null;
    kitta?: number | null;
    holder_type?: string | null;
    payee_classification?: string | null;
    father_name: string | null;
    grandfather_name: string | null;
    pan_no?: string | null;
    citizenship_no?: string | null;
    pan_or_citizenship: string | null;
    nid_number?: string | null;
    address: string | null;
    district: string | null;
    phone: string | null;
    bank_name: string | null;
    bank_account_no: string | null;
  } | null;
  company?: {
    id: string;
    company_code: string;
    company_name: string;
  } | null;
}

const emptyForm = {
  company_id: "",
  client_id: "",
  client_boid: "",
  client_code: "",
  client_full_name: "",
  client_father_name: "",
  client_grandfather_name: "",
  client_pan: "",
  client_citizenship: "",
  client_nid: "",
  client_address: "",
  client_district: "",
  client_phone: "",
  client_bank_name: "",
  client_bank_account_no: "",
  shares_held: "",
  dividend_rate: "",
  dividend_type: "Cash",
  gross_dividend: "",
  tax_amount: "",
  net_payable: "",
  paid_amount: "",
  remaining_amount: "",
  payment_status: "Pending" as PaymentStatus,
  payment_date: "",
  payment_reference: "",
  bonus_actual: "",
  bonus_issued: "",
  bonus_fraction: "",
  after_bonus_kitta: "",
  bonus_tax: "",
  lot_name: "",
  fiscal_year: "",
};

function MutualFundPage() {
  const { hasAny, isAdmin } = useAuth();
  const canWrite = hasAny(["admin", "finance_operator"]);
  const canDelete = isAdmin;
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [companyFilter, setCompanyFilter] = useState<string>("all");
  const [fyFilter, setFyFilter] = useState<string>("all");
  const [classFilter, setClassFilter] = useState<string>("all");
  const [fromDateFilter, setFromDateFilter] = useState<string>("");
  const [toDateFilter, setToDateFilter] = useState<string>("");
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset | "ALL">("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [open, setOpen] = useState(false);
  const [selectedStatementBoid, setSelectedStatementBoid] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState<Payable | null>(null);
  const [payRef, setPayRef] = useState("");
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [editing, setEditing] = useState<Payable | null>(null);
  const [form, setForm] = useState(emptyForm);
  const fileRef = useRef<HTMLInputElement>(null);

  // ─── Mutual Fund Calculator state ─────────────────────────────────────────
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcUnits, setCalcUnits] = useState("");
  const [calcRate, setCalcRate] = useState("");
  const [calcRateIsPerUnit, setCalcRateIsPerUnit] = useState(true);
  const [calcFaceValue, setCalcFaceValue] = useState("10");
  const [calcTaxCategory, setCalcTaxCategory] = useState<
    "TAX_EXEMPTED" | "PUBLIC" | "INSTITUTION" | "CUSTOM"
  >("PUBLIC");
  const [calcCustomTds, setCalcCustomTds] = useState("5");

  const { data: companies = [] } = useQuery({
    queryKey: ["companies-lookup"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("id, company_code, company_name, company_type, sector_type, face_value")
        .order("company_name");
      if (error) throw error;
      return (data || []) as {
        id: string;
        company_code: string;
        company_name: string;
        company_type?: string | null;
        sector_type?: string | null;
        face_value?: number | null;
      }[];
    },
    staleTime: 10_000,
  });

  // Self-heal orphaned companyFilter
  if (companyFilter !== "all" && companies.length > 0) {
    const exists = companies.some((c) => c.id === companyFilter);
    if (!exists) {
      setCompanyFilter("all");
    }
  }

  // Realtime subscription for live mutual fund payables updates
  useEffect(() => {
    const channel = supabase
      .channel("mutual-fund-realtime-sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "mutual_fund_payables" },
        () => {
          qc.invalidateQueries({ queryKey: ["mutual_fund_payables_totals"] });
          qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
          qc.invalidateQueries({ queryKey: ["mf-summary"] });
        },
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "upload_history" }, () => {
        qc.invalidateQueries({ queryKey: ["mutual_fund_payables_totals"] });
        qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
        qc.invalidateQueries({ queryKey: ["mf-summary"] });
        qc.invalidateQueries({ queryKey: ["companies-lookup"] });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [qc]);

  // Contextual schemes/companies for Mutual Fund section (strictly shows Mutual Fund schemes only)
  const relevantCompanies = useMemo(() => {
    return companies.filter((c) => {
      if (companyFilter !== "all" && c.id === companyFilter) return true;
      if (form.company_id && c.id === form.company_id) return true;

      const type = (c.company_type || "").toLowerCase();
      const sector = (c.sector_type || "").toLowerCase();
      const name = (c.company_name || "").toLowerCase();
      const code = (c.company_code || "").toLowerCase();

      if (type === "mutual fund" || sector === "mutual fund") return true;
      if (name.startsWith("rmf") || code.startsWith("rmf") || code.startsWith("rbf")) return true;
      if (
        name.includes("mutual fund") ||
        name.includes("scheme") ||
        name.includes("yojana") ||
        name.includes("samriddhi") ||
        name.includes("samunnat") ||
        name.includes("balanced fund") ||
        name.includes("growth fund") ||
        name.includes("equity fund") ||
        name.includes("pragati fund") ||
        name.includes("fund") ||
        code.includes("mf")
      ) {
        return true;
      }
      return false;
    });
  }, [companies, companyFilter, form.company_id]);

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-lookup"],
    queryFn: async () => {
      return await fetchAllRows<{
        id: string;
        client_code: string;
        full_name: string;
        boid: string | null;
        bank_name: string | null;
        bank_account_no: string | null;
        payee_classification?: string | null;
      }>((from, to) =>
        (supabase as any)
          .from("clients")
          .select(
            "id, client_code, full_name, boid, bank_name, bank_account_no, payee_classification",
          )
          .order("full_name")
          .order("id", { ascending: true })
          .range(from, to),
      );
    },
    staleTime: 5 * 60 * 1000,
  });

  const companyMap = useMemo(
    () => Object.fromEntries(companies.map((c) => [c.id, c])),
    [companies],
  );
  const clientMap = useMemo(() => Object.fromEntries(clients.map((c) => [c.id, c])), [clients]);
  const companyByCode = useMemo(
    () => Object.fromEntries(companies.map((c) => [c.company_code.toLowerCase(), c.id])),
    [companies],
  );

  // Centralized TDS rules — the calculator uses exactly what imports/DB apply.
  const { data: mfRules } = useQuery({
    queryKey: ["tax-rules"],
    queryFn: () => loadTaxRules(true),
  });
  const clientByCode = useMemo(
    () => Object.fromEntries(clients.map((c) => [c.client_code.toLowerCase(), c.id])),
    [clients],
  );
  const clientByBoid = useMemo(
    () =>
      Object.fromEntries(clients.filter((c) => c.boid).map((c) => [c.boid!.toLowerCase(), c.id])),
    [clients],
  );

  // Debounced search — 300ms before firing server query
  const debouncedSearch = useDebounce(search, 300);

  // Reset to page 1 whenever filters change
  const filterResetKey = `${debouncedSearch}|${statusFilter}|${companyFilter}|${fyFilter}|${classFilter}|${fromDateFilter}|${toDateFilter}`;
  const [prevFilterResetKey, setPrevFilterResetKey] = useState(filterResetKey);
  if (prevFilterResetKey !== filterResetKey) {
    setPrevFilterResetKey(filterResetKey);
    if (page !== 1) setPage(1);
  }

  // Fetch fiscal years for filter dropdown via fast RPC
  const { data: fiscalYears = [] } = useQuery({
    queryKey: ["mutual_fund_fiscal_years"],
    queryFn: async () => {
      try {
        const { data, error } = await (supabase as any).rpc("get_distinct_fiscal_years", {
          p_table: "mutual_fund_payables",
        });
        if (!error && Array.isArray(data)) {
          return data as string[];
        }
      } catch (err: any) {
        console.warn("get_distinct_fiscal_years RPC error:", err?.message);
      }
      return ["2082/83", "2081/82"];
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  // Server-side totals for KPI cards (instant <50ms server-side aggregation)
  const {
    data: totals = {
      count: 0,
      paidCount: 0,
      partialCount: 0,
      pendingCount: 0,
      units: 0,
      gross: 0,
      tax: 0,
      net: 0,
      disbursed: 0,
      remaining: 0,
    },
  } = useQuery({
    queryKey: [
      "mutual_fund_payables_totals",
      statusFilter,
      companyFilter,
      fyFilter,
      classFilter,
      fromDateFilter,
      toDateFilter,
    ],
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // 1. Fast server-side aggregation RPC (< 50ms)
      try {
        const { data: rpcTotals, error: rpcErr } = await (supabase as any).rpc(
          "get_mutual_fund_payables_totals",
          {
            p_company_id: companyFilter === "all" ? null : companyFilter,
            p_status: statusFilter,
            p_fiscal_year: fyFilter,
            p_class: classFilter,
            p_from_date: fromDateFilter || null,
            p_to_date: toDateFilter || null,
          },
        );
        if (!rpcErr && rpcTotals) {
          return {
            count: Number(rpcTotals.count || 0),
            paidCount: Number(rpcTotals.paidCount || 0),
            partialCount: Number(rpcTotals.partialCount || 0),
            pendingCount: Number(rpcTotals.pendingCount || 0),
            units: Number(rpcTotals.units || 0),
            gross: Number(rpcTotals.gross || 0),
            tax: Number(rpcTotals.tax || 0),
            net: Number(rpcTotals.net || 0),
            disbursed: Number(rpcTotals.disbursed || 0),
            remaining: Number(rpcTotals.remaining || 0),
          };
        }
      } catch (err: any) {
        console.warn("get_mutual_fund_payables_totals RPC error, falling back:", err?.message);
      }

      // 2. Direct fallback
      return {
        count: 0,
        paidCount: 0,
        partialCount: 0,
        pendingCount: 0,
        units: 0,
        gross: 0,
        tax: 0,
        net: 0,
        disbursed: 0,
      };
    },
  });

  // Main server-side paginated query
  const {
    data: pageResult = { rows: [], count: 0 },
    isLoading,
    isError: isListError,
    error: listError,
  } = useQuery({
    queryKey: [
      "mutual_fund_payables",
      page,
      pageSize,
      debouncedSearch,
      statusFilter,
      companyFilter,
      fyFilter,
      classFilter,
      fromDateFilter,
      toDateFilter,
    ],
    queryFn: async () => {
      let q = (supabase as any)
        .from("mutual_fund_payables")
        .select(
          "*, client:clients(id, client_code, full_name, boid, father_name, grandfather_name, pan_or_citizenship, address, district, phone, bank_name, bank_account_no, holder_type, payee_classification, payee_segment), company:companies(id, company_code, company_name)",
          { count: "exact" },
        );
      if (statusFilter !== "all") q = q.eq("payment_status", statusFilter);
      if (companyFilter !== "all") {
        q = q.eq("company_id", companyFilter);
      }
      q = q.order("created_at", { ascending: false }).order("id", { ascending: true });
      q = q.range((page - 1) * pageSize, page * pageSize - 1);
      if (fyFilter !== "all") q = q.eq("fiscal_year", fyFilter);
      if (fromDateFilter) q = q.gte("created_at", fromDateFilter);
      if (toDateFilter) q = q.lte("created_at", `${toDateFilter}T23:59:59Z`);
      if (classFilter !== "all") {
        if (classFilter === "PROMOTER") {
          q = q.or("payee_segment.eq.PROMOTER,lot_name.ilike.%PROMOT%");
        } else if (classFilter === "LOCAL") {
          q = q.or("payee_segment.eq.LOCAL,lot_name.ilike.%LOCAL%");
        } else if (classFilter === "TAX_EXEMPT") {
          q = q.or("payee_classification.eq.TAX_EXEMPT,lot_name.ilike.%EXEMPT%");
        } else if (classFilter === "INSTITUTION") {
          q = q.or(
            "payee_classification.eq.COMPANY_INSTITUTION,lot_name.ilike.%INSTITUT%,lot_name.ilike.%COMPANY%",
          );
        } else if (classFilter === "PUBLIC") {
          q = q.or(
            "payee_classification.eq.NATURAL_PERSON,payee_classification.eq.PUBLIC_LEGAL_PERSON,lot_name.ilike.%PUBLIC%",
          );
        }
      }

      if (debouncedSearch) {
        const cleanTerm = debouncedSearch.trim().replace(/[%_,]/g, "");
        const { data: matchedClients } = await supabase
          .from("clients")
          .select("id")
          .or(
            `full_name.ilike.%${cleanTerm}%,boid.ilike.%${cleanTerm}%,client_code.ilike.%${cleanTerm}%`,
          )
          .limit(100);

        const matchedIds = (matchedClients || []).map((c) => c.id);
        const searchFilters = [
          `lot_name.ilike.%${cleanTerm}%`,
          `payment_reference.ilike.%${cleanTerm}%`,
          `bank_name.ilike.%${cleanTerm}%`,
          `bank_account_no.ilike.%${cleanTerm}%`,
        ];
        if (matchedIds.length > 0) {
          searchFilters.push(`client_id.in.(${matchedIds.join(",")})`);
        }
        q = q.or(searchFilters.join(","));
      }

      const { data, count, error } = await q;
      if (error) throw error;
      return { rows: (data || []) as Payable[], count: count || 0 };
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

  const data = pageResult.rows;
  const totalPages = Math.max(1, Math.ceil(pageResult.count / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = data;

  // Helper to fetch all filtered rows for export
  const fetchAllFiltered = useCallback(async (): Promise<Payable[]> => {
    let matchedIds: string[] = [];
    if (debouncedSearch) {
      const cleanTerm = debouncedSearch.trim().replace(/[%_,]/g, "");
      const { data: matchedClients } = await supabase
        .from("clients")
        .select("id")
        .or(
          `full_name.ilike.%${cleanTerm}%,boid.ilike.%${cleanTerm}%,client_code.ilike.%${cleanTerm}%`,
        )
        .limit(500);
      matchedIds = (matchedClients || []).map((c) => c.id);
    }

    return fetchAllRows<Payable>((from, to) => {
      let q = (supabase as any)
        .from("mutual_fund_payables")
        .select(
          "*, client:clients(id, client_code, full_name, boid, father_name, grandfather_name, pan_or_citizenship, address, district, phone, bank_name, bank_account_no, holder_type, payee_classification, payee_segment), company:companies(id, company_code, company_name)",
        );
      if (statusFilter !== "all") q = q.eq("payment_status", statusFilter);
      if (companyFilter !== "all") {
        q = q.eq("company_id", companyFilter);
        q = q.order("created_at", { ascending: false }).order("id", { ascending: true });
      } else {
        q = q.order("company_id", { ascending: true }).order("id", { ascending: true });
      }
      q = q.range(from, to);
      if (fyFilter !== "all") q = q.eq("fiscal_year", fyFilter);
      if (fromDateFilter) q = q.gte("created_at", fromDateFilter);
      if (toDateFilter) q = q.lte("created_at", `${toDateFilter}T23:59:59Z`);
      if (classFilter !== "all") {
        if (classFilter === "PROMOTER") {
          q = q.or("payee_segment.eq.PROMOTER,lot_name.ilike.%PROMOT%");
        } else if (classFilter === "LOCAL") {
          q = q.or("payee_segment.eq.LOCAL,lot_name.ilike.%LOCAL%");
        } else if (classFilter === "TAX_EXEMPT") {
          q = q.or("payee_classification.eq.TAX_EXEMPT,lot_name.ilike.%EXEMPT%");
        } else if (classFilter === "INSTITUTION") {
          q = q.or(
            "payee_classification.eq.COMPANY_INSTITUTION,lot_name.ilike.%INSTITUT%,lot_name.ilike.%COMPANY%",
          );
        } else if (classFilter === "PUBLIC") {
          q = q.or(
            "payee_classification.eq.NATURAL_PERSON,payee_classification.eq.PUBLIC_LEGAL_PERSON,lot_name.ilike.%PUBLIC%",
          );
        }
      }
      if (debouncedSearch) {
        const cleanTerm = debouncedSearch.trim().replace(/[%_,]/g, "");
        const searchFilters = [
          `lot_name.ilike.%${cleanTerm}%`,
          `payment_reference.ilike.%${cleanTerm}%`,
          `bank_name.ilike.%${cleanTerm}%`,
          `bank_account_no.ilike.%${cleanTerm}%`,
        ];
        if (matchedIds.length > 0) {
          searchFilters.push(`client_id.in.(${matchedIds.join(",")})`);
        }
        q = q.or(searchFilters.join(","));
      }
      return q;
    });
  }, [
    statusFilter,
    companyFilter,
    fyFilter,
    fromDateFilter,
    toDateFilter,
    classFilter,
    debouncedSearch,
  ]);

  // Category-wise distribution summary in the CDS "SUMMARY" sheet layout.
  const mfSummary = useQuery({
    queryKey: ["mf-summary", companyFilter, fyFilter, fromDateFilter, toDateFilter],
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    queryFn: () =>
      SummaryReportService.getMutualFundSummary({
        companyId: companyFilter,
        fiscalYear: fyFilter,
        startDate: fromDateFilter || undefined,
        endDate: toDateFilter || undefined,
      }),
  });
  const mfTotal = useMemo(
    () =>
      (mfSummary.data ?? []).reduce(
        (acc, r) => ({
          kitta: acc.kitta + r.kitta,
          gross: acc.gross + r.gross,
          tax: acc.tax + r.tax,
          net: acc.net + r.net,
        }),
        { kitta: 0, gross: 0, tax: 0, net: 0 },
      ),
    [mfSummary.data],
  );

  const calcResult = useMemo(() => {
    const units = Number(calcUnits);
    const fv = Number(calcFaceValue) || 10;
    const rate = Number(calcRate);
    if (!units || !rate) return null;

    const totalPrincipal = units * fv;
    const gross = calcRateIsPerUnit ? units * rate : (units * fv * rate) / 100;

    let tdsRate = 0;
    // Authoritative: centralized MUTUAL_FUND rules (fallback = previous values).
    const ruleRate =
      calcTaxCategory !== "CUSTOM"
        ? getTaxRateFromRules(
            mfRules ?? [],
            "MUTUAL_FUND",
            investorCategoryToClassification(calcTaxCategory) ?? "TAX_EXEMPT",
          )
        : null;
    if (ruleRate != null) tdsRate = ruleRate;
    else if (calcTaxCategory === "PUBLIC") tdsRate = 0.05;
    else if (calcTaxCategory === "INSTITUTION") tdsRate = 0.15;
    else if (calcTaxCategory === "CUSTOM") tdsRate = (Number(calcCustomTds) || 0) / 100;

    const tax = gross * tdsRate;
    const net = gross - tax;

    return {
      totalPrincipal,
      gross: Math.round(gross * 100) / 100,
      tdsRate,
      tax: Math.round(tax * 100) / 100,
      net: Math.round(net * 100) / 100,
    };
  }, [
    calcUnits,
    calcRate,
    calcRateIsPerUnit,
    calcFaceValue,
    calcTaxCategory,
    calcCustomTds,
    mfRules,
  ]);

  const upsert = useMutation({
    mutationFn: async () => {
      if (!canWrite)
        throw new Error(
          "Unauthorized: You do not have permission to create or edit mutual fund payables.",
        );
      if (!form.company_id) throw new Error("Please select a company/fund.");
      if (!form.client_id) throw new Error("Please select a client.");
      const shares = form.shares_held ? Number(form.shares_held) : 0;
      const rate = form.dividend_rate ? Number(form.dividend_rate) : 0;
      const selectedComp = companies.find((c) => c.id === form.company_id);
      const faceVal = Number(selectedComp?.face_value || 10);
      const gross = form.gross_dividend
        ? Number(form.gross_dividend)
        : shares != null && rate != null
          ? Math.round(shares * faceVal * (rate / 100) * 100) / 100
          : 0;
      const tax = form.tax_amount ? Number(form.tax_amount) : 0;
      const net = form.net_payable ? Number(form.net_payable) : Math.max(0, gross - tax);

      if (shares < 0) throw new Error("Units held cannot be negative.");
      if (gross < 0) throw new Error("Gross dividend cannot be negative.");
      if (tax < 0) throw new Error("Tax amount cannot be negative.");
      if (net < 0) throw new Error("Net payable cannot be negative.");
      if (tax > gross + 0.05) throw new Error("Tax amount cannot exceed gross dividend.");
      if (net > gross + 0.05) throw new Error("Net payable cannot exceed gross dividend.");
      if (Math.abs(gross - tax - net) > 0.05) {
        throw new Error(
          `Gross dividend (${gross}) must equal Tax (${tax}) + Net Payable (${net}).`,
        );
      }

      const paidAmount =
        form.paid_amount !== ""
          ? Number(form.paid_amount)
          : form.payment_status === "Paid"
            ? net
            : 0;
      const remainingAmount =
        form.remaining_amount !== ""
          ? Number(form.remaining_amount)
          : form.payment_status === "Paid"
            ? 0
            : Math.max(0, net - paidAmount);

      const payload = {
        company_id: form.company_id,
        client_id: form.client_id,
        shares_held: shares,
        dividend_rate: rate,
        dividend_type: form.dividend_type || "Cash",
        gross_dividend: gross,
        tax_amount: tax,
        net_payable: net,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        payment_status: form.payment_status || "Pending",
        payment_date: form.payment_date || null,
        payment_reference: form.payment_reference || null,
        fiscal_year: form.fiscal_year || null,
        bonus_actual: form.bonus_actual ? Number(form.bonus_actual) : null,
        bonus_issued: form.bonus_issued ? Number(form.bonus_issued) : null,
        bonus_fraction: form.bonus_fraction ? Number(form.bonus_fraction) : null,
        after_bonus_kitta: form.after_bonus_kitta ? Number(form.after_bonus_kitta) : null,
        bonus_tax: form.bonus_tax ? Number(form.bonus_tax) : null,
        bank_name: form.client_bank_name || null,
        bank_account_no: form.client_bank_account_no || null,
        lot_name: form.lot_name || null,
      };

      if (editing && editing.client_id) {
        const clientPayload: Record<string, unknown> = {};
        if (form.client_boid !== undefined) clientPayload.boid = normalizeBoid(form.client_boid);
        if (form.client_full_name !== undefined)
          clientPayload.full_name = form.client_full_name || null;
        if (form.client_father_name !== undefined)
          clientPayload.father_name = form.client_father_name || null;
        if (form.client_grandfather_name !== undefined)
          clientPayload.grandfather_name = form.client_grandfather_name || null;
        if (form.client_pan !== undefined) {
          clientPayload.pan_no = form.client_pan || null;
        }
        if (form.client_citizenship !== undefined) {
          clientPayload.citizenship_no = form.client_citizenship || null;
        }
        clientPayload.pan_or_citizenship = form.client_pan || form.client_citizenship || null;
        if (form.client_nid !== undefined) clientPayload.nid_number = form.client_nid || null;
        if (form.client_address !== undefined) clientPayload.address = form.client_address || null;
        if (form.client_district !== undefined)
          clientPayload.district = form.client_district || null;
        if (form.client_phone !== undefined) clientPayload.phone = form.client_phone || null;
        if (form.client_bank_name !== undefined)
          clientPayload.bank_name = form.client_bank_name || null;
        if (form.client_bank_account_no !== undefined)
          clientPayload.bank_account_no = form.client_bank_account_no || null;
        const { error: clientErr } = await supabase
          .from("clients")
          .update(clientPayload as never)
          .eq("id", editing.client_id);
        if (clientErr) throw clientErr;
      }

      if (editing) {
        const { error } = await (supabase as any)
          .from("mutual_fund_payables")
          .update(payload as never)
          .eq("id", editing.id);
        if (error) throw error;
      } else {
        const { error } = await (supabase as any)
          .from("mutual_fund_payables")
          .insert(payload as never);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
      qc.invalidateQueries({ queryKey: ["mutual_fund_payables_totals"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      toast.success(editing ? "Payable & client updated" : "Payable created");
      setOpen(false);
      setEditing(null);
      setForm(emptyForm);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const del = useMutation({
    mutationFn: async (id: string) => {
      if (!canDelete)
        throw new Error("Unauthorized: Only administrators can delete mutual fund payables.");
      const { error } = await (supabase as any).from("mutual_fund_payables").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
      qc.invalidateQueries({ queryKey: ["dashboard-kpis"] });
      toast.success("Payable deleted");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const markPaid = useMutation({
    mutationFn: async () => {
      if (!canWrite)
        throw new Error("Unauthorized: You do not have permission to mark payables as paid.");
      if (!payOpen) return;
      const { error } = await (supabase as any)
        .from("mutual_fund_payables")
        .update({
          payment_status: "Paid",
          payment_date: payDate || new Date().toISOString().slice(0, 10),
          payment_reference: payRef || null,
          paid_amount: payOpen.net_payable,
          remaining_amount: 0,
        })
        .eq("id", payOpen.id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
      qc.invalidateQueries({ queryKey: ["dashboard-kpis"] });
      toast.success("Marked as paid");
      setPayOpen(null);
      setPayRef("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const startNew = () => {
    setEditing(null);
    setForm(emptyForm);
    setOpen(true);
  };

  const startEdit = (p: Payable) => {
    const cl = p.client ?? null;
    setEditing(p);
    setForm({
      company_id: p.company_id ?? "",
      client_id: p.client_id ?? "",
      client_boid: cl?.boid ?? "",
      client_code: cl?.client_code ?? "",
      client_full_name: cl?.full_name ?? "",
      client_father_name: cl?.father_name ?? "",
      client_grandfather_name: cl?.grandfather_name ?? "",
      client_pan:
        cl?.pan_no ??
        (cl?.pan_or_citizenship && String(cl.pan_or_citizenship).length === 9
          ? cl.pan_or_citizenship
          : ""),
      client_citizenship:
        cl?.citizenship_no ??
        (cl?.pan_or_citizenship && String(cl.pan_or_citizenship).length !== 9
          ? cl.pan_or_citizenship
          : ""),
      client_nid: cl?.nid_number ?? "",
      client_address: cl?.address ?? "",
      client_district: cl?.district ?? "",
      client_phone: cl?.phone ?? "",
      client_bank_name: cl?.bank_name ?? "",
      client_bank_account_no: cl?.bank_account_no ?? "",
      shares_held: p.shares_held?.toString() ?? "",
      dividend_rate: p.dividend_rate?.toString() ?? "",
      dividend_type: p.dividend_type ?? "Cash",
      gross_dividend: p.gross_dividend?.toString() ?? "",
      tax_amount: p.tax_amount?.toString() ?? "",
      net_payable: p.net_payable?.toString() ?? "",
      paid_amount: p.paid_amount?.toString() ?? "",
      remaining_amount: p.remaining_amount?.toString() ?? "",
      payment_status: p.payment_status,
      payment_date: p.payment_date ?? "",
      payment_reference: p.payment_reference ?? "",
      bonus_actual: p.bonus_actual?.toString() ?? "",
      bonus_issued: p.bonus_issued?.toString() ?? "",
      bonus_fraction: p.bonus_fraction?.toString() ?? "",
      after_bonus_kitta: p.after_bonus_kitta?.toString() ?? "",
      bonus_tax: p.bonus_tax?.toString() ?? "",
      lot_name: p.lot_name ?? "",
      fiscal_year: p.fiscal_year ?? "",
    });
    setOpen(true);
  };

  const handleExport = async () => {
    const toastId = toast.loading("Fetching all records for export...");
    try {
      const rows = await fetchAllFiltered();
      if (!rows || rows.length === 0) {
        toast.dismiss(toastId);
        toast.info("No records found to export with current filters.");
        return;
      }
      exportToExcel(
        rows.map((p) => {
          const cl = p.client ?? null;
          const c = p.company ?? null;
          const netVal = Number(p.net_payable ?? 0);
          const paidVal =
            p.paid_amount != null
              ? Number(p.paid_amount)
              : p.payment_status === "Paid"
                ? netVal
                : 0;
          const remVal =
            p.remaining_amount != null
              ? Number(p.remaining_amount)
              : p.payment_status === "Paid"
                ? 0
                : Math.max(0, netVal - paidVal);
          return {
            company_code: c?.company_code ?? "",
            company_name: c?.company_name ?? "",
            client_code: cl?.client_code ?? "",
            client_name: cl?.full_name ?? "",
            boid: cl?.boid ?? "",
            holder_type: cl?.holder_type ?? "",
            classification: p.payee_classification || cl?.payee_classification || "",
            pan_or_citizenship: cl?.pan_or_citizenship ?? "",
            bank_name: p.bank_name || cl?.bank_name || "",
            bank_account_no: p.bank_account_no || cl?.bank_account_no || "",
            shares_held: Number(p.shares_held ?? 0),
            dividend_rate: p.dividend_rate,
            dividend_type: p.dividend_type,
            gross_dividend: Math.round(Number(p.gross_dividend ?? 0) * 100) / 100,
            tax_amount: Math.round(Number(p.tax_amount ?? 0) * 100) / 100,
            net_payable: Math.round(netVal * 100) / 100,
            paid_amount: Math.round(paidVal * 100) / 100,
            remaining_amount: Math.round(remVal * 100) / 100,
            payment_status: p.payment_status,
            payment_date: p.payment_date,
            payment_reference: p.payment_reference,
            bonus_actual: p.bonus_actual,
            bonus_issued: p.bonus_issued,
            bonus_fraction: p.bonus_fraction,
            after_bonus_kitta: p.after_bonus_kitta,
            bonus_tax: p.bonus_tax,
            lot_name: p.lot_name,
            fiscal_year: p.fiscal_year,
          };
        }),
        "mutual_fund_payables",
      );
      toast.dismiss(toastId);
      toast.success(`Successfully exported ${rows.length.toLocaleString()} records to Excel.`);
    } catch (err: any) {
      toast.dismiss(toastId);
      toast.error(`Export failed: ${err?.message || err}`);
    }
  };

  const handleImport = async (file: File) => {
    if (!canWrite) {
      toast.error("Unauthorized: You do not have permission to import mutual fund payables.");
      return;
    }
    try {
      type Row = {
        company_code?: string;
        company_id?: string;
        client_code?: string;
        client_boid?: string;
        client_id?: string;
        shares_held?: number | string;
        dividend_rate?: number | string;
        dividend_type?: string;
        gross_dividend?: number | string;
        tax_amount?: number | string;
        net_payable?: number | string;
        payment_status?: string;
        payment_date?: string;
        payment_reference?: string;
        bonus_actual?: number | string;
        bonus_issued?: number | string;
        bonus_fraction?: number | string;
        after_bonus_kitta?: number | string;
        bonus_tax?: number | string;
        bank_name?: string;
        bank_account_no?: string;
        lot_name?: string;
        fiscal_year?: string;
      };
      const rows = await importFromExcel<Row>(file);
      const clean: Record<string, unknown>[] = [];
      const errors: string[] = [];
      rows.forEach((r, i) => {
        const cid =
          r.company_id ||
          (r.company_code ? companyByCode[String(r.company_code).toLowerCase()] : undefined);
        const clid =
          r.client_id ||
          (r.client_code ? clientByCode[String(r.client_code).toLowerCase()] : undefined) ||
          (r.client_boid ? clientByBoid[String(r.client_boid).toLowerCase()] : undefined);
        if (!cid || !clid) {
          errors.push(`Row ${i + 2}: company/client not found`);
          return;
        }
        const shares = r.shares_held != null ? Number(r.shares_held) : 0;
        const rate = r.dividend_rate != null ? Number(r.dividend_rate) : 0;
        const gross =
          r.gross_dividend != null
            ? Number(r.gross_dividend)
            : Math.round(shares * rate * 100) / 100;
        const tax = r.tax_amount != null ? Number(r.tax_amount) : 0;
        const net = r.net_payable != null ? Number(r.net_payable) : Math.max(0, gross - tax);
        clean.push({
          company_id: cid,
          client_id: clid,
          shares_held: shares,
          dividend_rate: rate,
          dividend_type: (r.dividend_type as DividendType) ?? "Cash",
          gross_dividend: gross,
          tax_amount: tax,
          net_payable: net,
          payment_status: (r.payment_status as PaymentStatus) ?? "Pending",
          payment_date: r.payment_date ?? null,
          payment_reference: r.payment_reference ?? null,
          bonus_actual: r.bonus_actual != null ? Number(r.bonus_actual) : null,
          bonus_issued: r.bonus_issued != null ? Number(r.bonus_issued) : null,
          bonus_fraction: r.bonus_fraction != null ? Number(r.bonus_fraction) : null,
          after_bonus_kitta: r.after_bonus_kitta != null ? Number(r.after_bonus_kitta) : null,
          bonus_tax: r.bonus_tax != null ? Number(r.bonus_tax) : null,
          bank_name: r.bank_name ?? null,
          bank_account_no: r.bank_account_no ?? null,
          lot_name: r.lot_name ?? null,
          fiscal_year: r.fiscal_year ?? null,
        });
      });
      if (!clean.length) return toast.error(errors[0] ?? "No valid rows");
      const { error } = await (supabase as any).from("mutual_fund_payables").insert(clean as never);
      if (error) throw error;
      qc.invalidateQueries({ queryKey: ["mutual_fund_payables"] });
      toast.success(
        `Imported ${clean.length} rows${errors.length ? ` (${errors.length} skipped)` : ""}`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    }
  };

  const fmt = (n: number | null | undefined) => fmtNpr(n);

  const previewNet =
    form.net_payable && !Number.isNaN(Number(form.net_payable))
      ? Number(form.net_payable)
      : (Number(form.gross_dividend) || 0) - (Number(form.tax_amount) || 0);

  return (
    <div>
      <PageHeader
        title="Mutual Fund Distribution Payables"
        description="Manage mutual fund scheme distributions, unitholder categories, and automated tax withholding."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={!mfSummary.data?.length}
              onClick={() =>
                SummaryReportService.exportMutualFundSummaryToExcel(
                  mfSummary.data ?? [],
                  "mutual_fund_summary",
                )
              }
            >
              <FileSpreadsheet className="mr-2 h-4 w-4" /> Summary
            </Button>
            <Button variant="outline" size="sm" onClick={handleExport}>
              <Download className="mr-2 h-4 w-4" /> Export
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCalcOpen((v) => !v)}>
              <Calculator className="mr-2 h-4 w-4" />
              Calculator
              {calcOpen ? (
                <ChevronUp className="ml-1 h-3 w-3" />
              ) : (
                <ChevronDown className="ml-1 h-3 w-3" />
              )}
            </Button>
            {canWrite && (
              <>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  ref={fileRef}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImport(f);
                    e.target.value = "";
                  }}
                />
                <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  <Upload className="mr-2 h-4 w-4" /> Import
                </Button>
                <Dialog open={open} onOpenChange={setOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm" onClick={startNew}>
                      <Plus className="mr-2 h-4 w-4" /> New Payable
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col p-0 gap-0">
                    <DialogHeader className="p-6 pb-3 border-b shrink-0">
                      <DialogTitle>
                        {editing ? "Edit Mutual Fund Payable" : "New Mutual Fund Payable"}
                      </DialogTitle>
                    </DialogHeader>
                    <div className="flex-1 overflow-y-auto p-6 space-y-4">
                      {/* Client Details (editable when editing) */}
                      {editing && (
                        <div className="rounded-md border bg-muted/30 p-3 mb-4">
                          <div className="text-xs font-semibold text-muted-foreground mb-2">
                            Client Details
                          </div>
                          <div className="grid gap-3 md:grid-cols-2">
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between">
                                <Label>BOID (16 Digits)</Label>
                                {form.client_boid &&
                                  form.client_boid.length > 0 &&
                                  form.client_boid.length < 16 && (
                                    <span className="text-[10px] text-amber-600 font-mono">
                                      {form.client_boid.length}/16 (will auto-pad)
                                    </span>
                                  )}
                                {form.client_boid && form.client_boid.length === 16 && (
                                  <span className="text-[10px] text-emerald-600 font-mono">
                                    ✓ 16 digits
                                  </span>
                                )}
                              </div>
                              <Input
                                value={form.client_boid}
                                onChange={(e) => {
                                  const clean = e.target.value
                                    .replace(/[^0-9A-Za-z]/g, "")
                                    .slice(0, 16);
                                  setForm({ ...form, client_boid: clean });
                                }}
                                placeholder="13010200..."
                                maxLength={16}
                                className="font-mono"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Client Code</Label>
                              <Input
                                value={form.client_code}
                                disabled
                                onChange={(e) => setForm({ ...form, client_code: e.target.value })}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Full Name</Label>
                              <Input
                                value={form.client_full_name}
                                onChange={(e) =>
                                  setForm({ ...form, client_full_name: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Father's Name</Label>
                              <Input
                                value={form.client_father_name}
                                onChange={(e) =>
                                  setForm({ ...form, client_father_name: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Grandfather's Name</Label>
                              <Input
                                value={form.client_grandfather_name}
                                onChange={(e) =>
                                  setForm({ ...form, client_grandfather_name: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>PAN Number</Label>
                              <Input
                                value={form.client_pan}
                                onChange={(e) => setForm({ ...form, client_pan: e.target.value })}
                                placeholder="9-digit PAN"
                                className="font-mono"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Citizenship Number</Label>
                              <Input
                                value={form.client_citizenship}
                                onChange={(e) =>
                                  setForm({ ...form, client_citizenship: e.target.value })
                                }
                                placeholder="Citizenship No."
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>NID Number (National ID)</Label>
                              <Input
                                value={form.client_nid}
                                onChange={(e) => setForm({ ...form, client_nid: e.target.value })}
                                placeholder="10-digit NID"
                                className="font-mono"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Address</Label>
                              <Input
                                value={form.client_address}
                                onChange={(e) =>
                                  setForm({ ...form, client_address: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>District</Label>
                              <Input
                                value={form.client_district}
                                onChange={(e) =>
                                  setForm({ ...form, client_district: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Phone</Label>
                              <Input
                                value={form.client_phone}
                                onChange={(e) => setForm({ ...form, client_phone: e.target.value })}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Bank Name</Label>
                              <Input
                                value={form.client_bank_name}
                                onChange={(e) =>
                                  setForm({ ...form, client_bank_name: e.target.value })
                                }
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Bank Account No</Label>
                              <Input
                                value={form.client_bank_account_no}
                                onChange={(e) =>
                                  setForm({ ...form, client_bank_account_no: e.target.value })
                                }
                              />
                            </div>
                          </div>
                        </div>
                      )}
                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label>Company *</Label>
                          <Select
                            value={form.company_id}
                            onValueChange={(v) => setForm({ ...form, company_id: v })}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select company" />
                            </SelectTrigger>
                            <SelectContent className="max-h-60 overflow-y-auto">
                              {relevantCompanies.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.company_code} — {c.company_name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Client *</Label>
                          <Select
                            value={form.client_id}
                            onValueChange={(v) => setForm({ ...form, client_id: v })}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select client" />
                            </SelectTrigger>
                            <SelectContent>
                              {clients.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.full_name} {c.boid ? `(${c.boid})` : ""}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Units Held</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={form.shares_held}
                            onChange={(e) => setForm({ ...form, shares_held: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Distribution Rate (%)</Label>
                          <Input
                            type="number"
                            step="0.0001"
                            value={form.dividend_rate}
                            onChange={(e) => setForm({ ...form, dividend_rate: e.target.value })}
                          />
                        </div>
                        <div className="col-span-full flex items-center justify-between text-xs text-muted-foreground pt-1 pb-1">
                          <span>Financial Breakdown (Auto-calculated, or override below)</span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              const units = Number(form.shares_held) || 0;
                              const rate = Number(form.dividend_rate) || 0;
                              const selectedComp = companies.find((c) => c.id === form.company_id);
                              const faceVal = Number(selectedComp?.face_value || 10);
                              const gross =
                                form.gross_dividend && (!units || !rate)
                                  ? Number(form.gross_dividend) || 0
                                  : Math.round(units * faceVal * (rate / 100) * 100) / 100;
                              const selectedClient = clients.find((c) => c.id === form.client_id);
                              const classification =
                                investorCategoryToClassification(
                                  selectedClient?.payee_classification,
                                ) ?? "NATURAL_PERSON";
                              const ruleRate = getTaxRateFromRules(
                                mfRules ?? [],
                                "MUTUAL_FUND",
                                classification,
                              );
                              const taxRate =
                                ruleRate != null
                                  ? ruleRate
                                  : classification === "TAX_EXEMPT"
                                    ? 0
                                    : classification === "NATURAL_PERSON"
                                      ? 0.05
                                      : 0.15;
                              const tax = Math.round(gross * taxRate * 100) / 100;
                              const net = Math.round((gross - tax) * 100) / 100;
                              setForm((f) => ({
                                ...f,
                                gross_dividend: gross > 0 ? String(gross) : f.gross_dividend,
                                tax_amount: String(tax),
                                net_payable: String(net),
                              }));
                            }}
                            className="text-xs"
                          >
                            Recompute 5%/15% TDS
                          </Button>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Gross Distribution</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={form.gross_dividend}
                            onChange={(e) => setForm({ ...form, gross_dividend: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Tax Amount</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={form.tax_amount}
                            onChange={(e) => setForm({ ...form, tax_amount: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Net Payable</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={form.net_payable}
                            placeholder={String(previewNet || "")}
                            onChange={(e) => setForm({ ...form, net_payable: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Fiscal Year</Label>
                          <Input
                            placeholder="2081/82"
                            value={form.fiscal_year}
                            inputMode="numeric"
                            onChange={(e) => {
                              const nextValue = e.target.value.replace(/[^0-9/]/g, "").slice(0, 9);
                              setForm({ ...form, fiscal_year: nextValue });
                            }}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Payment Status</Label>
                          <Select
                            value={form.payment_status}
                            onValueChange={(v) =>
                              setForm({ ...form, payment_status: v as PaymentStatus })
                            }
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="Pending">Pending</SelectItem>
                              <SelectItem value="Partial">Partial</SelectItem>
                              <SelectItem value="Paid">Paid</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Payment Date</Label>
                          <Input
                            type="date"
                            value={form.payment_date}
                            onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5 md:col-span-2">
                          <Label>Payment Reference</Label>
                          <Input
                            value={form.payment_reference}
                            onChange={(e) =>
                              setForm({ ...form, payment_reference: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1.5 md:col-span-2">
                          <Label>Bank Name</Label>
                          <Input
                            value={form.client_bank_name}
                            onChange={(e) => setForm({ ...form, client_bank_name: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1.5 md:col-span-2">
                          <Label>Bank Account No</Label>
                          <Input
                            value={form.client_bank_account_no}
                            onChange={(e) =>
                              setForm({ ...form, client_bank_account_no: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Lot Name</Label>
                          <Input
                            value={form.lot_name}
                            onChange={(e) => setForm({ ...form, lot_name: e.target.value })}
                          />
                        </div>
                      </div>
                    </div>
                    <DialogFooter className="p-4 border-t bg-muted/20 shrink-0 flex justify-end gap-2">
                      <Button
                        variant="outline"
                        onClick={() => {
                          setOpen(false);
                          setEditing(null);
                        }}
                      >
                        Cancel
                      </Button>
                      <Button
                        disabled={upsert.isPending || !form.company_id || !form.client_id}
                        onClick={() => upsert.mutate()}
                      >
                        {editing ? "Save changes" : "Create"}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </>
            )}
          </>
        }
      />

      {calcOpen && (
        <Card className="mb-4 bg-muted/20 border-primary/20">
          <CardHeader className="pb-3 border-b bg-muted/40">
            <CardTitle className="flex items-center text-sm font-semibold tracking-tight">
              <Calculator className="mr-2 h-4 w-4 text-primary" />
              Scheme Distribution Calculation Engine
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 grid gap-4 lg:grid-cols-2">
            <div className="grid gap-4 sm:grid-cols-3 bg-card p-4 rounded-lg border shadow-sm">
              <div className="space-y-1.5">
                <Label>Units Held</Label>
                <Input
                  type="number"
                  placeholder="e.g. 5000"
                  value={calcUnits}
                  onChange={(e) => setCalcUnits(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Face Value / Unit (Rs)</Label>
                <Input
                  type="number"
                  value={calcFaceValue}
                  onChange={(e) => setCalcFaceValue(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Rate {calcRateIsPerUnit ? "(Rs/Unit)" : "(%)"}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    value={calcRate}
                    onChange={(e) => setCalcRate(e.target.value)}
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    className="shrink-0 h-9 w-9"
                    onClick={() => setCalcRateIsPerUnit(!calcRateIsPerUnit)}
                    title="Toggle % or Rs per unit"
                  >
                    <span className="text-xs">{calcRateIsPerUnit ? "Rs" : "%"}</span>
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Tax Status</Label>
                <Select value={calcTaxCategory} onValueChange={(v: any) => setCalcTaxCategory(v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="TAX_EXEMPTED">Tax Exempted (0%)</SelectItem>
                    <SelectItem value="PUBLIC">Public Individual (5%)</SelectItem>
                    <SelectItem value="INSTITUTION">Institution (15%)</SelectItem>
                    <SelectItem value="CUSTOM">Custom %</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {calcTaxCategory === "CUSTOM" && (
                <div className="space-y-1.5">
                  <Label>Custom Tax %</Label>
                  <Input
                    type="number"
                    step="0.5"
                    value={calcCustomTds}
                    onChange={(e) => setCalcCustomTds(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="bg-primary/5 p-4 rounded-lg border border-primary/10 flex flex-col justify-center">
              {calcResult ? (
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between border-b pb-1">
                    <span className="text-muted-foreground">Total Units / Investment Value</span>
                    <span className="font-medium">
                      {fmt(Number(calcUnits))} Units (Rs. {fmt(calcResult.totalPrincipal)})
                    </span>
                  </div>
                  <div className="flex justify-between border-b pb-1">
                    <span className="text-muted-foreground">Gross Distribution</span>
                    <span className="font-medium text-blue-600">Rs. {fmt(calcResult.gross)}</span>
                  </div>
                  <div className="flex justify-between border-b pb-1">
                    <span className="text-muted-foreground">TDS Tax Rate</span>
                    <span className="font-medium">
                      {(calcResult.tdsRate * 100).toFixed(2)}%
                      {calcTaxCategory === "TAX_EXEMPTED" && (
                        <Badge
                          variant="secondary"
                          className="ml-2 text-[10px] bg-emerald-100 text-emerald-700"
                        >
                          Tax Exempt
                        </Badge>
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between border-b pb-1">
                    <span className="text-muted-foreground">Tax Amount</span>
                    <span className="font-medium text-destructive">Rs. {fmt(calcResult.tax)}</span>
                  </div>
                  <div className="flex justify-between pt-2">
                    <span className="font-semibold">Net Distribution Payable</span>
                    <span className="font-bold text-lg text-emerald-600">
                      Rs. {fmt(calcResult.net)}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-center text-muted-foreground h-full flex flex-col items-center justify-center">
                  <Calculator className="w-8 h-8 opacity-20 mb-2" />
                  <p>Enter unit details and dividend rate to compute distribution breakdown</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="mb-4 grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Card className="border-border/60 shadow-sm hover:shadow transition-shadow">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                Total Units Held
              </div>
              <div className="text-xl font-bold font-mono tracking-tight mt-1">
                {(totals.units ?? 0).toLocaleString()}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1">
                <span>{(totals.count ?? 0).toLocaleString()} records ·</span>
                <span className="text-emerald-600 font-medium">
                  {totals.paidCount ?? 0} Settled
                </span>
                {(totals.partialCount ?? 0) > 0 && (
                  <>
                    <span>·</span>
                    <span className="text-amber-600 font-medium">
                      {totals.partialCount} Partial
                    </span>
                  </>
                )}
                <span>·</span>
                <span>{totals.pendingCount ?? 0} Pending</span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <Users className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/60 shadow-sm hover:shadow transition-shadow">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                Gross Distribution Pool
              </div>
              <div className="text-xl font-bold font-mono tracking-tight mt-1">
                NPR {fmt(totals.gross)}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                Gross pre-tax distribution entitlement
              </div>
            </div>
            <div className="h-10 w-10 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-600 shrink-0">
              <Coins className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/60 shadow-sm hover:shadow transition-shadow">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                TDS Tax Withheld
              </div>
              <div className="text-xl font-bold font-mono tracking-tight mt-1 text-rose-600 dark:text-rose-400">
                NPR {fmt(totals.tax)}
              </div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                Statutory distribution tax withholding
              </div>
            </div>
            <div className="h-10 w-10 rounded-full bg-rose-500/10 flex items-center justify-center text-rose-600 shrink-0">
              <Receipt className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/60 shadow-sm hover:shadow transition-shadow">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                Net Distribution Payable
              </div>
              <div className="text-xl font-bold font-mono tracking-tight mt-1 text-foreground">
                NPR {fmt(totals.net)}
              </div>
              <div className="text-[11px] mt-0.5 flex flex-wrap items-center gap-1.5 font-mono">
                <span className="text-emerald-600 font-medium">
                  Disbursed: NPR {fmt(totals.disbursed ?? 0)}
                </span>
                <span className="text-muted-foreground font-sans">·</span>
                <span className="text-rose-600 font-medium">
                  Remaining: NPR {fmt(totals.remaining ?? 0)}
                </span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-600 shrink-0">
              <Wallet className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ─── Mutual Fund Distribution Summary Card ─────────────────────────── */}
      <Card className="mb-6 border-primary/20 shadow-xs overflow-hidden">
        <CardHeader className="p-4 sm:p-5 bg-card border-b flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-base font-semibold tracking-tight text-foreground">
                  Mutual Fund Scheme Distribution Summary
                </CardTitle>
                <Badge
                  variant="outline"
                  className="font-mono text-[11px] bg-muted/50 border-border"
                >
                  {companyFilter === "all"
                    ? "All Schemes"
                    : companies.find((c) => c.id === companyFilter)?.company_code ||
                      "Selected"}{" "}
                  {fyFilter !== "all" ? `• FY ${fyFilter}` : ""}
                </Badge>
                <Badge variant="secondary" className="text-[10px] uppercase font-semibold">
                  CDS &amp; Regulatory Format
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground leading-normal">
                Scheme capital and distribution breakdown categorized by unitholder tax class
                (Natural Persons, Institutions, Tax-Exempt Funds)
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start lg:self-center">
            <Button
              variant="outline"
              size="sm"
              className="h-8.5 text-xs font-medium shadow-xs hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/40"
              onClick={() =>
                SummaryReportService.exportMutualFundSummaryToExcel(
                  mfSummary.data ?? [],
                  `${companies.find((c) => c.id === companyFilter)?.company_code || "Mutual_Fund"}_Summary`,
                )
              }
              disabled={!mfSummary.data?.length}
            >
              <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
              Export Excel
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8.5 text-xs font-medium shadow-xs hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40"
              onClick={() =>
                SummaryReportService.exportMutualFundSummaryToPdf(
                  mfSummary.data ?? [],
                  companies.find((c) => c.id === companyFilter)?.company_name ||
                    "Mutual Fund Distribution",
                  `${companies.find((c) => c.id === companyFilter)?.company_code || "All Schemes"} — FY ${fyFilter !== "all" ? fyFilter : "All"}`,
                )
              }
              disabled={!mfSummary.data?.length}
            >
              <FileText className="mr-1.5 h-3.5 w-3.5 text-rose-600" />
              Export PDF
            </Button>
          </div>
        </CardHeader>

        {/* ─── Dedicated Toolbar / Filter Ribbon ─── */}
        <div className="p-3.5 sm:px-4 bg-muted/20 border-b flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                Scheme:
              </span>
              <Select
                value={companyFilter}
                onValueChange={(v) => {
                  setCompanyFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-44 text-xs bg-background shadow-2xs">
                  <SelectValue placeholder="Scheme: All" />
                </SelectTrigger>
                <SelectContent className="max-h-60 overflow-y-auto">
                  <SelectItem value="all">All Schemes</SelectItem>
                  {relevantCompanies.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.company_code} — {c.company_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                FY:
              </span>
              <Select
                value={fyFilter}
                onValueChange={(v) => {
                  setFyFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-28 text-xs bg-background shadow-2xs">
                  <SelectValue placeholder="All FY" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All FY</SelectItem>
                  {fiscalYears.map((fy) => (
                    <SelectItem key={fy} value={fy}>
                      {fy}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Period Quick Presets */}
            <div className="flex items-center gap-0.5 bg-background border rounded-md p-0.5 shadow-2xs">
              <span className="text-[11px] text-muted-foreground font-medium px-2 whitespace-nowrap">
                Period:
              </span>
              {(["3M", "6M", "9M", "12M"] as PeriodPreset[]).map((p) => {
                const days = STANDARD_PERIODS[p].days;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      setPeriodPreset(p);
                      const end = new Date();
                      const start = new Date();
                      start.setDate(end.getDate() - days);
                      setFromDateFilter(start.toISOString().slice(0, 10));
                      setToDateFilter(end.toISOString().slice(0, 10));
                      setPage(1);
                    }}
                    className={`text-[11px] font-medium px-2 py-0.5 rounded transition-all whitespace-nowrap ${
                      periodPreset === p
                        ? "bg-primary text-primary-foreground font-semibold shadow-2xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted/70"
                    }`}
                  >
                    {p}
                  </button>
                );
              })}
            </div>

            {/* Date Range Search */}
            <div className="flex items-center gap-1.5 bg-background border rounded-md px-2.5 py-0.5 h-8 text-xs shadow-2xs">
              <span className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                From:
              </span>
              <input
                type="date"
                value={fromDateFilter}
                onChange={(e) => {
                  setFromDateFilter(e.target.value);
                  setPeriodPreset("CUSTOM");
                  setPage(1);
                }}
                className="w-[125px] shrink-0 bg-transparent text-xs outline-none font-mono"
              />
              <span className="text-muted-foreground/40 font-light">|</span>
              <span className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                To:
              </span>
              <input
                type="date"
                value={toDateFilter}
                onChange={(e) => {
                  setToDateFilter(e.target.value);
                  setPeriodPreset("CUSTOM");
                  setPage(1);
                }}
                className="w-[125px] shrink-0 bg-transparent text-xs outline-none font-mono"
              />
              {(fromDateFilter || toDateFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDateFilter("");
                    setToDateFilter("");
                    setPeriodPreset("ALL");
                    setPage(1);
                  }}
                  className="ml-1 text-[11px] text-destructive hover:underline font-semibold shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-muted/80 text-foreground font-semibold border-b border-border divide-x divide-border">
                <th className="py-2.5 px-3 text-center w-12 text-[11px]">S.N.</th>
                <th className="py-2.5 px-3 text-[11px]">Unitholder Category</th>
                <th className="py-2.5 px-3 text-right text-[11px]">Unitholders</th>
                <th className="py-2.5 px-3 text-right text-[11px]">Units Held (Kitta)</th>
                <th className="py-2.5 px-3 text-right text-[11px]">Gross Distribution</th>
                <th className="py-2.5 px-3 text-right text-[11px]">TDS Tax Withheld</th>
                <th className="py-2.5 px-3 text-right text-[11px] bg-emerald-100/70 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200">
                  Net Distribution Payable
                </th>
                <th className="py-2.5 px-3 text-right text-[11px]">Composition %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border font-mono">
              {mfSummary.isLoading ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-8 text-center text-muted-foreground font-sans text-xs"
                  >
                    Loading summary…
                  </td>
                </tr>
              ) : !mfSummary.data || mfSummary.data.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-8 text-center text-muted-foreground font-sans text-xs"
                  >
                    No mutual fund payables for the selected scheme / fiscal year filter.
                  </td>
                </tr>
              ) : (
                mfSummary.data.map((row) => (
                  <tr
                    key={row.type}
                    className="hover:bg-muted/30 transition-colors divide-x divide-border"
                  >
                    <td className="py-2 px-3 text-center text-muted-foreground">{row.sn}</td>
                    <td className="py-2 px-3 font-semibold font-sans">{row.type}</td>
                    <td className="py-2 px-3 text-right">{fmt(row.transaction_count)}</td>
                    <td className="py-2 px-3 text-right font-medium">{fmt(row.kitta)}</td>
                    <td className="py-2 px-3 text-right">{fmt(row.gross)}</td>
                    <td className="py-2 px-3 text-right">{fmt(row.tax)}</td>
                    <td className="py-2 px-3 text-right font-bold bg-emerald-50/70 text-emerald-950 dark:bg-emerald-950/30 dark:text-emerald-200">
                      {fmt(row.net)}
                    </td>
                    <td className="py-2 px-3 text-right font-sans font-medium">
                      {(row.composition ?? 0).toFixed(2)}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {mfSummary.data && mfSummary.data.length > 0 && (
              <tfoot>
                <tr className="bg-muted/90 font-bold border-t-2 border-b-2 border-foreground/30 divide-x divide-border font-mono">
                  <td className="py-2.5 px-3 text-center"></td>
                  <td className="py-2.5 px-3 font-sans uppercase">TOTAL</td>
                  <td className="py-2.5 px-3 text-right">
                    {fmt(mfSummary.data.reduce((a, r) => a + r.transaction_count, 0))}
                  </td>
                  <td className="py-2.5 px-3 text-right">{fmt(mfTotal.kitta)}</td>
                  <td className="py-2.5 px-3 text-right">{fmt(mfTotal.gross)}</td>
                  <td className="py-2.5 px-3 text-right">{fmt(mfTotal.tax)}</td>
                  <td className="py-2.5 px-3 text-right bg-emerald-100 text-emerald-950 dark:bg-emerald-900/60 dark:text-emerald-200">
                    {fmt(mfTotal.net)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-sans">100.00%</td>
                </tr>
              </tfoot>
            )}
          </table>
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-sm overflow-hidden">
        <CardHeader className="py-3 px-4 bg-muted/20 border-b flex flex-row items-center justify-between space-y-0">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-primary" />
            <CardTitle className="text-sm font-semibold tracking-tight">
              Mutual Fund Distribution Payables Register &amp; Disbursements
            </CardTitle>
            <Badge variant="outline" className="font-mono text-[11px] bg-background">
              {pageResult.count.toLocaleString()} Records
            </Badge>
          </div>
          <div className="text-xs text-muted-foreground">
            Showing <span className="font-semibold text-foreground">{pageItems.length}</span> of{" "}
            <span className="font-semibold text-foreground">
              {pageResult.count.toLocaleString()}
            </span>{" "}
            payable records
          </div>
        </CardHeader>
        <CardContent className="p-4">
          <div className="mb-4 flex flex-col gap-3">
            {/* Quick Scheme Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5 pb-1">
              <Button
                variant={companyFilter === "all" ? "default" : "outline"}
                size="sm"
                className="h-7 text-xs px-2.5 font-medium"
                onClick={() => setCompanyFilter("all")}
              >
                All Schemes ({(totals.count ?? 0).toLocaleString()})
              </Button>
              {relevantCompanies.map((c) => (
                <Button
                  key={c.id}
                  variant={companyFilter === c.id ? "default" : "outline"}
                  size="sm"
                  className="h-7 text-xs px-2.5 font-medium"
                  onClick={() => setCompanyFilter(c.id)}
                >
                  <Building2 className="mr-1 h-3 w-3" />
                  {c.company_name} ({c.company_code})
                </Button>
              ))}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search scheme, client, BOID, bank…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9 h-9 text-xs bg-background"
                />
              </div>

              <Select value={companyFilter} onValueChange={setCompanyFilter}>
                <SelectTrigger className="h-9 text-xs bg-background">
                  <SelectValue placeholder="All schemes" />
                </SelectTrigger>
                <SelectContent className="max-h-60 overflow-y-auto">
                  <SelectItem value="all">All Schemes / Funds</SelectItem>
                  {relevantCompanies.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.company_code} — {c.company_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={classFilter} onValueChange={setClassFilter}>
                <SelectTrigger className="h-9 text-xs bg-background">
                  <SelectValue placeholder="All Classes" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Classes / Categories</SelectItem>
                  <SelectItem value="PUBLIC">Public (Natural Person)</SelectItem>
                  <SelectItem value="INSTITUTION">Institution (Legal Person)</SelectItem>
                  <SelectItem value="TAX_EXEMPT">Tax Exempted (Mutual Fund)</SelectItem>
                  <SelectItem value="PROMOTER">Promoter</SelectItem>
                  <SelectItem value="LOCAL">Local</SelectItem>
                </SelectContent>
              </Select>

              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="h-9 text-xs bg-background">
                  <SelectValue placeholder="All statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="Pending">Pending</SelectItem>
                  <SelectItem value="Partial">Partial</SelectItem>
                  <SelectItem value="Paid">Paid</SelectItem>
                </SelectContent>
              </Select>

              <Select value={fyFilter} onValueChange={setFyFilter}>
                <SelectTrigger className="h-9 text-xs bg-background">
                  <SelectValue placeholder="All fiscal years" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All fiscal years</SelectItem>
                  {fiscalYears.map((fy) => (
                    <SelectItem key={fy} value={fy}>
                      {fy}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Date Filters & Quick Reset */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 bg-muted/40 border rounded-md px-2.5 h-8 text-xs">
                  <span className="text-[11px] text-muted-foreground font-medium">From:</span>
                  <input
                    type="date"
                    value={fromDateFilter}
                    onChange={(e) => {
                      setFromDateFilter(e.target.value);
                      setPage(1);
                    }}
                    className="w-[125px] shrink-0 bg-transparent text-xs outline-none font-mono"
                  />
                  <span className="text-muted-foreground/40 font-light">|</span>
                  <span className="text-[11px] text-muted-foreground font-medium ml-1">To:</span>
                  <input
                    type="date"
                    value={toDateFilter}
                    onChange={(e) => {
                      setToDateFilter(e.target.value);
                      setPage(1);
                    }}
                    className="w-[125px] shrink-0 bg-transparent text-xs outline-none font-mono"
                  />
                </div>
                {(fromDateFilter ||
                  toDateFilter ||
                  search ||
                  statusFilter !== "all" ||
                  companyFilter !== "all" ||
                  fyFilter !== "all" ||
                  classFilter !== "all") && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                      setCompanyFilter("all");
                      setFyFilter("all");
                      setClassFilter("all");
                      setFromDateFilter("");
                      setToDateFilter("");
                      setPage(1);
                    }}
                    className="h-8 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5 mr-1" /> Reset Filters
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-md border bg-card overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableHead className="font-semibold whitespace-nowrap w-[11%] min-w-[105px]">
                    Scheme / Fund
                  </TableHead>
                  <TableHead className="font-semibold whitespace-nowrap w-[18%] min-w-[155px]">
                    Unitholder &amp; BOID
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[6%] min-w-[55px]">
                    Units
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[5%] min-w-[50px]">
                    Rate %
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[8%] min-w-[75px]">
                    Gross (NPR)
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[7%] min-w-[65px]">
                    TDS Tax
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[8%] min-w-[75px]">
                    Net Distribution
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[7%] min-w-[70px]">
                    Paid
                  </TableHead>
                  <TableHead className="text-center font-semibold whitespace-nowrap w-[7%] min-w-[70px]">
                    Remaining
                  </TableHead>
                  <TableHead className="font-semibold whitespace-nowrap w-[12%] min-w-[125px]">
                    Bank Details
                  </TableHead>
                  <TableHead className="font-semibold whitespace-nowrap w-[11%] min-w-[100px]">
                    Status &amp; FY
                  </TableHead>
                  <TableHead className="text-right font-semibold whitespace-nowrap w-[6%] min-w-[65px]">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isListError ? (
                  <TableRow>
                    <TableCell colSpan={12} className="py-12 text-center text-destructive">
                      Failed to load mutual fund payables:{" "}
                      {(listError as Error)?.message || "Database query timed out"}
                    </TableCell>
                  </TableRow>
                ) : isLoading && pageItems.length === 0 ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <TableRow key={`mf-skeleton-${i}`}>
                      {Array.from({ length: 12 }).map((__, j) => (
                        <TableCell key={j}>
                          <div className="h-4 w-full animate-pulse rounded bg-muted" />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : pageItems.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={12} className="py-12 text-center text-muted-foreground">
                      No mutual fund payables.
                    </TableCell>
                  </TableRow>
                ) : (
                  pageItems.map((payable) => {
                    const c = payable.company ?? null;
                    const cl = payable.client ?? null;
                    const netVal = Number(payable.net_payable ?? 0);
                    const paidVal =
                      payable.paid_amount != null
                        ? Number(payable.paid_amount)
                        : payable.payment_status === "Paid"
                          ? netVal
                          : 0;
                    const remVal =
                      payable.remaining_amount != null
                        ? Number(payable.remaining_amount)
                        : payable.payment_status === "Paid"
                          ? 0
                          : Math.max(0, netVal - paidVal);
                    return (
                      <TableRow key={payable.id} className="hover:bg-muted/30 transition-colors">
                        {/* 1. Scheme / Fund */}
                        <TableCell className="py-2 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-muted/80 text-foreground border border-border/50">
                              {c?.company_code || "MF"}
                            </span>
                          </div>
                          <div
                            className="text-[11px] text-muted-foreground truncate max-w-[140px] mt-0.5"
                            title={c?.company_name || undefined}
                          >
                            {c?.company_name || "—"}
                          </div>
                        </TableCell>

                        {/* 2. Unitholder & BOID */}
                        <TableCell className="py-2 px-2">
                          <div
                            className="font-medium text-xs text-foreground truncate max-w-[185px]"
                            title={cl?.full_name ?? undefined}
                          >
                            {cl?.full_name ?? "—"}
                          </div>
                          <div className="mt-0.5">
                            {cl?.boid ? (
                              <button
                                type="button"
                                className="font-mono text-[11px] font-semibold text-primary hover:underline cursor-pointer block leading-none"
                                onClick={() => setSelectedStatementBoid(cl.boid)}
                                title="Click to view full statement"
                              >
                                {cl.boid}
                              </button>
                            ) : (
                              <span className="font-mono text-[11px] text-muted-foreground block leading-none">
                                —
                              </span>
                            )}
                          </div>
                          {cl?.father_name && (
                            <div
                              className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5 block max-w-[185px]"
                              title={`s/o ${cl.father_name}`}
                            >
                              s/o {cl.father_name}
                            </div>
                          )}
                        </TableCell>

                        {/* 3. Units Held */}
                        <TableCell className="text-center font-mono font-semibold text-primary whitespace-nowrap text-xs py-2 px-2">
                          {payable.shares_held || payable.after_bonus_kitta || cl?.kitta
                            ? (
                                payable.shares_held ||
                                payable.after_bonus_kitta ||
                                cl?.kitta
                              )?.toLocaleString()
                            : "—"}
                        </TableCell>

                        {/* 4. Rate % */}
                        <TableCell className="text-center font-mono whitespace-nowrap text-xs py-2 px-2">
                          {payable.dividend_rate ? `${payable.dividend_rate}%` : "—"}
                        </TableCell>

                        {/* 5. Gross Distribution */}
                        <TableCell className="text-center font-mono whitespace-nowrap text-xs py-2 px-2">
                          {fmt(payable.gross_dividend)}
                        </TableCell>

                        {/* 6. TDS Tax Amount */}
                        <TableCell className="text-center font-mono text-amber-600 dark:text-amber-400 whitespace-nowrap text-xs py-2 px-2">
                          {fmt(payable.tax_amount)}
                        </TableCell>

                        {/* 7. Net Distribution */}
                        <TableCell className="text-center font-mono font-bold text-foreground whitespace-nowrap text-xs py-2 px-2">
                          {fmt(payable.net_payable)}
                        </TableCell>

                        {/* 8. Paid Amount */}
                        <TableCell className="text-center font-mono font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap text-xs py-2 px-2">
                          {fmt(paidVal)}
                        </TableCell>

                        {/* 9. Remaining Amount */}
                        <TableCell
                          className={`text-center font-mono font-semibold whitespace-nowrap text-xs py-2 px-2 ${
                            remVal > 0
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-muted-foreground"
                          }`}
                        >
                          {fmt(remVal)}
                        </TableCell>

                        {/* 10. Bank Details */}
                        <TableCell className="py-2 px-2">
                          {payable.bank_name || cl?.bank_name ? (
                            <div className="max-w-[160px]">
                              <div
                                className="text-[11px] font-medium truncate"
                                title={payable.bank_name || cl?.bank_name || undefined}
                              >
                                {payable.bank_name || cl?.bank_name}
                              </div>
                              {(payable.bank_account_no || cl?.bank_account_no) && (
                                <div
                                  className="font-mono text-[10px] text-muted-foreground truncate"
                                  title={
                                    payable.bank_account_no || cl?.bank_account_no || undefined
                                  }
                                >
                                  {payable.bank_account_no || cl?.bank_account_no}
                                </div>
                              )}
                              {(() => {
                                const accNo = payable.bank_account_no || cl?.bank_account_no;
                                const bName = payable.bank_name || cl?.bank_name;
                                if (!accNo) return null;
                                const bCheck = validateNepaliBankAccount(bName, accNo);
                                if (!bCheck.isValid && bCheck.warning) {
                                  return (
                                    <div
                                      className="text-[9px] text-rose-500 font-medium truncate mt-0.5"
                                      title={bCheck.warning}
                                    >
                                      ⚠ {bCheck.warning}
                                    </div>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </TableCell>

                        {/* 11. Status & FY */}
                        <TableCell className="py-2 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge
                              variant={
                                payable.payment_status === "Paid"
                                  ? "default"
                                  : (payable as any).remarks?.includes("Rejected")
                                    ? "destructive"
                                    : "outline"
                              }
                              className={
                                payable.payment_status === "Paid"
                                  ? "bg-emerald-600 hover:bg-emerald-700 text-white text-[10px]"
                                  : payable.payment_status === "Partial"
                                    ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border-amber-300 text-[10px]"
                                    : "text-[10px]"
                              }
                            >
                              {payable.payment_status}
                            </Badge>
                            {payable.fiscal_year && (
                              <span className="font-mono text-[10px] text-muted-foreground font-medium">
                                FY {payable.fiscal_year}
                              </span>
                            )}
                            {Number(payable.gross_dividend || 0) >= 25000 &&
                              !(
                                cl?.pan_or_citizenship &&
                                /^\d{9}$/.test(cl.pan_or_citizenship.trim())
                              ) && (
                                <Badge
                                  variant="outline"
                                  className="text-[9px] px-1 py-0 text-amber-700 border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-300"
                                  title="Nepal Income Tax Act 2058: Payments >= NPR 25,000 require PAN for IRD e-TDS credit"
                                >
                                  PAN Req
                                </Badge>
                              )}
                          </div>
                          {payable.payment_date && (
                            <div className="mt-1">
                              <DualDate date={payable.payment_date} />
                            </div>
                          )}
                          {(payable as any).remarks && (
                            <div
                              className={`text-[10px] max-w-[140px] truncate mt-0.5 ${(payable as any).remarks.includes("Rejected") ? "text-destructive font-medium" : "text-muted-foreground"}`}
                              title={(payable as any).remarks}
                            >
                              {(payable as any).remarks}
                            </div>
                          )}
                        </TableCell>

                        {/* 12. Actions */}
                        <TableCell className="py-2 px-2 text-right whitespace-nowrap">
                          {canWrite && (
                            <div className="flex justify-end gap-1">
                              {payable.payment_status !== "Paid" && (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => setPayOpen(payable)}
                                  title="Mark paid"
                                  className="h-7 w-7 hover:bg-emerald-50"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                </Button>
                              )}
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() => startEdit(payable)}
                                className="h-7 w-7 hover:bg-blue-50"
                                title="Edit payable"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              {canDelete && (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => del.mutate(payable.id)}
                                  className="h-7 w-7 hover:bg-red-50"
                                  title="Delete Payable (Admin Only)"
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                </Button>
                              )}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
            {pageResult.count > 0 && (
              <div className="flex items-center justify-between border-t px-4 py-3">
                <div className="text-sm text-muted-foreground">
                  Showing {(safePage - 1) * pageSize + 1} to{" "}
                  {Math.min(safePage * pageSize, pageResult.count)} of {pageResult.count} records
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="h-8 rounded border bg-background px-2 text-sm"
                  >
                    <option value="10">10 / page</option>
                    <option value="25">25 / page</option>
                    <option value="50">50 / page</option>
                  </select>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setPage(1)}
                    disabled={safePage === 1}
                  >
                    <ChevronsLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={safePage === 1}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="text-sm text-muted-foreground px-2">
                    {safePage} / {totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage === totalPages}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setPage(totalPages)}
                    disabled={safePage === totalPages}
                  >
                    <ChevronsRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <MarkPaidDialog
        open={Boolean(payOpen)}
        onClose={() => setPayOpen(null)}
        payDate={payDate}
        setPayDate={setPayDate}
        payRef={payRef}
        setPayRef={setPayRef}
        isPending={markPaid.isPending}
        onConfirm={() => markPaid.mutate()}
        confirmLabel="Mark Paid"
      />

      <ShareholderStatementDialog
        boid={selectedStatementBoid}
        open={Boolean(selectedStatementBoid)}
        onOpenChange={(openState) => {
          if (!openState) setSelectedStatementBoid(null);
        }}
      />
    </div>
  );
}
