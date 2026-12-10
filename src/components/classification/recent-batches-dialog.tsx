import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { NepaliText } from "@/components/nepali-text";
import { History, RefreshCw, RotateCcw } from "lucide-react";
import type { RecentClassificationBatch } from "@/lib/classification-review.functions";

interface RecentBatchesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batches: RecentClassificationBatch[];
  isLoading: boolean;
  canRollback: boolean;
  rollingBackBatchId: string | null;
  onRollback: (batchId: string) => void;
}

export function RecentBatchesDialog({
  open,
  onOpenChange,
  batches,
  isLoading,
  canRollback,
  rollingBackBatchId,
  onRollback,
}: RecentBatchesDialogProps) {
  const [armedBatchId, setArmedBatchId] = useState<string | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setArmedBatchId(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <History className="h-5 w-5 text-primary" />
            <span>Recent Classification Batches &amp; Safe Undo</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Every batch confirmation is immutably logged. Batches can be safely rolled back while
            all linked payables remain Pending.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin text-primary" />
            <span>Loading recent batches…</span>
          </div>
        ) : batches.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            No batch classification confirmations recorded yet.
          </div>
        ) : (
          <div className="space-y-2.5 text-xs">
            {batches.map((b) => {
              const isRolling = rollingBackBatchId === b.batchId;
              const isArmed = armedBatchId === b.batchId;
              return (
                <div
                  key={b.batchId}
                  className="rounded-lg border p-3 bg-muted/20 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        {b.clientCount.toLocaleString()} account{b.clientCount === 1 ? "" : "s"}
                      </span>
                      <Badge variant="outline" className="text-[10px] font-mono">
                        {b.source}
                      </Badge>
                      {b.isRolledBack && (
                        <Badge
                          variant="secondary"
                          className="text-[10px] bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                        >
                          Rolled Back
                        </Badge>
                      )}
                      <span className="text-[11px] text-muted-foreground">
                        {new Date(b.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(b.classifications).map(([cls, count]) => (
                        <Badge key={cls} variant="secondary" className="text-[10px] font-mono">
                          {cls}: {count}
                        </Badge>
                      ))}
                    </div>
                    {b.sampleNames.length > 0 && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        Samples:{" "}
                        {b.sampleNames.map((n, idx) => (
                          <span key={idx}>
                            {idx > 0 ? ", " : ""}
                            <NepaliText text={n} />
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="text-[10px] font-mono text-muted-foreground/80">
                      Batch {b.batchId.slice(0, 8)}…
                    </div>
                  </div>

                  {canRollback && !b.isRolledBack && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!isArmed ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-300 dark:border-amber-800 dark:hover:bg-amber-950/30"
                          disabled={Boolean(rollingBackBatchId)}
                          onClick={() => setArmedBatchId(b.batchId)}
                        >
                          <RotateCcw className="h-3 w-3 mr-1" /> Undo Batch
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            disabled={isRolling}
                            onClick={() => {
                              setArmedBatchId(null);
                              onRollback(b.batchId);
                            }}
                          >
                            {isRolling ? (
                              <RefreshCw className="h-3 w-3 mr-1 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3 mr-1" />
                            )}
                            Confirm Undo
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            disabled={isRolling}
                            onClick={() => setArmedBatchId(null)}
                          >
                            Cancel
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
