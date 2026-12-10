import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { NepaliText } from "@/components/nepali-text";
import {
  AlertTriangle,
  ArrowRight,
  Lock,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type {
  ClassificationBatchItem,
  ClassificationImpactPreview,
} from "@/lib/classification-review.functions";
import type { BulkConflictReport } from "@/lib/services/hitl-triage-agent.service";

export interface BulkImpactSampleRow {
  clientId: string;
  fullName: string;
  boid?: string | null;
  currentClassification: string;
  targetClassification: string;
  targetSegment?: string | null;
}

export interface BulkImpactConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  items: ClassificationBatchItem[];
  sampleRows: BulkImpactSampleRow[];
  preview: ClassificationImpactPreview | null;
  isLoadingPreview: boolean;
  previewError: string | null;
  conflictReport: BulkConflictReport;
  isCommitting: boolean;
  onConfirm: () => void;
}

const fmtNpr = (val: number) =>
  `NPR ${Number(val || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export function BulkImpactConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  items,
  sampleRows,
  preview,
  isLoadingPreview,
  previewError,
  conflictReport,
  isCommitting,
  onConfirm,
}: BulkImpactConfirmDialogProps) {
  const [ackConflict, setAckConflict] = useState(false);
  const [prevKey, setPrevKey] = useState(`${open}:${items.length}:${conflictReport.conflictCount}`);
  const resetKey = `${open}:${items.length}:${conflictReport.conflictCount}`;
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    if (ackConflict) setAckConflict(false);
  }

  const classCounts = items.reduce<Record<string, number>>((acc, item) => {
    acc[item.classification] = (acc[item.classification] ?? 0) + 1;
    return acc;
  }, {});

  const canConfirm =
    !isLoadingPreview &&
    !previewError &&
    !isCommitting &&
    items.length > 0 &&
    (!conflictReport.hasConflict || ackConflict);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Scale className="h-5 w-5 text-primary" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          {/* Classification breakdown */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
            <span className="font-semibold text-foreground">
              {items.length.toLocaleString()} shareholder(s) queued:
            </span>
            {Object.entries(classCounts).map(([cls, count]) => (
              <Badge key={cls} variant="secondary" className="text-[11px] font-mono">
                {cls}: {count.toLocaleString()}
              </Badge>
            ))}
          </div>

          {/* Live Financial Impact Preview */}
          {isLoadingPreview ? (
            <div className="flex items-center justify-center gap-2 rounded-lg border p-6 text-muted-foreground">
              <RefreshCw className="h-4 w-4 animate-spin text-primary" />
              <span>Calculating authoritative TDS impact across pending payables…</span>
            </div>
          ) : previewError ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Impact preview failed</AlertTitle>
              <AlertDescription>{previewError}</AlertDescription>
            </Alert>
          ) : preview ? (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border bg-background p-3">
                  <div className="text-[11px] text-muted-foreground">Pending Payables</div>
                  <div className="text-lg font-bold tabular-nums mt-0.5">
                    {preview.pendingPayablesCount.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5 font-mono">
                    Gross: {fmtNpr(preview.totalGrossNpr)}
                  </div>
                </div>

                <div className="rounded-lg border bg-background p-3">
                  <div className="text-[11px] text-muted-foreground">TDS Projection</div>
                  <div className="flex items-center gap-1.5 font-mono font-bold text-sm mt-1">
                    <span className="text-muted-foreground">{fmtNpr(preview.currentTaxNpr)}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span className="text-foreground">{fmtNpr(preview.projectedTaxNpr)}</span>
                  </div>
                  <div
                    className={`text-[11px] font-mono mt-0.5 ${
                      preview.taxDeltaNpr > 0
                        ? "text-amber-600 dark:text-amber-400"
                        : preview.taxDeltaNpr < 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                    }`}
                  >
                    Net Tax Delta: {preview.taxDeltaNpr >= 0 ? "+" : ""}
                    {fmtNpr(preview.taxDeltaNpr)}
                  </div>
                </div>

                <div className="rounded-lg border bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 p-3">
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center gap-1 font-medium">
                    <Lock className="h-3 w-3" /> Paid / Settled Guard
                  </div>
                  <div className="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-300 mt-0.5">
                    {preview.lockedPaidPayablesCount.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    Locked rows remain untouched
                    {preview.manualTaxPreservedCount > 0
                      ? ` • ${preview.manualTaxPreservedCount} manual tax kept`
                      : ""}
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* Guardrail warning if rule signals conflict */}
          {conflictReport.hasConflict && (
            <Alert
              variant={conflictReport.severity === "critical" ? "destructive" : "default"}
              className={
                conflictReport.severity === "critical"
                  ? ""
                  : "border-amber-400 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200"
              }
            >
              <ShieldAlert className="h-4 w-4" />
              <AlertTitle className="text-xs font-semibold">
                Classification Guardrail Alert ({conflictReport.conflictCount} conflict
                {conflictReport.conflictCount === 1 ? "" : "s"})
              </AlertTitle>
              <AlertDescription className="space-y-2 text-xs mt-1">
                <p>{conflictReport.summary}</p>
                {conflictReport.sampleRows.length > 0 && (
                  <ul className="space-y-1 rounded bg-background/80 p-2 border text-[11px]">
                    {conflictReport.sampleRows.map((c) => (
                      <li key={c.clientId} className="leading-snug">
                        <strong className="text-foreground">
                          <NepaliText text={c.name} />
                        </strong>
                        : <span className="text-muted-foreground">{c.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <label className="flex items-start gap-2 pt-1 cursor-pointer select-none font-medium text-foreground">
                  <Checkbox
                    checked={ackConflict}
                    onCheckedChange={(v) => setAckConflict(Boolean(v))}
                    className="mt-0.5"
                  />
                  <span>
                    I have reviewed the conflicting accounts above and confirm overriding their
                    suggested tax classification.
                  </span>
                </label>
              </AlertDescription>
            </Alert>
          )}

          {/* Sample accounts preview */}
          {sampleRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                Sample accounts in this batch (showing {Math.min(6, sampleRows.length)} of{" "}
                {items.length.toLocaleString()}):
              </div>
              <div className="rounded-lg border divide-y bg-background">
                {sampleRows.slice(0, 6).map((row) => (
                  <div
                    key={row.clientId}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">
                        <NepaliText text={row.fullName} />
                      </div>
                      <div className="text-[10px] font-mono text-muted-foreground">
                        BOID: {row.boid || "—"}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
                      <Badge variant="outline">{row.currentClassification}</Badge>
                      <ArrowRight className="h-3 w-3 text-muted-foreground" />
                      <Badge variant="default" className="bg-emerald-600 text-white">
                        {row.targetClassification}
                        {row.targetSegment ? ` (${row.targetSegment})` : ""}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isCommitting}>
            Cancel
          </Button>
          <Button
            onClick={onConfirm}
            disabled={!canConfirm}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {isCommitting ? (
              <>
                <RefreshCw className="h-4 w-4 mr-1.5 animate-spin" />
                Applying Atomically…
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4 mr-1.5" />
                Confirm &amp; Recompute {items.length.toLocaleString()} Account
                {items.length === 1 ? "" : "s"}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
