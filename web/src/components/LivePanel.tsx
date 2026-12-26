import { ArrowRight, Copy, History, ListX, PanelRight, PanelRightClose, Pencil, Plus, Square, X, XCircle } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { ago } from "../lib/format";
import { useStopConfirm } from "../lib/hubSettings";
import { attempt, prefetchProject, useStore } from "../lib/store";
import type { LiveProject, LiveSession } from "../lib/types";
import { useConfirm } from "./Confirm";
import { ProjectMenu } from "./GlobalPage";
import { focusNeighbourTerminal, useSessionActions } from "./SessionActions";
import { useGlobalLive } from "./Shortcuts";
import { TabMenu } from "./TerminalTabs";
import { Button } from "./ui/Button";
import { Popover } from "./ui/Popover";

const OPEN_KEY = "clauder-hub:live-panel";

function storedOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

/** Whether the live panel shows, one choice for every project and the global page, remembered per browser. */
export const useLivePanel = create<{ open: boolean; toggle: () => void }>((set, get) => ({
  open: storedOpen(),
  toggle: () => {
    const open = !get().open;
    set({ open });
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      // The choice just does not persist.
    }
  },
}));

/** The switch for the live panel, next to the hub's name. */
export function LivePanelToggle() {
  const { open, toggle } = useLivePanel();
  const Icon = open ? PanelRightClose : PanelRight;
  return (
    <button
      onClick={toggle}
      title={open ? "Hide the live sessions panel" : "Show the live sessions of every project, on the right"}
      aria-label={open ? "Hide live sessions" : "Show live sessions"}
      aria-pressed={open}
      className="self-center rounded p-0.5 text-muted-foreground/70 hover:bg-muted hover:text-foreground"
    >
      <Icon size={13} />
    </button>
  );
}

export function Dot({ status }: { status: LiveSession["status"] }) {
  return (
    <span
      className={cn(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        status === "waiting"
          ? "bg-severity-warning animate-status-pulse"
          : status === "running"
            ? "bg-success animate-status-pulse"
            : status === "idle"
              ? "bg-success"
              : status === "done"
              ? "border border-success bg-transparent"
              : "bg-muted-foreground/40",
      )}
    />
  );
}

/**
 * Every project's open sessions, grouped by project, beside whatever page is
 * open: a click switches to the session (and its project, resuming it when it
 * stopped), and each project can start a new session or resume a recent one.
 * The list is the hub's (sessions.ts), so it outlives a restart.
 */
/**
 * Stops sessions' terminals and keeps them on the panel, to free the machine:
 * opening one later resumes it. Asks first, as any stop does.
 */
function useStopKeepOpen() {
  const confirmStop = useStopConfirm();
  return (targets: Array<{ projectId: string; session: LiveSession }>) => {
    const running = targets.filter((target) => target.session.live);
    if (!running.length) return;
    const one = running.length === 1;
    return confirmStop({
      title: one ? `Stop "${running[0].session.title}"?` : `Stop ${running.length} running sessions?`,
      description: `${one ? "It stays" : "They stay"} open here; opening ${one ? "it" : "one"} resumes the conversation.`,
      body: one ? undefined : <div className="space-y-0.5 text-[11px] text-muted-foreground">{running.map((target) => <div key={target.session.id} className="truncate">{target.session.title}</div>)}</div>,
      confirmLabel: "Stop",
      tone: "destructive",
      run: async () => {
        const here = useStore.getState().projectId;
        await Promise.all(running.map((target) => api.killSession(target.session.id, target.projectId === here ? undefined : target.projectId)));
        focusNeighbourTerminal(running.filter((target) => target.projectId === here).map((target) => target.session.id));
      },
    });
  };
}

