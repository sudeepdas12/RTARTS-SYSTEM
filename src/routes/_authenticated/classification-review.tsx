import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "@/hooks/use-debounce";
import { PageHeader } from "@/components/page-header";
import { NepaliText } from "@/components/nepali-text";
import { formatNepaliDisplayText } from "@/lib/nepali-display";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ClassificationExplainabilityDialog } from "@/components/classification/classification-explainability-dialog";
import { CategoryFilterPopover } from "@/components/classification/category-filter-popover";
import {
  BulkImpactConfirmDialog,
  type BulkImpactSampleRow,
} from "@/components/classification/bulk-impact-confirm-dialog";
import { RecentBatchesDialog } from "@/components/classification/recent-batches-dialog";
import {
  ClipboardCheck,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  Building2,
  CheckCircle2,
  UserCheck,
  Sparkles,
  History,
  Layers,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import {
  adminListReviewClients,
  adminConfirmClientClassification,
  adminPreviewClassificationImpact,
  adminBulkConfirmClassifications,
  adminListRecentClassificationBatches,
  adminRollbackClassificationBatch,
  adminListTaxExceptions,
  adminRecomputePayable,
  adminRecomputeAllPayables,
  adminFixMisclassifiedNaturalPersons,
  type PayeeClassification,
  type PayeeSegment,
  type ClassificationBatchItem,
  type ClassificationImpactPreview,
} from "@/lib/classification-review.functions";
import { exportToExcel } from "@/lib/xlsx-utils";
import { useAuth } from "@/hooks/use-auth";
import {
  buildCategorySummaries,
  detectBulkClassificationConflicts,
  redactSensitiveText,
  triageClassificationQueue,
  type BulkConflictReport,
  type CategorySummaryItem,
  type ClassificationTriageProposal,
  type TriageBucket,
} from "@/lib/services/hitl-triage-agent.service";
import { runHitlAiAdvisory, type HitlAdvisoryResponse } from "@/lib/hitl-triage.functions";

export const Route = createFileRoute("/_authenticated/classification-review")({
  component: ClassificationReviewPage,
});

type BucketFilter = "ALL" | TriageBucket;
type IdFilter = "all" | "with_id" | "missing_id";

interface StagedBatchPlan {
  title: string;
  description: string;
  source: string;
  items: ClassificationBatchItem[];
  sampleRows: BulkImpactSampleRow[];
  conflictReport: BulkConflictReport;
}

const CLASSIFICATION_OPTIONS: { value: PayeeClassification; label: string }[] = [
  { value: "NATURAL_PERSON", label: "Natural Person (Public / Individual)" },
  { value: "PUBLIC_LEGAL_PERSON", label: "Public Legal Person (Semi-Govt / Statutory)" },
  { value: "COMPANY_INSTITUTION", label: "Legal Person (Institution / Company)" },
  { value: "TAX_EXEMPT", label: "Tax Exempted (Mutual Fund / Retirement Fund)" },
];

const SEGMENT_OPTIONS = [
  { value: "", label: "— Segment: None —" },
  { value: "PUBLIC", label: "Public" },
  { value: "PROMOTER", label: "Promoter" },
  { value: "LOCAL", label: "Local Affected" },
  { value: "EMPLOYEE", label: "Employee / Staff" },
];

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250];

