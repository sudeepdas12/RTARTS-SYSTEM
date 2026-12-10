import { useMemo, useState } from "react";
import { Check, ChevronDown, Filter, Search, ShieldAlert, Sparkles, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { CategorySummaryItem } from "@/lib/services/hitl-triage-agent.service";
import type { PayeeClassification } from "@/lib/classification-review.functions";

interface CategoryFilterPopoverProps {
  categories: CategorySummaryItem[];
  totalCount: number;
  selectedPatterns: string[];
  filteredCount: number;
  canMutate: boolean;
  onTogglePattern: (tag: string) => void;
  onClearPatterns: () => void;
  onSelectCategoryClients: (category: CategorySummaryItem) => void;
  onSelectMatchingClients: () => void;
}

const CLASS_HINT_LABEL: Record<PayeeClassification | "MIXED", string> = {
  NATURAL_PERSON: "Natural Person",
  PUBLIC_LEGAL_PERSON: "Public Legal",
  COMPANY_INSTITUTION: "Institution",
  TAX_EXEMPT: "Tax Exempt",
  MIXED: "Mixed",
};

export function CategoryFilterPopover({
  categories,
  totalCount,
  selectedPatterns,
  filteredCount,
  canMutate,
  onTogglePattern,
  onClearPatterns,
  onSelectCategoryClients,
  onSelectMatchingClients,
}: CategoryFilterPopoverProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const { readyCategories, reviewCategories, readyTotal, reviewTotal } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const visible = q
      ? categories.filter(
          (c) =>
            c.tag.toLowerCase().includes(q) ||
            CLASS_HINT_LABEL[c.suggestedClassSummary].toLowerCase().includes(q),
        )
      : categories;

    const ready = visible.filter((c) => !c.requiresHumanJudgment);
    const review = visible.filter((c) => c.requiresHumanJudgment);
    return {
      readyCategories: ready,
      reviewCategories: review,
      readyTotal: ready.reduce((sum, c) => sum + c.count, 0),
      reviewTotal: review.reduce((sum, c) => sum + c.count, 0),
    };
  }, [categories, search]);

  const triggerLabel =
    selectedPatterns.length === 0
      ? `All Categories (${totalCount.toLocaleString()})`
      : selectedPatterns.length === 1
        ? `${selectedPatterns[0]} (${filteredCount.toLocaleString()})`
        : `${selectedPatterns.length} Categories (${filteredCount.toLocaleString()})`;

  const renderCategoryRow = (cat: CategorySummaryItem) => {
    const isFilterActive = selectedPatterns.includes(cat.tag);
    const isAllSelected = cat.count > 0 && cat.selectedCount === cat.count;

    return (
      <div
        key={cat.tag}
        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-md transition-colors ${
          isFilterActive ? "bg-primary/10" : "hover:bg-muted/70"
        }`}
      >
        <button
          type="button"
          onClick={() => onTogglePattern(cat.tag)}
          aria-pressed={isFilterActive}
          className="flex items-start gap-2 flex-1 min-w-0 text-left cursor-pointer"
        >
          <span
            aria-hidden="true"
            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
              isFilterActive
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground/40 bg-background"
            }`}
          >
            {isFilterActive && <Check className="h-3 w-3" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium text-foreground truncate" title={cat.tag}>
              {cat.tag}
            </span>
            <span className="flex items-center gap-1.5 mt-0.5 text-[10px] text-muted-foreground">
              <span>{CLASS_HINT_LABEL[cat.suggestedClassSummary]}</span>
              {cat.selectedCount > 0 && (
                <span className="text-primary font-semibold">
                  · {cat.selectedCount.toLocaleString()} / {cat.count.toLocaleString()} selected
                </span>
              )}
            </span>
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <Badge variant="secondary" className="font-mono text-[10px] px-1.5 py-0 h-5">
            {cat.count.toLocaleString()}
          </Badge>
          {canMutate && (
            <Button
              type="button"
              size="sm"
              variant={isAllSelected ? "default" : "outline"}
              className="h-6 px-2 text-[10px] font-medium"
              title={
                isAllSelected
                  ? `Deselect all ${cat.count.toLocaleString()} in ${cat.tag}`
                  : `Filter & select all ${cat.count.toLocaleString()} in ${cat.tag}`
              }
              onClick={() => {
                onSelectCategoryClients(cat);
                setOpen(false);
              }}
            >
              {isAllSelected ? (
                <>
                  <Check className="h-2.5 w-2.5 mr-1" /> Selected
                </>
              ) : (
                `Select ${cat.count.toLocaleString()}`
              )}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={selectedPatterns.length > 0 ? "secondary" : "outline"}
          size="sm"
          aria-label="Filter or select by pattern category"
          className={`h-8 text-xs justify-between gap-1.5 max-w-[290px] ${
            selectedPatterns.length > 0
              ? "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15"
              : ""
          }`}
        >
          <Filter className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-[460px] max-w-[92vw] p-0 overflow-hidden">
        {/* Search header */}
        <div className="relative border-b p-2 bg-muted/20">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search pattern categories..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 pl-7 pr-7 text-xs bg-background"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear category search"
              onClick={() => setSearch("")}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* All Categories reset */}
        <div className="border-b px-2 py-1.5">
          <button
            type="button"
            onClick={() => {
              onClearPatterns();
            }}
            className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer ${
              selectedPatterns.length === 0
                ? "bg-primary/10 font-semibold text-foreground"
                : "hover:bg-muted text-muted-foreground"
            }`}
          >
            <span className="flex items-center gap-2">
              <Check
                className={`h-3.5 w-3.5 ${
                  selectedPatterns.length === 0 ? "text-primary opacity-100" : "opacity-0"
                }`}
              />
              All Pattern Categories
            </span>
            <Badge variant="secondary" className="font-mono text-[10px] px-1.5 py-0 h-5">
              {totalCount.toLocaleString()}
            </Badge>
          </button>
        </div>

        {/* Grouped scrollable list */}
        <div className="max-h-[340px] overflow-y-auto p-2 space-y-3">
          {readyCategories.length === 0 && reviewCategories.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              No pattern categories match &ldquo;{search}&rdquo;.
            </div>
          ) : (
            <>
              {readyCategories.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    <span className="flex items-center gap-1.5">
                      <Sparkles className="h-3 w-3" />
                      Ready for Confirmation
                    </span>
                    <span className="font-mono text-[10px] opacity-80">
                      {readyTotal.toLocaleString()}
                    </span>
                  </div>
                  <div className="space-y-0.5">{readyCategories.map(renderCategoryRow)}</div>
                </div>
              )}

              {reviewCategories.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                    <span className="flex items-center gap-1.5">
                      <ShieldAlert className="h-3 w-3" />
                      Needs Manual Review
                    </span>
                    <span className="font-mono text-[10px] opacity-80">
                      {reviewTotal.toLocaleString()}
                    </span>
                  </div>
                  <div className="space-y-0.5">{reviewCategories.map(renderCategoryRow)}</div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Sticky footer */}
        <div className="flex items-center justify-between gap-2 border-t bg-muted/30 px-3 py-2">
          {selectedPatterns.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={onClearPatterns}
            >
              Clear Filter ({selectedPatterns.length})
            </Button>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              Tick boxes to combine · or click Select
            </span>
          )}

          {canMutate && (
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={filteredCount === 0}
              onClick={() => {
                onSelectMatchingClients();
                setOpen(false);
              }}
            >
              Select Matching ({filteredCount.toLocaleString()})
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