export function LivePanel({ width }: { width: number }) {
  const toggle = useLivePanel((state) => state.toggle);
  const data = useGlobalLive((state) => state.projects);
  const projects = data ?? [];
  const count = projects.reduce((total, project) => total + project.open.length, 0);
  const stopped = projects.filter((project) => project.open.some((session) => !session.live));
  // Stopped ones have nothing to stop, so they go without asking.
  const closeStopped = () =>
    attempt(() => Promise.all(stopped.map((project) => api.closeOpenSessions(project.id, project.open.filter((session) => !session.live).map((session) => session.id)))));
  const stopKeepOpen = useStopKeepOpen();
  const running = projects.flatMap((project) => project.open.filter((session) => session.live).map((session) => ({ projectId: project.id, session })));

  return (
    <aside aria-label="Live sessions" style={{ width }} className="flex shrink-0 flex-col border-l bg-background">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <span className="text-xs font-semibold">Open sessions</span>
        <span className="grid h-4 min-w-[1rem] place-items-center rounded-full bg-muted px-1 text-[10px] font-semibold leading-none tabular-nums text-muted-foreground">{count}</span>
        <div className="flex-1" />
        <Button variant="ghost" size="icon" onClick={() => void stopKeepOpen(running)} disabled={!running.length} title="Stop every running session, in every project; they stay open here" aria-label="Stop running sessions">
          <Square size={12} />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => void closeStopped()} disabled={!stopped.length} title="Close every stopped session, in every project" aria-label="Close stopped sessions">
          <ListX size={13} />
        </Button>
        <Button variant="ghost" size="icon" onClick={toggle} title="Hide this panel" aria-label="Hide live sessions">
          <PanelRightClose size={13} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {data && !projects.length && <p className="px-3 py-4 text-xs text-muted-foreground">No session is open in any project.</p>}
        {projects.map((project) => (
          <ProjectGroup key={project.id} project={project} />
        ))}
      </div>
    </aside>
  );
}

