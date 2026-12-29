import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { ConfirmProvider } from "./components/Confirm";
import { ForeignSessionView } from "./components/ForeignSessionView";
import { GlobalShell, HubSettingsPage } from "./components/GlobalPage";
import { GLOBAL_ID } from "./lib/project";
import { LivePanel, useLivePanel } from "./components/LivePanel";
import { ResizeHandle } from "./components/ResizeHandle";
import { SessionView } from "./components/SessionView";
import { GlobalLiveFeed, ShortcutKeys, useWaitingCount } from "./components/Shortcuts";
import { FileTabs } from "./components/FileTabs";
// import { RunningDock } from "./components/RunningDock";
import { TerminalTabs } from "./components/TerminalTabs";
import { FOCUS_SESSIONS_EVENT, MobileBar, Sidebar } from "./components/Sidebar";
import { cn } from "./lib/cn";
import { useOpenFiles } from "./lib/openFiles";
import { ClaudeBanner } from "./components/ClaudeBanner";
import { useShallow } from "zustand/react/shallow";
import { useStore, type Page } from "./lib/store";
import { useMediaQuery } from "./lib/useMediaQuery";
import { usePersistentWidth } from "./lib/usePersistentWidth";

// Pages load when first opened: the first screen needs only the shell, the sidebar and a session.
const AutomationPage = lazy(() => import("./components/AutomationPage").then((m) => ({ default: m.AutomationPage })));
const CategoriesPage = lazy(() => import("./components/CategoriesPage").then((m) => ({ default: m.CategoriesPage })));
const ChannelsPage = lazy(() => import("./components/ChannelsPage").then((m) => ({ default: m.ChannelsPage })));
const ClaudeSettingsPage = lazy(() => import("./components/ClaudeSettingsPage").then((m) => ({ default: m.ClaudeSettingsPage })));
const FileView = lazy(() => import("./components/FileView").then((m) => ({ default: m.FileView })));
const HubPromptsPage = lazy(() => import("./components/HubPromptsPage").then((m) => ({ default: m.HubPromptsPage })));
const InboxPage = lazy(() => import("./components/InboxPage").then((m) => ({ default: m.InboxPage })));
const McpSuggestionsPage = lazy(() => import("./components/McpPage").then((m) => ({ default: m.McpSuggestionsPage })));
const OverviewPage = lazy(() => import("./components/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const PresetsPage = lazy(() => import("./components/PresetsPage").then((m) => ({ default: m.PresetsPage })));
const VariablesPage = lazy(() => import("./components/VariablesPage").then((m) => ({ default: m.VariablesPage })));
const DefinitionsPage = lazy(() => import("./components/ProjectPages").then((m) => ({ default: m.DefinitionsPage })));
const HooksPage = lazy(() => import("./components/ProjectPages").then((m) => ({ default: m.HooksPage })));
const InstructionsPage = lazy(() => import("./components/ProjectPages").then((m) => ({ default: m.InstructionsPage })));
const McpServersPage = lazy(() => import("./components/ProjectPages").then((m) => ({ default: m.McpServersPage })));
const PluginsPage = lazy(() => import("./components/ProjectPages").then((m) => ({ default: m.PluginsPage })));

const COLLAPSED_KEY = "clauder-hub:sidebar-collapsed";

/**
 * The one toast: the primary orange, rounded and soft, an icon saying how it
 * went, a little see-through until the pointer is on it.
 */
function Toast({ text, failed }: { text: string; failed: boolean }) {
  const Icon = failed ? AlertTriangle : CheckCircle2;
  return (
    <div
      role={failed ? "alert" : "status"}
      className={cn(
        "fixed bottom-4 left-1/2 z-[60] flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs opacity-85 shadow-lg shadow-black/25 transition-opacity animate-in fade-in-0 slide-in-from-bottom-2 hover:opacity-100 sm:max-w-lg",
        failed ? "bg-primary text-primary-foreground" : "bg-success text-success-foreground",
      )}
    >
      <Icon size={15} className="shrink-0" />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
}

/** While another project is read, a thin bar along the top; the page under it stays usable. */
function SwitchingBar() {
  const switching = useStore((state) => state.switching);
  if (!switching) return null;
  return (
    <div role="progressbar" aria-label={`Opening ${switching}`} title={`Opening ${switching}...`} className="pointer-events-none fixed inset-x-0 top-0 z-[70] h-0.5 overflow-hidden bg-primary/20">
      <div className="switching-bar h-full w-2/5 bg-primary" />
    </div>
  );
}

/** The Office is one page for every project: a project's #/<id>/office goes there. */
function ToGlobalOffice() {
  useEffect(() => {
    window.location.hash = "#/global/office";
  }, []);
  return null;
}

const PAGE_VIEW: Record<Page, () => ReactNode> = {
  overview: () => <OverviewPage />,
  office: () => <ToGlobalOffice />,
  inbox: () => <InboxPage />,
  automation: () => <AutomationPage />,
  instructions: () => <InstructionsPage />,
  agents: () => <DefinitionsPage key="agents" kind="agents" />,
  skills: () => <DefinitionsPage key="skills" kind="skills" />,
  commands: () => <DefinitionsPage key="commands" kind="commands" />,
  "mcp-servers": () => <McpServersPage />,
  variables: () => <VariablesPage />,
  hooks: () => <HooksPage />,
  plugins: () => <PluginsPage />,
  channels: () => <ChannelsPage />,
  "hub-prompts": () => <HubPromptsPage />,
  "claude-settings": () => <ClaudeSettingsPage />,
  "mcp-suggestions": () => <McpSuggestionsPage />,
  presets: () => <PresetsPage />,
  categories: () => <CategoriesPage />,
  "hub-settings": () => <HubSettingsPage />,
};

export default function App() {
  const { boot, view, toast, health, windowed, projectId } = useStore(useShallow((state) => ({ boot: state.boot, view: state.view, toast: state.toast, health: state.health, windowed: state.windowed, projectId: state.projectId })));
  const [error, setError] = useState<string | null>(null);
  const left = usePersistentWidth("clauder-hub:sidebar-width", 280, { min: 220, max: 480 });
  const right = usePersistentWidth("clauder-hub:live-panel-width", 260, { min: 200, max: 420 });
  const livePanel = useLivePanel((state) => state.open);
  // Below md the sidebar is a drawer over the page, opened from the top bar.
  const wide = useMediaQuery("(min-width: 768px)");
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // Private windows and blocked site data: the preference just does not persist.
    }
  }, [collapsed]);

  // Going anywhere closes the drawer, and so does growing past md.
  useEffect(() => setDrawer(false), [view, wide]);

  // Closing or reloading the browser tab asks first while a terminal runs or a file is open.
  // A browser only allows its own dialog here, with its own wording.
  const running = useStore((state) => state.sessions.some((session) => session.live));
  const filesOpen = useOpenFiles((state) => state.tabs.length > 0);
  const busyTab = running || filesOpen;
  useEffect(() => {
    if (!busyTab) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [busyTab]);

  // Ctrl+` from anywhere, the terminal and the editor included (caught before they see it):
  // the sidebar comes out on its Sessions tab and the live sessions light up.
  useEffect(() => {
    if (windowed) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.code !== "Backquote") return;
      event.preventDefault();
      event.stopPropagation();
      setCollapsed(false);
      if (!wide) setDrawer(true);
      // After the sidebar has had a frame to mount, if it was folded away.
      window.setTimeout(() => window.dispatchEvent(new Event(FOCUS_SESSIONS_EVENT)), 30);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [windowed, wide]);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  useEffect(() => {
    boot().catch((cause: Error) => setError(cause.message));
  }, [boot]);

  // The browser tab is named after the project, in every view and window, so several hubs tell apart;
  // led by how many sessions of any project wait on you.
  const waiting = useWaitingCount();
  useEffect(() => {
    if (health) document.title = waiting ? `(${waiting}) ${health.project}` : health.project;
  }, [health, waiting]);

  // Until the project has answered, nothing below may ask it anything.
  if (!health) return <div className="grid h-screen place-items-center text-xs text-muted-foreground">Opening the project...</div>;
  // #/global is the hub's own context: every project at once, not one project's sidebar.
  if (projectId === GLOBAL_ID) {
    return (
      <ConfirmProvider>
        <GlobalShell />
        <SwitchingBar />
        <GlobalLiveFeed />
        <ShortcutKeys />
        {(error || toast) && <Toast text={(error ?? toast?.text)!} failed={Boolean(error) || toast?.tone === "error"} />}
      </ConfirmProvider>
    );
  }

  const content =
    view.kind === "session" ? (
      <SessionView key={view.id} id={view.id} />
    ) : view.kind === "foreign" ? (
      <ForeignSessionView key={`${view.projectId}/${view.id}`} projectId={view.projectId} id={view.id} />
    ) : (
      <Suspense fallback={<div className="p-6 text-xs text-muted-foreground">Loading...</div>}>{view.kind === "file" ? <FileView key={view.path} path={view.path} /> : PAGE_VIEW[view.page]()}</Suspense>
    );

  return (
    <ConfirmProvider>
      {/* Keyed by project: switching remounts everything, so nothing of the last one lingers. */}
      <div key={projectId} className="flex h-screen overflow-hidden">
        {/* A window of its own holds one session, nothing else. */}
        {!windowed && wide && <Sidebar width={left.width} collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />}
        {!windowed && wide && !collapsed && <ResizeHandle onDrag={left.resizeBy} onReset={left.reset} />}
        {!windowed && !wide && (
          <>
            {drawer && <div className="fixed inset-0 z-40 bg-foreground/40 animate-in fade-in-0" onClick={() => setDrawer(false)} />}
            {/* Kept mounted so it can slide; inert while closed, so its controls are out of the tab order. */}
            <div
              inert={!drawer}
              className={cn("fixed inset-y-0 left-0 z-40 flex border-r bg-background transition-transform duration-200", drawer ? "translate-x-0 shadow-xl" : "-translate-x-full")}
            >
              <Sidebar width="min(280px, 85vw)" collapsed={false} onToggle={() => setDrawer(false)} drawer />
            </div>
          </>
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          {!windowed && !wide && <MobileBar onMenu={() => setDrawer(true)} />}
          <ClaudeBanner />
          {!windowed && <TerminalTabs />}
          {!windowed && <FileTabs active={view.kind === "file" ? view.path : null} />}
          {/* Replaced by the terminal tabs above for now; kept to bring back. */}
          {/* {!windowed && <RunningDock />} */}
          <div className="min-h-0 flex-1">{content}</div>
        </main>
        {/* Every project's live sessions, to switch between them. */}
        {!windowed && wide && livePanel && <ResizeHandle onDrag={(delta) => right.resizeBy(-delta)} onReset={right.reset} />}
        {!windowed && wide && livePanel && <LivePanel width={right.width} />}
        <SwitchingBar />
        <GlobalLiveFeed />
        <ShortcutKeys />

        {(error || toast) && <Toast text={(error ?? toast?.text)!} failed={Boolean(error) || toast?.tone === "error"} />}
      </div>
    </ConfirmProvider>
  );
}
