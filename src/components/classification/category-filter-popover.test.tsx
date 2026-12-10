import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CategoryFilterPopover } from "./category-filter-popover";
import type { CategorySummaryItem } from "@/lib/services/hitl-triage-agent.service";

const SAMPLE_CATEGORIES: CategorySummaryItem[] = [
  {
    tag: "Nepali Individual (Name / Surname)",
    count: 3558,
    selectedCount: 0,
    requiresHumanJudgment: false,
    suggestedClassSummary: "NATURAL_PERSON",
    bucket: "READY_NATURAL_PERSON",
    clientIds: ["c1", "c2"],
  },
  {
    tag: "Corporate Suffix (Pvt. Ltd. / Ltd.)",
    count: 252,
    selectedCount: 0,
    requiresHumanJudgment: false,
    suggestedClassSummary: "COMPANY_INSTITUTION",
    bucket: "READY_INSTITUTION",
    clientIds: ["c3", "c4"],
  },
  {
    tag: "Unverified Name (No Lineage / Surname)",
    count: 739,
    selectedCount: 0,
    requiresHumanJudgment: true,
    suggestedClassSummary: "NATURAL_PERSON",
    bucket: "NEEDS_HUMAN_JUDGMENT",
    clientIds: ["c5", "c6"],
  },
];

describe("<CategoryFilterPopover />", () => {
  it("groups categories by readiness, filters via search, toggles filters, and selects whole categories", () => {
    const onTogglePattern = vi.fn();
    const onClearPatterns = vi.fn();
    const onSelectCategoryClients = vi.fn();
    const onSelectMatchingClients = vi.fn();

    render(
      <CategoryFilterPopover
        categories={SAMPLE_CATEGORIES}
        totalCount={4549}
        selectedPatterns={[]}
        filteredCount={4549}
        canMutate={true}
        onTogglePattern={onTogglePattern}
        onClearPatterns={onClearPatterns}
        onSelectCategoryClients={onSelectCategoryClients}
        onSelectMatchingClients={onSelectMatchingClients}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Filter or select by pattern category/i }));

    expect(screen.getByText("Ready for Confirmation")).toBeTruthy();
    expect(screen.getByText("Needs Manual Review")).toBeTruthy();
    expect(screen.getByText("Nepali Individual (Name / Surname)")).toBeTruthy();
    expect(screen.getByText("Unverified Name (No Lineage / Surname)")).toBeTruthy();

    // Filter inside dropdown search input
    fireEvent.change(screen.getByPlaceholderText("Search pattern categories..."), {
      target: { value: "Corporate" },
    });
    expect(screen.getByText("Corporate Suffix (Pvt. Ltd. / Ltd.)")).toBeTruthy();
    expect(screen.queryByText("Unverified Name (No Lineage / Surname)")).toBeNull();

    // Toggling filter checkbox calls onTogglePattern cleanly
    fireEvent.click(screen.getByText("Corporate Suffix (Pvt. Ltd. / Ltd.)"));
    expect(onTogglePattern).toHaveBeenCalledWith("Corporate Suffix (Pvt. Ltd. / Ltd.)");

    // 1-click Select (N) selects the whole category directly
    fireEvent.click(screen.getByRole("button", { name: "Select 252" }));
    expect(onSelectCategoryClients).toHaveBeenCalledWith(SAMPLE_CATEGORIES[1]);
  });
});