const BUCKET_META: Array<{
  key: BucketFilter;
  label: string;
  hint: string;
  badgeClass: string;
}> = [
  {
    key: "ALL",
    label: "All Pending",
    hint: "Full queue",
    badgeClass: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  },
  {
    key: "NEEDS_HUMAN_JUDGMENT",
    label: "Needs Manual Check",
    hint: "Ambiguous / Trading / Short",
    badgeClass: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  {
    key: "READY_NATURAL_PERSON",
    label: "Ready: Natural Persons",
    hint: "5% Div / 6% Deb",
    badgeClass: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  {
    key: "READY_INSTITUTION",
    label: "Ready: Institutions",
    hint: "15% Corporate TDS",
    badgeClass: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
  },
  {
    key: "READY_TAX_EXEMPT",
    label: "Ready: Mutual Funds / Exempt",
    hint: "0% Exempt (Verify Cert)",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300",
  },
];

const classBadge = (c: string | null | undefined) => {
  switch (c) {
    case "NATURAL_PERSON":
      return (
        <Badge
          variant="secondary"
          className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border-0"
        >
          Natural Person (Public)
        </Badge>
      );
    case "PUBLIC_LEGAL_PERSON":
      return (
        <Badge
          variant="secondary"
          className="bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300 border-0"
        >
          Public Legal Person (Statutory)
        </Badge>
      );
    case "COMPANY_INSTITUTION":
      return (
        <Badge
          variant="secondary"
          className="bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300 border-0"
        >
          Legal Person (Institution)
        </Badge>
      );
    case "TAX_EXEMPT":
      return (
        <Badge
          variant="secondary"
          className="bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border-0"
        >
          Tax Exempted (Mutual Fund)
        </Badge>
      );
    case "UNCLASSIFIED":
      return (
        <Badge
          variant="outline"
          className="text-red-600 border-red-300 bg-red-50 dark:bg-red-950/30"
        >
          Review Required
        </Badge>
      );
    default:
      return <Badge variant="outline">{c ?? "—"}</Badge>;
  }
};

const statusBadge = (s: string | null | undefined) => {
  switch (s) {
    case "CONFIRMED":
      return (
        <Badge variant="outline" className="text-emerald-700 border-emerald-300">
          CONFIRMED
        </Badge>
      );
    case "AUTO_CLASSIFIED":
      return (
        <Badge variant="outline" className="text-sky-700 border-sky-300">
          AUTO
        </Badge>
      );
    default:
      return (
        <Badge
          variant="outline"
          className="text-amber-700 border-amber-300 bg-amber-50 dark:bg-amber-950/30"
        >
          REVIEW REQUIRED
        </Badge>
      );
  }
};

function ReviewRow({
  client,
  onConfirmed,
  canMutate,
  isPending,
  isSelected,
  onToggleSelect,
  onExplain,
  proposal,
}: {
  client: any;
  onConfirmed: (
    id: string,
    classification: PayeeClassification,
    segment?: string,
    ruleVersion?: string,
    evidence?: Record<string, unknown>,
  ) => void;
  canMutate: boolean;
  isPending: boolean;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onExplain: (client: any) => void;
  proposal?: ClassificationTriageProposal;
}) {
  const defaultClass = (
    ["NATURAL_PERSON", "PUBLIC_LEGAL_PERSON", "COMPANY_INSTITUTION", "TAX_EXEMPT"].includes(
      client.payee_classification,
    )
      ? client.payee_classification
      : (proposal?.suggestedClassification ?? "NATURAL_PERSON")
  ) as PayeeClassification;

  const defaultSegment = client.payee_segment ?? proposal?.suggestedSegment ?? "";

  const [classification, setClassification] = useState<PayeeClassification>(defaultClass);
  const [segment, setSegment] = useState<string>(defaultSegment);

  const rowSyncKey = `${client.id}:${client.payee_classification ?? ""}:${client.payee_segment ?? ""}:${proposal?.suggestedClassification ?? ""}`;
  const [prevRowSyncKey, setPrevRowSyncKey] = useState(rowSyncKey);
  if (prevRowSyncKey !== rowSyncKey) {
    setPrevRowSyncKey(rowSyncKey);
    setClassification(defaultClass);
    setSegment(defaultSegment);
  }

  return (
    <TableRow className={`hover:bg-muted/30 ${isSelected ? "bg-muted/50" : ""}`}>
      <TableCell className="pl-4 pr-1 w-10">
        <Checkbox
          checked={isSelected}
          onCheckedChange={() => onToggleSelect(client.id)}
          aria-label={`Select ${formatNepaliDisplayText(client.full_name)}`}
        />
      </TableCell>
      <TableCell className="font-medium text-sm">
        <div>
          <NepaliText text={client.full_name} />
        </div>
        {client.father_name && (
          <div className="text-[11px] text-muted-foreground truncate max-w-[260px]">
            s/o <NepaliText text={client.father_name} />
          </div>
        )}
        {(client.pan_or_citizenship || client.pan_no || client.citizenship_no) && (
          <span className="text-[11px] text-muted-foreground font-mono block">
            ID: {client.pan_or_citizenship || client.pan_no || client.citizenship_no}
          </span>
        )}
        {proposal && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
            <Badge
              variant="outline"
              className={`px-1.5 py-0 ${
                proposal.requiresHumanJudgment
                  ? "border-amber-400 text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30"
                  : "border-indigo-400 text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30"
              }`}
              title={proposal.rationale}
            >
              {proposal.suggestedClassification} · {Math.round(proposal.confidence * 100)}%
            </Badge>
            <span className="text-muted-foreground truncate max-w-[190px]">
              {proposal.patternTag}
            </span>
          </div>
        )}
      </TableCell>
      <TableCell className="font-mono text-xs text-muted-foreground">
        {client.boid || "—"}
      </TableCell>
      <TableCell className="text-xs">
        {client.company?.company_code || client.company?.company_name || "—"}
      </TableCell>
      <TableCell>{classBadge(client.payee_classification)}</TableCell>
      <TableCell>{statusBadge(client.classification_status)}</TableCell>
      <TableCell className="pr-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            value={classification}
            onValueChange={(v) => setClassification(v as PayeeClassification)}
            disabled={!canMutate}
          >
            <SelectTrigger className="h-8 w-[165px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CLASSIFICATION_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={segment} onValueChange={setSegment} disabled={!canMutate}>
            <SelectTrigger className="h-8 w-[105px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SEGMENT_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canMutate && (
            <Button
              size="sm"
              className="h-8 text-xs px-2.5"
              disabled={isPending}
              onClick={() =>
                onConfirmed(
                  client.id,
                  classification,
                  segment === "" ? undefined : segment,
                  proposal ? "HITL-TRIAGE-2.0" : undefined,
                  proposal
                    ? {
                        triageConfidence: proposal.confidence,
                        signals: proposal.matchedSignals,
                        patternTag: proposal.patternTag,
                        tdsImplication: proposal.tdsImplication,
                      }
                    : undefined,
                )
              }
            >
              <ShieldCheck className="w-3.5 h-3.5 mr-1" /> Confirm
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs px-2 text-primary border-primary/30 hover:bg-primary/10 gap-1"
            onClick={() => onExplain(client)}
            title="View source fields, tax rule rationale, and financial impact"
          >
            <Sparkles className="w-3.5 h-3.5" /> Explain
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

function ClassificationReviewPage() {
  const { hasAny } = useAuth();
  const canManage = hasAny(["admin", "supervisor"]);
  const canMutate = hasAny(["admin", "supervisor", "checker", "approver", "operator"]);
  const canRollback = hasAny(["admin", "supervisor", "checker", "approver"]);
  const qc = useQueryClient();

  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebounce(searchQuery, 250);
  const [companyFilter, setCompanyFilter] = useState("all");
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>("ALL");
  const [selectedPatterns, setSelectedPatterns] = useState<string[]>([]);
  const [idFilter, setIdFilter] = useState<IdFilter>("all");
  const [pageSize, setPageSize] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState(1);

  const [exceptionsSearch, setExceptionsSearch] = useState("");
  const debouncedExceptionsSearch = useDebounce(exceptionsSearch, 250);
  const [exceptionsTableFilter, setExceptionsTableFilter] = useState<string>("all");
  const [exceptionsPageSize, setExceptionsPageSize] = useState<number>(50);
  const [exceptionsPage, setExceptionsPage] = useState<number>(1);

  const [explainClient, setExplainClient] = useState<any | null>(null);
  const [selectedClientIds, setSelectedClientIds] = useState<Set<string>>(new Set());
  const [bulkClassification, setBulkClassification] =
    useState<PayeeClassification>("NATURAL_PERSON");
  const [bulkSegment, setBulkSegment] = useState<string>("");

  const [showTriageAdvisory, setShowTriageAdvisory] = useState(false);
  const [triageAdvisory, setTriageAdvisory] = useState<HitlAdvisoryResponse | null>(null);
  const [isRunningAdvisory, setIsRunningAdvisory] = useState(false);

  const [stagedPlan, setStagedPlan] = useState<StagedBatchPlan | null>(null);
  const [impactPreview, setImpactPreview] = useState<ClassificationImpactPreview | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [showRecentBatches, setShowRecentBatches] = useState(false);
  const [rollingBackBatchId, setRollingBackBatchId] = useState<string | null>(null);

  const clients = useQuery({
    queryKey: ["classification-review-clients"],
    queryFn: () => adminListReviewClients(),
  });

  const exceptions = useQuery({
    queryKey: ["classification-tax-exceptions"],
    queryFn: () => adminListTaxExceptions(),
  });

  const recentBatches = useQuery({
    queryKey: ["classification-recent-batches"],
    queryFn: () => adminListRecentClassificationBatches(),
    enabled: showRecentBatches,
  });

  const invalidateAllReviewData = () => {
    qc.invalidateQueries({ queryKey: ["classification-review-clients"] });
    qc.invalidateQueries({ queryKey: ["classification-tax-exceptions"] });
    qc.invalidateQueries({ queryKey: ["classification-recent-batches"] });
    qc.invalidateQueries({ queryKey: ["clients"] });
  };

  const rollbackMutation = useMutation({
    mutationFn: (batchId: string) => adminRollbackClassificationBatch({ data: { batchId } }),
    onMutate: (batchId) => setRollingBackBatchId(batchId),
    onSuccess: (res) => {
      toast.success(
        `Rolled back batch (${res.clientsReverted} account(s), ${res.payablesReverted} payable(s) reverted).`,
      );
      invalidateAllReviewData();
    },
    onError: (err: any) => toast.error(err?.message ?? "Rollback blocked"),
    onSettled: () => setRollingBackBatchId(null),
  });

  const confirmMutation = useMutation({
    mutationFn: ({
      clientId,
      classification,
      segment,
      ruleVersion,
      evidence,
    }: {
      clientId: string;
      classification: PayeeClassification;
      segment?: string;
      ruleVersion?: string;
      evidence?: Record<string, unknown>;
    }) =>
      adminConfirmClientClassification({
        data: {
          clientId,
          classification,
          segment: (segment as PayeeSegment) ?? null,
          ruleVersion,
          evidence,
        },
      }),
    onSuccess: (res) => {
      toast.success(
        `Classification confirmed — ${res.recomputed} pending payable(s) recomputed.`,
        res.batchId && canRollback
          ? {
              action: {
                label: "Undo",
                onClick: () => rollbackMutation.mutate(res.batchId),
              },
            }
          : undefined,
      );
      setSelectedClientIds((prev) => {
        if (prev.size === 0) return prev;
        return new Set(prev);
      });
      invalidateAllReviewData();
    },
    onError: (err: any) => toast.error(err?.message ?? "Failed to confirm classification"),
  });

  const bulkConfirmMutation = useMutation({
    mutationFn: (payload: { items: ClassificationBatchItem[]; source: string }) =>
      adminBulkConfirmClassifications({ data: payload }),
    onSuccess: (res) => {
      const committedIds = new Set(stagedPlan?.items.map((i) => i.clientId) ?? []);
      setSelectedClientIds((prev) => {
        const next = new Set(prev);
        committedIds.forEach((id) => next.delete(id));
        return next;
      });
      setStagedPlan(null);
      setImpactPreview(null);
      const deltaStr = `${res.taxDeltaNpr >= 0 ? "+" : ""}NPR ${Math.abs(res.taxDeltaNpr).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      toast.success(
        `Confirmed ${res.clientsConfirmed.toLocaleString()} account(s) atomically — ${res.payablesRecomputed.toLocaleString()} pending payable(s) updated (Tax Δ ${res.taxDeltaNpr < 0 ? "-" : "+"}${deltaStr.replace(/^[+-]/, "")}).`,
        canRollback
          ? {
              duration: 8000,
              action: {
                label: "Undo Batch",
                onClick: () => rollbackMutation.mutate(res.batchId),
              },
            }
          : undefined,
      );
      invalidateAllReviewData();
    },
    onError: (err: any) => toast.error(err?.message ?? "Batch confirmation failed"),
  });

  const recomputeMutation = useMutation({
    mutationFn: ({ table, id }: { table: string; id: string }) =>
      adminRecomputePayable({ data: { table, id } }),
    onSuccess: () => {
      toast.success("Payable TDS recomputed.");
      qc.invalidateQueries({ queryKey: ["classification-tax-exceptions"] });
    },
    onError: (err: any) => toast.error(err?.message ?? "Failed to recompute payable"),
  });

  const recomputeAllMutation = useMutation({
    mutationFn: (items: { table: string; id: string }[]) =>
      adminRecomputeAllPayables({ data: items }),
    onSuccess: (res: any) => {
      toast.success(`Successfully recomputed ${res.count} payable(s).`);
      qc.invalidateQueries({ queryKey: ["classification-tax-exceptions"] });
    },
    onError: (err: any) => toast.error(err?.message ?? "Failed to recompute payables"),
  });

  const fixLineageMutation = useMutation({
    mutationFn: () => adminFixMisclassifiedNaturalPersons({ data: undefined }),
    onSuccess: (res: any) => {
      toast.success(
        res.message,
        res.batchId && canRollback
          ? {
              duration: 8000,
              action: {
                label: "Undo Scan",
                onClick: () => rollbackMutation.mutate(res.batchId),
              },
            }
          : undefined,
      );
      invalidateAllReviewData();
    },
    onError: (err: any) => toast.error(err?.message ?? "Failed to auto-scan classifications"),
  });

  const onConfirmed = (
    clientId: string,
    classification: PayeeClassification,
    segment?: string,
    ruleVersion?: string,
    evidence?: Record<string, unknown>,
  ) => confirmMutation.mutate({ clientId, classification, segment, ruleVersion, evidence });

  const companyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of clients.data || []) {
      if (c.company?.company_name) set.add(c.company.company_name);
    }
    return Array.from(set).sort();
  }, [clients.data]);

  // Base search/company/ID filtering before triage bucketing so bucket counters stay live
  const baseFilteredClients = useMemo(() => {
    let list = clients.data || [];
    if (companyFilter !== "all") {
      list = list.filter((c) => c.company?.company_name === companyFilter);
    }
    if (idFilter === "with_id") {
      list = list.filter((c) => Boolean(c.pan_or_citizenship || c.pan_no || c.citizenship_no));
    } else if (idFilter === "missing_id") {
      list = list.filter((c) => !(c.pan_or_citizenship || c.pan_no || c.citizenship_no));
    }
    if (debouncedSearchQuery.trim()) {
      const q = debouncedSearchQuery.toLowerCase();
      list = list.filter((c) => {
        const decodedName = formatNepaliDisplayText(c.full_name).toLowerCase();
        const decodedFather = formatNepaliDisplayText(c.father_name).toLowerCase();
        const idText = (c.pan_or_citizenship || c.pan_no || c.citizenship_no || "").toLowerCase();
        return (
          c.full_name?.toLowerCase().includes(q) ||
          decodedName.includes(q) ||
          decodedFather.includes(q) ||
          c.boid?.toLowerCase().includes(q) ||
          idText.includes(q)
        );
      });
    }
    return list;
  }, [clients.data, companyFilter, idFilter, debouncedSearchQuery]);

  // Always-on deterministic triage over decoded fields
  const triageSummary = useMemo(
    () => triageClassificationQueue(baseFilteredClients),
    [baseFilteredClients],
  );

  const proposalByClientId = useMemo(() => {
    const map = new Map<string, ClassificationTriageProposal>();
    for (const prop of triageSummary.proposals) {
      map.set(prop.clientId, prop);
    }
    return map;
  }, [triageSummary]);

  const bucketFilteredClients = useMemo(() => {
    if (bucketFilter === "ALL") return baseFilteredClients;
    return baseFilteredClients.filter((c) => proposalByClientId.get(c.id)?.bucket === bucketFilter);
  }, [baseFilteredClients, bucketFilter, proposalByClientId]);

  // Grouped pattern categories inside current bucket (sorted descending by volume)
  const categorySummaries = useMemo(
    () => buildCategorySummaries(bucketFilteredClients, proposalByClientId, selectedClientIds),
    [bucketFilteredClients, proposalByClientId, selectedClientIds],
  );

  const filteredClients = useMemo(() => {
    if (selectedPatterns.length === 0) return bucketFilteredClients;
    const allowed = new Set(selectedPatterns);
    return bucketFilteredClients.filter((c) => {
      const tag = proposalByClientId.get(c.id)?.patternTag ?? "Unclassified";
      return allowed.has(tag);
    });
  }, [bucketFilteredClients, selectedPatterns, proposalByClientId]);

  const pageCount = Math.max(1, Math.ceil(filteredClients.length / pageSize));
  const safePage = Math.min(currentPage, pageCount);
  const pagedClients = filteredClients.slice((safePage - 1) * pageSize, safePage * pageSize);

  const filteredExceptions = useMemo(() => {
    const rows = exceptions.data || [];
    const q = debouncedExceptionsSearch.trim().toLowerCase();
    return rows.filter((row: any) => {
      if (exceptionsTableFilter !== "all" && row.table !== exceptionsTableFilter) {
        return false;
      }
      if (!q) return true;
      const decodedPayee = formatNepaliDisplayText(row.payee || "").toLowerCase();
      return (
        decodedPayee.includes(q) ||
        String(row.payee || "")
          .toLowerCase()
          .includes(q) ||
        String(row.reason || "")
          .toLowerCase()
          .includes(q)
      );
    });
  }, [exceptions.data, exceptionsTableFilter, debouncedExceptionsSearch]);

  const exceptionsPageCount = Math.max(
    1,
    Math.ceil(filteredExceptions.length / exceptionsPageSize),
  );
  const safeExceptionsPage = Math.min(exceptionsPage, exceptionsPageCount);
  const pagedExceptions = filteredExceptions.slice(
    (safeExceptionsPage - 1) * exceptionsPageSize,
    safeExceptionsPage * exceptionsPageSize,
  );

  const clientById = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of clients.data || []) map.set(c.id, c);
    return map;
  }, [clients.data]);

  const openStagedImpactModal = async ({
    title,
    description,
    source,
    items,
    conflictReport,
  }: {
    title: string;
    description: string;
    source: string;
    items: ClassificationBatchItem[];
    conflictReport: BulkConflictReport;
  }) => {
    if (items.length === 0) return;

    const sampleRows: BulkImpactSampleRow[] = items.slice(0, 6).map((item) => {
      const client = clientById.get(item.clientId);
      return {
        clientId: item.clientId,
        fullName: client?.full_name || "Shareholder",
        boid: client?.boid || null,
        currentClassification: client?.payee_classification || "UNCLASSIFIED",
        targetClassification: item.classification,
        targetSegment: item.segment ?? null,
      };
    });

    setStagedPlan({ title, description, source, items, sampleRows, conflictReport });
    setImpactPreview(null);
    setPreviewError(null);
    setIsLoadingPreview(true);
    try {
      const preview = await adminPreviewClassificationImpact({ data: { items } });
      setImpactPreview(preview);
    } catch (err: any) {
      setPreviewError(err?.message || "Failed to calculate impact preview.");
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleStageUniformSelection = () => {
    const ids = Array.from(selectedClientIds);
    if (ids.length === 0) return;
    const selectedProposals = ids
      .map((id) => proposalByClientId.get(id))
      .filter((p): p is ClassificationTriageProposal => Boolean(p));

    const conflictReport = detectBulkClassificationConflicts(selectedProposals, bulkClassification);

    const items: ClassificationBatchItem[] = ids.map((id) => ({
      clientId: id,
      classification: bulkClassification,
      segment: (bulkSegment === "" ? null : bulkSegment) as PayeeSegment,
      ruleVersion: "BULK-MANUAL-2.0",
      evidence: {
        bulkManualOverride: true,
        suggestedPrior: proposalByClientId.get(id)?.suggestedClassification ?? null,
      },
    }));

    void openStagedImpactModal({
      title: `Confirm Uniform Classification (${ids.length.toLocaleString()})`,
      description: `Assigning ${bulkClassification} across ${ids.length.toLocaleString()} selected shareholder(s). Review TDS impact before committing.`,
      source: "bulk_manual_review",
      items,
      conflictReport,
    });
  };

  const handleStageTriageBucket = (
    targetClientIds: string[],
    title: string,
    description: string,
  ) => {
    if (targetClientIds.length === 0) return;
    const items: ClassificationBatchItem[] = [];
    const warnings: BulkConflictReport["sampleRows"] = [];
    let manualNeedsReviewInSelection = 0;

    for (const id of targetClientIds) {
      const prop = proposalByClientId.get(id);
      if (!prop) continue;
      if (prop.requiresHumanJudgment) {
        manualNeedsReviewInSelection++;
        if (warnings.length < 6) {
          warnings.push({
            clientId: id,
            name: prop.shareholderName,
            reason: prop.rationale,
          });
        }
      }
      items.push({
        clientId: id,
        classification: prop.suggestedClassification,
        segment: prop.suggestedSegment,
        ruleVersion: "HITL-TRIAGE-2.0",
        evidence: {
          triageConfidence: prop.confidence,
          signals: prop.matchedSignals,
          patternTag: prop.patternTag,
        },
      });
    }

    const conflictReport: BulkConflictReport =
      manualNeedsReviewInSelection > 0
        ? {
            hasConflict: true,
            conflictCount: manualNeedsReviewInSelection,
            severity: "warning",
            summary: `${manualNeedsReviewInSelection} account(s) in this selection are flagged as requiring human KYC verification before assigning tax classes.`,
            sampleRows: warnings,
          }
        : {
            hasConflict: false,
            conflictCount: 0,
            severity: "none",
            summary: "All accounts matched deterministic classification rules cleanly.",
            sampleRows: [],
          };

    void openStagedImpactModal({
      title,
      description,
      source: "hitl_triage_batch",
      items,
      conflictReport,
    });
  };

  const handleRunHitlAdvisory = async () => {
    setShowTriageAdvisory(true);
    const focusList = filteredClients.slice(0, 25);
    const proposals = focusList
      .map((c) => proposalByClientId.get(c.id))
      .filter((p): p is ClassificationTriageProposal => Boolean(p));
    if (proposals.length === 0) return;

    setIsRunningAdvisory(true);
    try {
      const res = await runHitlAiAdvisory({
        data: {
          workflow: "classification_queue",
          contextTitle: `Classification Review Queue (${filteredClients.length} in view)`,
          items: proposals.map((p) => ({
            id: p.clientId,
            label: `${p.shareholderName} (${p.redactedBoid})`,
            suggestedDecision: p.suggestedClassification,
            summary: redactSensitiveText(`${p.rationale} ${p.tdsImplication}`).slice(0, 320),
          })),
        },
      });
      setTriageAdvisory(res);
    } catch {
      setTriageAdvisory(null);
    } finally {
      setIsRunningAdvisory(false);
    }
  };

  const toggleSelectClient = (id: string) => {
    setSelectedClientIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllOnPage = () => {
    const pageIds = pagedClients.map((c) => c.id);
    const allOnPageSelected =
      pageIds.length > 0 && pageIds.every((id) => selectedClientIds.has(id));
    setSelectedClientIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        pageIds.forEach((id) => next.delete(id));
      } else {
        pageIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    setSelectedClientIds(new Set(filteredClients.map((c) => c.id)));
  };

  const handleTogglePattern = (tag: string) => {
    setSelectedPatterns((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
    setCurrentPage(1);
  };

  const handleClearPatterns = () => {
    setSelectedPatterns([]);
    setCurrentPage(1);
  };

  const handleSelectCategoryClients = (category: CategorySummaryItem) => {
    const allAlreadySelected = category.count > 0 && category.selectedCount === category.count;
    if (allAlreadySelected) {
      setSelectedClientIds((prev) => {
        const next = new Set(prev);
        category.clientIds.forEach((id) => next.delete(id));
        return next;
      });
      return;
    }

    setSelectedPatterns([category.tag]);
    setSelectedClientIds(new Set(category.clientIds));
    setCurrentPage(1);
  };

  const allFilteredSelected =
    filteredClients.length > 0 && filteredClients.every((c) => selectedClientIds.has(c.id));

  const handleToggleSelectAllMatching = () => {
    if (allFilteredSelected) {
      setSelectedClientIds((prev) => {
        const next = new Set(prev);
        filteredClients.forEach((c) => next.delete(c.id));
        return next;
      });
    } else {
      handleSelectAllFiltered();
    }
  };

  const allOnPageSelected =
    pagedClients.length > 0 && pagedClients.every((c) => selectedClientIds.has(c.id));

  const readyTotalCount =
    triageSummary.byBucket.READY_NATURAL_PERSON +
    triageSummary.byBucket.READY_INSTITUTION +
    triageSummary.byBucket.READY_TAX_EXEMPT;

  const handleExportReviewList = () => {
    if (filteredClients.length === 0) return;
    const rows = filteredClients.map((c) => {
      const prop = proposalByClientId.get(c.id);
      return {
        "Shareholder Name": formatNepaliDisplayText(c.full_name),
        "Father Name": formatNepaliDisplayText(c.father_name),
        BOID: c.boid,
        "PAN / Citizenship": c.pan_or_citizenship || c.pan_no || c.citizenship_no || "",
        Company: c.company?.company_name || "",
        "Current Classification": c.payee_classification || "",
        "Suggested Classification": prop?.suggestedClassification || "",
        "Rule Bucket": prop?.bucket || "",
        "Detected Pattern": prop?.patternTag || "",
        "Confidence %": prop ? Math.round(prop.confidence * 100) : "",
        Segment: c.payee_segment || "",
        Status: c.classification_status || "",
      };
    });
    exportToExcel(rows, `classification_review_${new Date().toISOString().slice(0, 10)}`);
    toast.success(`Exported ${rows.length.toLocaleString()} review records.`);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Investor Classification Review"
        description="Smart-bucket triage and atomic batch confirmation to resolve large review queues accurately without risking wrong TDS withholding."
      />

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-4">
        <Card className="border-amber-200/60 bg-amber-50/20 dark:border-amber-900/40 min-w-0">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-muted-foreground uppercase">Total Pending</p>
              <p className="text-2xl font-bold text-amber-600 mt-1 tabular-nums">
                {(clients.data?.length ?? 0).toLocaleString()}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Awaiting final confirmation
              </p>
            </div>
            <div className="p-3 bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400 rounded-xl shrink-0">
              <ClipboardCheck className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-emerald-200/60 bg-emerald-50/20 dark:border-emerald-900/40 min-w-0">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-muted-foreground uppercase">Ready For Batch</p>
              <p className="text-2xl font-bold text-emerald-600 mt-1 tabular-nums">
                {readyTotalCount.toLocaleString()}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Clear rule matches (in view)
              </p>
            </div>
            <div className="p-3 bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400 rounded-xl shrink-0">
              <Layers className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-indigo-200/60 bg-indigo-50/20 dark:border-indigo-900/40 min-w-0">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-muted-foreground uppercase">
                Needs Manual KYC
              </p>
              <p className="text-2xl font-bold text-indigo-600 mt-1 tabular-nums">
                {triageSummary.byBucket.NEEDS_HUMAN_JUDGMENT.toLocaleString()}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Ambiguous / Trading / Short names
              </p>
            </div>
            <div className="p-3 bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-400 rounded-xl shrink-0">
              <UserCheck className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-red-200/60 bg-red-50/20 dark:border-red-900/40 min-w-0">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-muted-foreground uppercase">Tax Exceptions</p>
              <p className="text-2xl font-bold text-red-600 mt-1 tabular-nums">
                {(exceptions.data?.length ?? 0).toLocaleString()}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Payables with rate/math drift
              </p>
            </div>
            <div className="p-3 bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-400 rounded-xl shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="review" className="space-y-4">
        <TabsList className="flex flex-wrap h-auto justify-start gap-1">
          <TabsTrigger value="review" className="gap-2">
            <ClipboardCheck className="w-4 h-4" /> Needs Review
            {clients.data?.length ? (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {clients.data.length.toLocaleString()}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger
            value="exceptions"
            className="gap-2 text-amber-600 data-[state=active]:text-amber-600"
          >
            <AlertTriangle className="w-4 h-4" /> Tax Exceptions
            {exceptions.data?.length ? (
              <Badge variant="destructive" className="ml-1 px-1.5 py-0 text-[10px]">
                {exceptions.data.length.toLocaleString()}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        {/* ═══════════════════════════════════════════════════════
            TAB 1: SMART BATCH WORKBENCH
        ═══════════════════════════════════════════════════════ */}
        <TabsContent value="review" className="space-y-4">
          <Card>
            <CardHeader className="pb-4 space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-base">
                    Smart Triage &amp; Batch Confirmation Queue
                  </CardTitle>
                  <CardDescription>
                    Filter by ready rule bucket or pattern group, preview TDS deltas across
                    payables, and confirm hundreds of verified accounts atomically in one step.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowRecentBatches(true)}
                    title="View recent classification confirmation batches and safely roll back"
                  >
                    <History className="h-3.5 w-3.5 mr-1.5 text-primary" />
                    Recent Batches
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-indigo-500/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                    onClick={handleRunHitlAdvisory}
                    disabled={isRunningAdvisory || filteredClients.length === 0}
                    title="Generate an audit advisory summary for the top 25 visible items"
                  >
                    <Sparkles
                      className={`h-3.5 w-3.5 mr-1.5 ${isRunningAdvisory ? "animate-spin" : "text-indigo-600"}`}
                    />
                    {isRunningAdvisory ? "Summarizing..." : "AI Advisory Note"}
                  </Button>
                  {canManage && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-emerald-600/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                      onClick={() => fixLineageMutation.mutate()}
                      disabled={fixLineageMutation.isPending}
                      title="Automatically classify unambiguous decoded human/institution records and recompute pending payables with undo support."
                    >
                      <Sparkles
                        className={`h-3.5 w-3.5 mr-1.5 ${fixLineageMutation.isPending ? "animate-spin" : "text-emerald-600"}`}
                      />
                      {fixLineageMutation.isPending
                        ? "Scanning..."
                        : "Auto-Scan & Sync Classifications"}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={filteredClients.length === 0}
                    onClick={handleExportReviewList}
                  >
                    <Download className="h-3.5 w-3.5 mr-1.5 text-emerald-600" />
                    Export View
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={invalidateAllReviewData}
                    disabled={clients.isLoading}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 mr-1.5 ${clients.isLoading ? "animate-spin" : ""}`}
                    />
                    Refresh
                  </Button>
                </div>
              </div>

              {/* Smart Bucket Cards / Pills */}
              {!clients.isLoading && baseFilteredClients.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {BUCKET_META.map((b) => {
                    const count =
                      b.key === "ALL" ? baseFilteredClients.length : triageSummary.byBucket[b.key];
                    const isActive = bucketFilter === b.key;
                    const canQuickConfirmBucket =
                      canMutate &&
                      count > 0 &&
                      (b.key === "READY_NATURAL_PERSON" ||
                        b.key === "READY_INSTITUTION" ||
                        b.key === "READY_TAX_EXEMPT");

                    return (
                      <div
                        key={b.key}
                        className={`rounded-lg border p-2.5 transition-all flex flex-col justify-between gap-2 ${
                          isActive
                            ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                            : "bg-muted/20 hover:bg-muted/40"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setBucketFilter(b.key);
                            setSelectedPatterns([]);
                            setCurrentPage(1);
                          }}
                          className="text-left w-full cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-xs font-semibold text-foreground truncate">
                              {b.label}
                            </span>
                            <Badge className={`text-[10px] border-0 font-mono ${b.badgeClass}`}>
                              {count.toLocaleString()}
                            </Badge>
                          </div>
                          <div className="text-[10px] text-muted-foreground mt-0.5">{b.hint}</div>
                        </button>

                        {canQuickConfirmBucket && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 text-[10px] w-full justify-center"
                            onClick={() => {
                              const ids = baseFilteredClients
                                .filter((c) => proposalByClientId.get(c.id)?.bucket === b.key)
                                .map((c) => c.id);
                              handleStageTriageBucket(
                                ids,
                                `Approve Bucket: ${b.label}`,
                                `Review projected TDS impact before confirming all ${ids.length.toLocaleString()} shareholder(s) in ${b.label}.`,
                              );
                            }}
                          >
                            <Check className="h-3 w-3 mr-1" />
                            Preview &amp; Confirm ({count.toLocaleString()})
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Search + Metadata Filters + Page Size */}
              <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    placeholder="Search decoded or stored name, father, BOID, PAN…"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="pl-8 h-8 text-sm"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setCurrentPage(1);
                      }}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <Select
                  value={companyFilter}
                  onValueChange={(v) => {
                    setCompanyFilter(v);
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="w-48 h-8 text-xs">
                    <Building2 className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                    <SelectValue placeholder="All companies" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All companies</SelectItem>
                    {companyOptions.map((comp) => (
                      <SelectItem key={comp} value={comp}>
                        {comp}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={idFilter}
                  onValueChange={(v) => {
                    setIdFilter(v as IdFilter);
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="w-40 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">ID: All Accounts</SelectItem>
                    <SelectItem value="with_id">Has PAN / Citizenship</SelectItem>
                    <SelectItem value="missing_id">Missing ID</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={String(pageSize)}
                  onValueChange={(v) => {
                    setPageSize(Number(v));
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="w-28 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_SIZE_OPTIONS.map((sz) => (
                      <SelectItem key={sz} value={String(sz)}>
                        Show {sz}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {categorySummaries.length > 0 && (
                  <CategoryFilterPopover
                    categories={categorySummaries}
                    totalCount={bucketFilteredClients.length}
                    selectedPatterns={selectedPatterns}
                    filteredCount={filteredClients.length}
                    canMutate={canMutate}
                    onTogglePattern={handleTogglePattern}
                    onClearPatterns={handleClearPatterns}
                    onSelectCategoryClients={handleSelectCategoryClients}
                    onSelectMatchingClients={handleSelectAllFiltered}
                  />
                )}

                {canMutate && filteredClients.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant={allFilteredSelected ? "default" : "outline"}
                    className="h-8 text-xs shrink-0"
                    onClick={handleToggleSelectAllMatching}
                    title={
                      allFilteredSelected
                        ? `Clear selection (${filteredClients.length.toLocaleString()})`
                        : `Select all ${filteredClients.length.toLocaleString()} matching current filters across all pages`
                    }
                  >
                    <Check className="h-3.5 w-3.5 mr-1.5" />
                    {allFilteredSelected
                      ? `Selected (${filteredClients.length.toLocaleString()}) ×`
                      : `Select All (${filteredClients.length.toLocaleString()})`}
                  </Button>
                )}
              </div>

              {/* Active Category Filter Pills (shown only when filtered) */}
              {selectedPatterns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] text-muted-foreground font-medium mr-1">
                    Active Categories:
                  </span>
                  {selectedPatterns.map((tag) => {
                    const catCount = categorySummaries.find((c) => c.tag === tag)?.count ?? 0;
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => handleTogglePattern(tag)}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium border bg-primary text-primary-foreground border-primary hover:bg-primary/90 transition-colors cursor-pointer"
                      >
                        <span>
                          {tag} ({catCount.toLocaleString()})
                        </span>
                        <X className="h-3 w-3 opacity-85" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={handleClearPatterns}
                    className="px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground underline cursor-pointer"
                  >
                    Clear category filters
                  </button>
                </div>
              )}
            </CardHeader>

            <CardContent className="px-0 pb-0">
              {clients.isLoading ? (
                <div className="py-16 text-center text-muted-foreground">
                  <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-primary" />
                  <p className="text-sm">Loading review list…</p>
                </div>
              ) : filteredClients.length === 0 ? (
                <div className="py-16 text-center text-muted-foreground">
                  <CheckCircle2 className="h-10 w-10 mx-auto mb-3 text-emerald-500 opacity-80" />
                  <p className="text-sm font-semibold text-foreground">
                    {clients.data?.length
                      ? "No shareholders match current bucket/filters"
                      : "No shareholders need review"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {clients.data?.length
                      ? "Try clearing filters or switching smart buckets above."
                      : "Every shareholder is classified with authoritative tax rules."}
                  </p>
                </div>
              ) : (
                <>
                  {showTriageAdvisory && triageAdvisory && (
                    <div className="mx-6 mb-3 p-3 rounded-lg border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20 text-xs flex items-start justify-between gap-3">
                      <div>
                        <strong className="text-foreground">{triageAdvisory.providerLabel}:</strong>{" "}
                        <span className="text-muted-foreground">
                          {triageAdvisory.advisorSummary}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 text-[11px] shrink-0"
                        onClick={() => setShowTriageAdvisory(false)}
                      >
                        Dismiss
                      </Button>
                    </div>
                  )}

                  {/* Gmail-style Cross-Page Select-All Banner */}
                  {allOnPageSelected && filteredClients.length > pagedClients.length && (
                    <div className="mx-6 mb-2 px-3 py-1.5 rounded-md bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {selectedClientIds.size >= filteredClients.length ? (
                          <>
                            All <strong>{filteredClients.length.toLocaleString()}</strong> matching
                            shareholders across all pages are selected.
                          </>
                        ) : (
                          <>
                            All <strong>{pagedClients.length}</strong> shareholders on this page are
                            selected.
                          </>
                        )}
                      </span>
                      {selectedClientIds.size < filteredClients.length ? (
                        <button
                          type="button"
                          onClick={handleSelectAllFiltered}
                          className="font-semibold text-primary hover:underline cursor-pointer"
                        >
                          Select all {filteredClients.length.toLocaleString()} matching filter
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelectedClientIds(new Set())}
                          className="font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          Clear selection
                        </button>
                      )}
                    </div>
                  )}

                  {/* Sticky Batch Action Bar */}
                  {selectedClientIds.size > 0 && canMutate && (
                    <div className="flex flex-wrap items-center justify-between gap-3 p-3 mx-6 mb-3 bg-muted/70 rounded-lg border border-primary/25 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="default" className="font-bold">
                          {selectedClientIds.size.toLocaleString()} selected
                        </Badge>

                        <Button
                          size="sm"
                          className="h-8 text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
                          onClick={() =>
                            handleStageTriageBucket(
                              Array.from(selectedClientIds),
                              `Confirm Suggested Triage (${selectedClientIds.size.toLocaleString()})`,
                              "Applying each selected shareholder's deterministic rule classification atomically.",
                            )
                          }
                        >
                          <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                          Preview &amp; Apply Suggested ({selectedClientIds.size.toLocaleString()})
                        </Button>

                        <span className="text-muted-foreground hidden sm:inline">or override:</span>

                        <Select
                          value={bulkClassification}
                          onValueChange={(v) => setBulkClassification(v as PayeeClassification)}
                        >
                          <SelectTrigger className="h-8 w-[185px] text-xs bg-background">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CLASSIFICATION_OPTIONS.map((o) => (
                              <SelectItem key={o.value} value={o.value} className="text-xs">
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Select value={bulkSegment} onValueChange={setBulkSegment}>
                          <SelectTrigger className="h-8 w-[115px] text-xs bg-background">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SEGMENT_OPTIONS.map((o) => (
                              <SelectItem key={o.value} value={o.value} className="text-xs">
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs"
                          onClick={() => setSelectedClientIds(new Set())}
                        >
                          Clear
                        </Button>
                        <Button
                          size="sm"
                          className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                          onClick={handleStageUniformSelection}
                        >
                          Preview &amp; Apply Uniform ({selectedClientIds.size.toLocaleString()})
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="pl-4 pr-1 w-10">
                            <Checkbox
                              checked={allOnPageSelected}
                              onCheckedChange={handleSelectAllOnPage}
                              aria-label="Select all on page"
                            />
                          </TableHead>
                          <TableHead>Shareholder &amp; Signals</TableHead>
                          <TableHead>BOID</TableHead>
                          <TableHead>Company</TableHead>
                          <TableHead>Current</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="pr-4 w-[430px]">
                            Confirm Classification &amp; Segment
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedClients.map((client) => (
                          <ReviewRow
                            key={client.id}
                            client={client}
                            onConfirmed={onConfirmed}
                            canMutate={canMutate}
                            isPending={confirmMutation.isPending}
                            isSelected={selectedClientIds.has(client.id)}
                            onToggleSelect={toggleSelectClient}
                            onExplain={setExplainClient}
                            proposal={proposalByClientId.get(client.id)}
                          />
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  {/* Pagination */}
                  {pageCount > 1 && (
                    <div className="flex items-center justify-between border-t px-6 py-3">
                      <p className="text-xs text-muted-foreground">
                        Page {safePage} of {pageCount.toLocaleString()} ·{" "}
                        {filteredClients.length.toLocaleString()} shareholders in view
                      </p>
                      <div className="flex gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={safePage <= 1}
                          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={safePage >= pageCount}
                          onClick={() => setCurrentPage((p) => Math.min(pageCount, p + 1))}
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════
            TAB 2: TAX CONSISTENCY EXCEPTIONS
        ═══════════════════════════════════════════════════════ */}
        <TabsContent value="exceptions" className="space-y-4">
          <Card>
            <CardHeader className="pb-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-base">Tax / TDS Consistency Exceptions</CardTitle>
                  <CardDescription>
                    Payables where the stored amounts disagree with statutory rules (net ≠ gross −
                    tax, or tax ≠ gross × rate). Click Recompute to recalculate discrepancies
                    immediately.
                  </CardDescription>
                </div>
                {exceptions.data && exceptions.data.length > 0 && (
                  <div className="flex items-center gap-2">
                    {canRollback && (
                      <Button
                        variant="default"
                        size="sm"
                        className="h-8 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                        disabled={recomputeAllMutation.isPending}
                        onClick={() => {
                          const items = exceptions.data.map((r: any) => ({
                            table: r.table,
                            id: r.id,
                          }));
                          recomputeAllMutation.mutate(items);
                        }}
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 mr-1.5 ${
                            recomputeAllMutation.isPending ? "animate-spin" : ""
                          }`}
                        />
                        {recomputeAllMutation.isPending
                          ? "Recomputing All..."
                          : `Recompute All (${exceptions.data.length})`}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() =>
                        qc.invalidateQueries({ queryKey: ["classification-tax-exceptions"] })
                      }
                      disabled={exceptions.isLoading}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 mr-1.5 ${exceptions.isLoading ? "animate-spin" : ""}`}
                      />
                      Refresh
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent className="px-0 pb-0">
              {exceptions.data && exceptions.data.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-y px-6 py-3 bg-muted/20">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      placeholder="Filter exceptions by payee or issue..."
                      value={exceptionsSearch}
                      onChange={(e) => {
                        setExceptionsSearch(e.target.value);
                        setExceptionsPage(1);
                      }}
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <Select
                    value={exceptionsTableFilter}
                    onValueChange={(v) => {
                      setExceptionsTableFilter(v);
                      setExceptionsPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 w-[150px] text-xs">
                      <SelectValue placeholder="All Types" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">
                        All Types
                      </SelectItem>
                      <SelectItem value="dividend_payables" className="text-xs">
                        Dividend
                      </SelectItem>
                      <SelectItem value="interest_payables" className="text-xs">
                        Interest
                      </SelectItem>
                      <SelectItem value="mutual_fund_payables" className="text-xs">
                        Mutual Fund
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    value={String(exceptionsPageSize)}
                    onValueChange={(v) => {
                      setExceptionsPageSize(Number(v));
                      setExceptionsPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 w-[110px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="25" className="text-xs">
                        Show 25
                      </SelectItem>
                      <SelectItem value="50" className="text-xs">
                        Show 50
                      </SelectItem>
                      <SelectItem value="100" className="text-xs">
                        Show 100
                      </SelectItem>
                      <SelectItem value="250" className="text-xs">
                        Show 250
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}

              {exceptions.isLoading ? (
                <div className="py-16 text-center text-muted-foreground">
                  <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-primary" />
                  <p className="text-sm">Scanning for tax exceptions…</p>
                </div>
              ) : filteredExceptions.length === 0 ? (
                <div className="py-16 text-center text-muted-foreground">
                  <CheckCircle2 className="h-10 w-10 mx-auto mb-3 text-emerald-500 opacity-80" />
                  <p className="text-sm font-semibold text-foreground">
                    {!exceptions.data || exceptions.data.length === 0
                      ? "No consistency exceptions found"
                      : "No exceptions match your current filter"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {!exceptions.data || exceptions.data.length === 0
                      ? "All payables match regulatory TDS math across all companies."
                      : "Try clearing the search box or switching payable type."}
                  </p>
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="pl-6">Payee</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead className="text-right">Gross</TableHead>
                          <TableHead className="text-right">Tax</TableHead>
                          <TableHead className="text-right">Net</TableHead>
                          <TableHead className="text-right">Rate</TableHead>
                          <TableHead>Classification</TableHead>
                          <TableHead>Issue</TableHead>
                          <TableHead className="pr-6 text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedExceptions.map((row: any) => (
                          <TableRow key={`${row.table}-${row.id}`} className="hover:bg-muted/30">
                            <TableCell className="pl-6 font-medium text-sm">
                              <NepaliText text={row.payee} />
                            </TableCell>
                            <TableCell className="text-xs capitalize font-mono">
                              {row.table.replace("_payables", "")}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-sm">
                              {Number(row.gross ?? 0).toFixed(2)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-sm text-amber-600">
                              {Number(row.tax ?? 0).toFixed(2)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-sm font-bold text-emerald-600">
                              {Number(row.net ?? 0).toFixed(2)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-sm">
                              {row.tds_rate != null
                                ? `${(Number(row.tds_rate) * 100).toFixed(0)}%`
                                : "—"}
                            </TableCell>
                            <TableCell>{classBadge(row.classification)}</TableCell>
                            <TableCell className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                              {row.reason}
                            </TableCell>
                            <TableCell className="pr-6 text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                disabled={!canRollback || recomputeMutation.isPending}
                                title={
                                  !canRollback ? "Requires Admin or Supervisor role" : undefined
                                }
                                onClick={() =>
                                  recomputeMutation.mutate({ table: row.table, id: row.id })
                                }
                              >
                                <RefreshCw className="w-3 h-3 mr-1" /> Recompute
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  {exceptionsPageCount > 1 && (
                    <div className="flex items-center justify-between border-t px-6 py-3">
                      <p className="text-xs text-muted-foreground">
                        Page {safeExceptionsPage} of {exceptionsPageCount.toLocaleString()} ·{" "}
                        {filteredExceptions.length.toLocaleString()} exception(s) in view
                      </p>
                      <div className="flex gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={safeExceptionsPage <= 1}
                          onClick={() => setExceptionsPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={safeExceptionsPage >= exceptionsPageCount}
                          onClick={() =>
                            setExceptionsPage((p) => Math.min(exceptionsPageCount, p + 1))
                          }
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <ClassificationExplainabilityDialog
        open={Boolean(explainClient)}
        onOpenChange={(open) => {
          if (!open) setExplainClient(null);
        }}
        client={explainClient}
        onConfirmClassification={onConfirmed}
        isPending={confirmMutation.isPending}
      />

      <BulkImpactConfirmDialog
        open={Boolean(stagedPlan)}
        onOpenChange={(open) => {
          if (!open && !bulkConfirmMutation.isPending) {
            setStagedPlan(null);
            setImpactPreview(null);
            setPreviewError(null);
          }
        }}
        title={stagedPlan?.title || "Confirm Classification Batch"}
        description={stagedPlan?.description || ""}
        items={stagedPlan?.items || []}
        sampleRows={stagedPlan?.sampleRows || []}
        preview={impactPreview}
        isLoadingPreview={isLoadingPreview}
        previewError={previewError}
        conflictReport={
          stagedPlan?.conflictReport || {
            hasConflict: false,
            conflictCount: 0,
            severity: "none",
            summary: "",
            sampleRows: [],
          }
        }
        isCommitting={bulkConfirmMutation.isPending}
        onConfirm={() => {
          if (!stagedPlan) return;
          bulkConfirmMutation.mutate({
            items: stagedPlan.items,
            source: stagedPlan.source,
          });
        }}
      />

      <RecentBatchesDialog
        open={showRecentBatches}
        onOpenChange={setShowRecentBatches}
        batches={recentBatches.data || []}
        isLoading={recentBatches.isLoading}
        canRollback={canRollback}
        rollingBackBatchId={rollingBackBatchId}
        onRollback={(batchId) => rollbackMutation.mutate(batchId)}
      />
    </div>
  );
}