function ProjectGroup({ project }: { project: LiveProject }) {
  const projectId = useStore((state) => state.projectId);
  const view = useStore((state) => state.view);
  const openProject = useStore((state) => state.openProject);
  const openSessionIn = useStore((state) => state.openSessionIn);
  const [starting, setStarting] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [menu, setMenu] = useState<{ session: LiveSession; x: number; y: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ x: number; y: number } | null>(null);
  const actions = useSessionActions();
  const confirm = useConfirm();
  const stopKeepOpen = useStopKeepOpen();
  const stop = (targets: LiveSession[]) => stopKeepOpen(targets.map((session) => ({ projectId: project.id, session })));
  const here = projectId === project.id;

  /**
   * Off the panel's list. A running one stops too, so that asks first; a
   * stopped one just goes, there being nothing to stop.
   */
  const close = (targets: LiveSession[], what: string) => {
    if (!targets.length) return;
    const run = async () => {
      await api.closeOpenSessions(project.id, targets.map((session) => session.id));
      if (here) focusNeighbourTerminal(targets.filter((session) => session.live).map((session) => session.id));
    };
    const running = targets.filter((session) => session.live).length;
    if (!running) return void attempt(run);
    return confirm({
      title: targets.length === 1 ? `Close "${targets[0].title}"?` : `Close ${what} in ${project.name}?`,
      description: `${running === 1 ? "Its terminal stops" : `${running} terminals stop`}; the conversation${targets.length > 1 ? "s are" : " is"} kept for a later resume.`,
      body:
        targets.length > 1 ? (
          <div className="space-y-0.5 text-[11px] text-muted-foreground">
            {targets.map((session) => (
              <div key={session.id} className="truncate">
                {session.title}
              </div>
            ))}
          </div>
        ) : undefined,
      confirmLabel: "Close",
      tone: "destructive",
      run,
    });
  };

  // Sized to the area the terminal will fill, so the TUI does not redraw at another width when the page attaches.
  const newSession = async () => {
    if (starting) return;
    setStarting(true);
    const main = document.querySelector("main");
    const cols = Math.max(80, Math.floor(((main?.clientWidth ?? window.innerWidth) - 40) / 7.8));
    const rows = Math.max(24, Math.floor((window.innerHeight - 140) / 17));
    const started = await attempt(() => api.startSessionIn(project.id, { cols, rows }));
    setStarting(false);
    if (!started) return;
    if (here) await useStore.getState().refreshSessions();
    openSessionIn(project.id, started.sessionId);
  };

  return (
    <div className="px-1.5 py-1">
      {projectMenu && <ProjectMenu project={project} x={projectMenu.x} y={projectMenu.y} onClose={() => setProjectMenu(null)} />}
      {/* The project's own menu, as on its card on the global page. */}
      <div
        className="group flex items-center gap-1 px-1.5 py-1"
        onMouseEnter={() => !here && prefetchProject(project.id)}
        onContextMenu={(event) => {
          event.preventDefault();
          setProjectMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <button
          onClick={() => openProject(project.id)}
          title={`Open ${project.name}`}
          className={cn("min-w-0 flex-1 truncate text-left text-[11px] font-semibold uppercase tracking-wide hover:text-foreground", here ? "text-foreground" : "text-muted-foreground")}
        >
          {project.name}
        </button>
        <Popover
          open={resumeOpen}
          onOpenChange={setResumeOpen}
          align="end"
          className="w-64 p-1"
          trigger={
            <Button variant="ghost" size="icon" className="h-6 w-6" title={`Resume a session of ${project.name}`} aria-label="Resume a session" disabled={!project.recent.length}>
              <History size={12} />
            </Button>
          }
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Resume</div>
          {project.recent.map((session) => (
            <button
              key={session.id}
              onClick={() => {
                setResumeOpen(false);
                // Opening a session that is not running resumes it (SessionView).
                openSessionIn(project.id, session.id);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
            >
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              {session.lastAt && <span className="shrink-0 text-[10px] text-muted-foreground">{ago(session.lastAt)}</span>}
            </button>
          ))}
        </Popover>
        <Button variant="ghost" size="icon" className="h-6 w-6" title={`New session in ${project.name}`} aria-label="New session" disabled={starting} onClick={() => void newSession()}>
          <Plus size={12} />
        </Button>
      </div>
      {project.open.map((session) => {
        const current = (here && view.kind === "session" && view.id === session.id) || (view.kind === "foreign" && view.projectId === project.id && view.id === session.id);
        const open = () => openSessionIn(project.id, session.id);
        return (
          // A row with its own close button inside, so not a <button> itself.
          <div
            key={session.id}
            role="button"
            tabIndex={0}
            onClick={open}
            onMouseEnter={() => !here && prefetchProject(project.id)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              open();
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ session, x: event.clientX, y: event.clientY });
            }}
            title={session.live ? session.title : `${session.title} (stopped; opening it resumes it)`}
            className={cn(
              "group/row flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
              current ? "bg-primary/15 text-foreground" : "hover:bg-muted",
              !session.live && !current && "text-muted-foreground",
            )}
          >
            <Dot status={session.status} />
            <span className="min-w-0 flex-1 truncate">{session.title}</span>
            {session.openInteractions > 0 && (
              <span className="grid h-4 min-w-[1rem] place-items-center rounded-full bg-severity-warning px-1 text-[10px] font-semibold leading-none tabular-nums text-background">
                {session.openInteractions}
              </span>
            )}
            {session.live && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  void stop([session]);
                }}
                title="Stop: frees its process, keeps it open here"
                aria-label={`Stop ${session.title}`}
                className="invisible grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground group-hover/row:visible group-focus-within/row:visible"
              >
                <Square size={10} />
              </button>
            )}
            <button
              onClick={(event) => {
                event.stopPropagation();
                void close([session], "it");
              }}
              title={session.live ? "Close: stops its terminal, after asking" : "Close"}
              aria-label={`Close ${session.title}`}
              className="invisible grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground group-hover/row:visible group-focus-within/row:visible"
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
      {menu && (
        <TabMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ["Open", ArrowRight, () => openSessionIn(project.id, menu.session.id)],
            ["Open in its project", ArrowRight, () => useStore.getState().switchToSession(project.id, menu.session.id), false, useStore.getState().projectId === project.id],
            ["Rename", Pencil, () => void actions.rename(menu.session, project.id)],
            ["Copy session UUID", Copy, () => void actions.copyId(menu.session)],
            ["Stop", Square, () => void stop([menu.session]), true, !menu.session.live],
            ["Stop All", Square, () => void stop(project.open), false, !project.open.some((session) => session.live)],
            ["Close", X, () => void close([menu.session], "it"), true],
            ["Close Stopped", ListX, () => void close(project.open.filter((session) => !session.live), "the stopped ones"), false, !project.open.some((session) => !session.live)],
            ["Close Others", XCircle, () => void close(project.open.filter((session) => session.id !== menu.session.id), "the others"), false, project.open.length < 2],
            ["Close All", XCircle, () => void close(project.open, "all")],
          ]}
        />
      )}
    </div>
  );
}
