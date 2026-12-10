import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  containsDevanagari,
  formatNepaliDisplayText,
  type NepaliDisplayEncoding,
} from "@/lib/nepali-display";

interface NepaliTextProps {
  text: string | number | null | undefined;
  /** Optional explicit override; defaults to automatic smart detection. */
  encoding?: NepaliDisplayEncoding;
  fallback?: ReactNode;
  className?: string;
  title?: string;
  as?: "span" | "div" | "p";
}

/**
 * Non-destructive smart text renderer that automatically displays readable
 * English, Unicode Nepali, and legacy Preeti / PCS Nepali text without altering
 * underlying stored data.
 */
export function NepaliText({
  text,
  encoding = "auto",
  fallback = "—",
  className,
  title,
  as: Component = "span",
}: NepaliTextProps) {
  if (text === null || text === undefined || String(text).trim() === "") {
    return <span className={className}>{fallback}</span>;
  }

  const raw = String(text);
  const formatted = formatNepaliDisplayText(raw, encoding);
  const isNepali = containsDevanagari(formatted);
  const resolvedTitle = title ?? (formatted !== raw ? `${formatted} (Stored: ${raw})` : undefined);

  return (
    <Component
      lang={isNepali ? "ne" : undefined}
      title={resolvedTitle}
      className={cn(isNepali && "font-nepali", className)}
    >
      {formatted}
    </Component>
  );
}
