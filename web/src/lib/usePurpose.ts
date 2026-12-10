import { useState } from "react";
import { api } from "./api";
import { attempt, useStore } from "./store";
import type { PurposeKind } from "./types";

/** A form or hub task for a given project rather than the open one, and where its session opens (the Office page). */
export interface FormScope {
  id: string;
  name: string;
  onOpen: (sessionId: string) => void;
  /** How what it starts runs; the Office starts everything with bypassPermissions. */
  permissionMode?: string;
}

/**
 * Opens a Claude session for one configuration purpose and goes straight to
 * its terminal; from a form, with what was filled in as the draft.
 */
export function usePurpose(scope?: FormScope): { starting: boolean; start: (kind: PurposeKind, targetId?: string, draft?: Record<string, unknown>) => Promise<void> } {
  const go = useStore((state) => state.go);
  const [starting, setStarting] = useState(false);
  const start = async (kind: PurposeKind, targetId?: string, draft?: Record<string, unknown>) => {
    if (starting) return;
    setStarting(true);
    // Roughly the terminal panel's size, so the TUI does not redraw at another width on attach.
    const cols = Math.max(80, Math.floor((window.innerWidth - 340) / 7.8));
    const rows = Math.max(24, Math.floor((window.innerHeight - 220) / 17));
    const started = await attempt(() => api.startPurpose(kind, targetId, { cols, rows, permissionMode: scope?.permissionMode }, draft, scope?.id));
    setStarting(false);
    if (!started) return;
    if (scope) return scope.onOpen(started.sessionId);
    await useStore.getState().refreshSessions();
    go({ kind: "session", id: started.sessionId });
  };
  return { starting, start };
}
