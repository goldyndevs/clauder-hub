import { lazy, Suspense } from "react";
import { cn } from "../../lib/cn";

// The markdown parser is a large part of the page's code and the first screen rarely needs it: it loads with the first text shown.
const MarkdownRender = lazy(() => import("./MarkdownRender"));

/**
 * Agents and reviewers both write markdown, so rendering it as plain text loses
 * the structure they meant. The plain text shows for the moment the renderer loads.
 */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <Suspense fallback={<div className={cn("whitespace-pre-wrap font-serif leading-relaxed", className)}>{children}</div>}>
      <MarkdownRender className={className}>{children}</MarkdownRender>
    </Suspense>
  );
}
