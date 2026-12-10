import * as Dialog from "@radix-ui/react-dialog";
import { Check, Filter, Maximize2, Minimize2, Pencil, Play, Plus, Target, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { compact } from "../lib/format";
import { create } from "zustand";
import { attempt, useLive, useStore } from "../lib/store";
import type { FormScope } from "../lib/usePurpose";
import type { Job, Office, OfficeAgent, OfficeGoal, OfficeProject, OfficeSession, OfficeTodayItem, OfficeTool } from "../lib/types";
import { useConfirm } from "./Confirm";
import { JobForm, RunForm } from "./HubForms";
import { sessionColour } from "./office/pixel";
import { buildLayout, drawBackground, drawFrame, T, World, type Actor, type Work } from "./office/world";
import { PageHeader } from "./Page";
import { ForeignSessionView } from "./ForeignSessionView";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Checkbox";
import { Popover } from "./ui/Popover";

/**
 * #/global/office: every project as one little pixel office. Agents are staff
 * with desks in their departments' rooms (a shared agent has one desk, a
 * project's own is labelled with it); every live session has Claude at a lead
 * desk, and an agent a session sends out walks over, then works at its desk.
 * Two whiteboards on the wall: today's automation, and what is being done now.
 * Everything done here stays here: sessions and forms open over the office,
 * in the project they belong to. A filter hides projects and kinds of staff.
 */

const MONO = { fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace' };

function toolText(tool: OfficeTool | null): string {
  if (!tool) return "";
  return tool.summary ? `${tool.name}: ${tool.summary}` : tool.name;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function OfficePage() {
  // Another project's events reach this page as "projects".
  const office = useLive(() => api.globalOffice(), ["office", "projects", "sessions", "transcript", "runs", "jobs", "interactions"]);
  const overview = useLive(() => api.globalOverview(), ["projects", "sessions"]);
  const tokensToday = (overview.data ?? []).reduce((total, project) => total + project.tokensToday, 0);
  const [filter, setFilter] = useFilter();
  // Everything done here stays here: forms and sessions open over the office.
  const [form, setForm] = useState<Form>(null);
  const openSession = usePeek((state) => state.open);
  const scope = (project: OfficeProject): FormScope => ({ ...project, permissionMode: BYPASS, onOpen: (sessionId) => openSession(project.id, sessionId) });
  // Full screen: the office over the whole app, sidebar and panels included.
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const key = (event: KeyboardEvent) =>
      event.key === "Escape" &&
      !document.querySelector('[data-office-panel], [role="dialog"]') &&
      // Esc in a goal's field cancels the field, not full screen.
      !(event.target instanceof HTMLElement && event.target.closest("input, textarea, select")) &&
      setFull(false);
    // Captured, so a terminal that still has the focus behind the office cannot swallow it.
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [full]);

  return (
    <div className={full ? "fixed inset-0 z-50 overflow-y-auto overflow-x-hidden bg-[#202028]" : "h-full overflow-y-auto"}>
      {form?.kind === "job" && <JobForm job={form.job} scope={scope(form.project)} onClose={() => setForm(null)} />}
      {form?.kind === "run" && <RunForm scope={scope(form.project)} onClose={() => setForm(null)} />}
      <SessionModal />
      <div className={full ? "h-full" : "space-y-3 p-5"}>
        {!full && <PageHeader
          group="Global"
          title="Office"
          description="Every project's agents as staff: who is at work, for which session, and today's automation."
          action={
            <>
              {overview.data && <span className="self-center text-xs text-muted-foreground">{compact(tokensToday)} tokens today</span>}
              {office.data && <OfficeFilter office={office.data} filter={filter} onChange={setFilter} />}
              <Button onClick={() => setFull(true)} title="Full screen" aria-label="Full screen">
                <Maximize2 size={13} />
              </Button>
            </>
          }
        />}
        {office.error && <p className="text-xs text-destructive">{office.error}</p>}
        {office.data ? <OfficeMap office={office.data} filter={filter} onFilter={setFilter} full={full} onExit={() => setFull(false)} onForm={setForm} /> : !office.error && <p className="text-xs text-muted-foreground">Opening the office...</p>}
        {office.data && !full && <GoalsBoard goals={office.data.goals} filter={filter} />}
      </div>
    </div>
  );
}

type Form = { kind: "job"; job?: Job; project: OfficeProject } | { kind: "run"; project: OfficeProject } | null;

/** The session shown over the office, in its own project. */
const usePeek = create<{ peek: { projectId: string; id: string } | null; open: (projectId: string, id: string) => void; close: () => void }>((set) => ({
  peek: null,
  open: (projectId, id) => set({ peek: { projectId, id } }),
  close: () => set({ peek: null }),
}));

/** What the office leaves out: projects, and kinds of staff. Remembered in this browser. */
interface OfficeFilterState {
  hidden: string[];
  builtIn: boolean;
  shared: boolean;
  sessions: boolean;
}

const FILTER_KEY = "clauder-hub:office-filter";
const NO_FILTER: OfficeFilterState = { hidden: [], builtIn: true, shared: true, sessions: true };

function useFilter(): [OfficeFilterState, (next: OfficeFilterState) => void] {
  const [filter, setFilter] = useState<OfficeFilterState>(() => {
    try {
      return { ...NO_FILTER, ...JSON.parse(localStorage.getItem(FILTER_KEY) ?? "{}") };
    } catch {
      return NO_FILTER;
    }
  });
  const change = (next: OfficeFilterState) => {
    setFilter(next);
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(next));
    } catch {
      // Private windows and blocked site data: the filter just is not remembered.
    }
  };
  return [filter, change];
}

/** Every project the office knows of: those with agents, sessions or runs today. */
function projectsOf(office: Office): OfficeProject[] {
  const byId = new Map<string, OfficeProject>();
  for (const item of [...office.sessions.map((session) => session.project), ...office.today.map((entry) => entry.project), ...office.agents.flatMap((agent) => (agent.project ? [agent.project] : []))])
    byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function OfficeFilter({ office, filter, onChange, className }: { office: Office; filter: OfficeFilterState; onChange: (next: OfficeFilterState) => void; className?: string }) {
  const projects = useLive(() => api.projects(), ["projects"]);
  const all = [...new Map([...(projects.data ?? []).filter((item) => item.exists).map((item) => ({ id: item.id, name: item.name })), ...projectsOf(office)].map((item) => [item.id, item])).values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  const off = filter.hidden.length + (filter.builtIn ? 0 : 1) + (filter.shared ? 0 : 1) + (filter.sessions ? 0 : 1);
  const toggle = (id: string, on: boolean) => onChange({ ...filter, hidden: on ? filter.hidden.filter((item) => item !== id) : [...filter.hidden, id] });
  return (
    <Popover
      align="end"
      className="w-64 space-y-2 p-2"
      trigger={
        <Button className={className} title="Show or hide projects and staff" aria-label="Filter">
          <Filter size={13} /> {off > 0 && <span className="text-[10px] font-semibold text-primary">{off}</span>}
        </Button>
      }
    >
      <div className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Show</div>
      <Checkbox label="Sessions (Claude at the lead desks)" checked={filter.sessions} onCheckedChange={(on) => onChange({ ...filter, sessions: on })} />
      <Checkbox label="Built-in agents (robots)" checked={filter.builtIn} onCheckedChange={(on) => onChange({ ...filter, builtIn: on })} />
      <Checkbox label="User and plugin agents" checked={filter.shared} onCheckedChange={(on) => onChange({ ...filter, shared: on })} />
      <div className="flex items-center justify-between border-t px-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Projects
        <button type="button" className="font-normal normal-case text-primary hover:underline" onClick={() => onChange({ ...filter, hidden: filter.hidden.length ? [] : all.map((item) => item.id) })}>
          {filter.hidden.length ? "Show all" : "Hide all"}
        </button>
      </div>
      <div className="max-h-64 space-y-1.5 overflow-y-auto">
        {all.map((project) => (
          <Checkbox key={project.id} id={`office-project-${project.id}`} label={project.name} checked={!filter.hidden.includes(project.id)} onCheckedChange={(on) => toggle(project.id, on)} />
        ))}
      </div>
      <p className="px-1 text-[10px] text-muted-foreground">A hidden agent still comes in while a shown session has it at work.</p>
    </Popover>
  );
}

/** A session over the office: header and terminal, in its own project. Esc goes to the terminal, not the modal. */
function SessionModal() {
  const peek = usePeek((state) => state.peek);
  const close = usePeek((state) => state.close);
  return (
    <Dialog.Root open={Boolean(peek)} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-foreground/40 animate-in fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => event.preventDefault()}
          className="fixed left-1/2 top-1/2 z-50 flex h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-6xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-card shadow-xl focus:outline-none animate-in fade-in-0 zoom-in-95 sm:h-[calc(100dvh-4rem)] sm:w-[calc(100%-4rem)]"
        >
          <Dialog.Title className="sr-only">Session</Dialog.Title>
          {peek && (
            <ForeignSessionView
              key={`${peek.projectId}/${peek.id}`}
              projectId={peek.projectId}
              id={peek.id}
              permissionMode={BYPASS}
              extra={
                <Dialog.Close asChild>
                  <Button variant="ghost" size="icon" title="Back to the office" aria-label="Close">
                    <X size={15} />
                  </Button>
                </Dialog.Close>
              }
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Everything the Office starts or resumes runs without asking: the person handed the work over. */
const BYPASS = "bypassPermissions";

/** A terminal the size of the session modal, so the TUI does not redraw at another width when it opens. */
function modalSize(): { cols: number; rows: number } {
  const width = Math.min(window.innerWidth - 64, 1152);
  return { cols: Math.max(80, Math.floor((width - 40) / 7.8)), rows: Math.max(24, Math.floor((window.innerHeight - 220) / 17)) };
}

/** A plain session in a project, opened in the modal. */
async function newSession(project: OfficeProject): Promise<void> {
  const started = await attempt(() => api.startSessionIn(project.id, { ...modalSize(), permissionMode: BYPASS }));
  if (started) usePeek.getState().open(project.id, started.sessionId);
}

function useSize(ref: React.RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function OfficeMap({
  office: everything,
  filter,
  onFilter,
  full,
  onExit,
  onForm,
}: {
  office: Office;
  filter: OfficeFilterState;
  onFilter: (next: OfficeFilterState) => void;
  full: boolean;
  onExit: () => void;
  onForm: (form: Form) => void;
}) {
  const peek = usePeek((state) => state.open);
  // What the filter leaves: shown projects' sessions and runs.
  const office = useMemo((): Office => {
    const shown = (project: OfficeProject | null) => !project || !filter.hidden.includes(project.id);
    return {
      ...everything,
      sessions: filter.sessions ? everything.sessions.filter((session) => shown(session.project)) : [],
      today: everything.today.filter((item) => shown(item.project)),
    };
  }, [everything, filter]);
  const projects = useLive(() => api.projects(), ["projects"]);
  const targets = (projects.data ?? []).filter((item) => item.exists && !filter.hidden.includes(item.id)).map((item) => ({ id: item.id, name: item.name }));
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = useSize(wrap);
  // On the page: whole pixels, centred. Full screen: the office stretched to the window's width,
  // its floor long enough to reach the bottom.
  const cols = full ? Math.max(26, Math.floor(width / (T * 2)) || 26) : Math.max(26, Math.min(64, Math.floor(width / (T * (width >= 900 ? 2 : 1))) || 26));
  const scale = full && width ? width / (cols * T) : width >= 900 ? 2 : 1;
  // Rounded up, the last row is cut at the window's edge rather than leaving a gap or a scrollbar.
  const minRows = full && height ? Math.ceil(height / (T * scale)) : 0;

  // Who is out on which session, by agent name.
  const work = useMemo(() => {
    const byAgent = new Map<string, Work[]>();
    for (const session of office.sessions) {
      for (const sub of session.subagents) {
        const list = byAgent.get(sub.agentKey) ?? [];
        list.push({ session, description: sub.description, tool: sub.tool });
        byAgent.set(sub.agentKey, list);
      }
    }
    return byAgent;
  }, [office.sessions]);

  // The filter's staff, and any agent at work for a shown session. Agents at work that no file
  // lists (a fork, a renamed one) get a desk as visitors.
  const agents = useMemo(() => {
    const allowed = (agent: OfficeAgent) =>
      agent.project ? !filter.hidden.includes(agent.project.id) : agent.scope === "built-in" ? filter.builtIn : filter.shared;
    const known = new Set(office.agents.map((agent) => agent.key));
    const visitors: OfficeAgent[] = office.sessions
      .flatMap((session) => session.subagents)
      .filter((sub, index, all) => !known.has(sub.agentKey) && all.findIndex((other) => other.agentKey === sub.agentKey) === index)
      .map((sub) => ({ key: sub.agentKey, name: sub.agentType, description: "Not in any project's agent list.", scope: "built-in", model: null, project: null, department: "Visitors", source: "guess" }));
    return [...office.agents.filter((agent) => allowed(agent) || work.has(agent.key)), ...visitors];
  }, [office, work, filter]);

  const signature = `${cols}|${minRows}|${Math.max(3, office.sessions.length)}|${agents.map((agent) => `${agent.key}=${agent.department}`).join(",")}`;
  const layout = useMemo(() => {
    const rooms = [...new Set(agents.map((agent) => agent.department))];
    rooms.sort((a, b) => {
      const ia = office.departments.indexOf(a);
      const ib = office.departments.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
    });
    return buildLayout(cols, office, agents, rooms, minRows);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const world = useRef<World | null>(null);
  if (!world.current) world.current = new World(layout);
  useEffect(() => {
    world.current!.sync(layout, office, agents, work);
  }, [layout, office, agents, work]);

  // The background is drawn once per layout and hour.
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const timer = setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const background = useMemo(() => {
    const bg = document.createElement("canvas");
    bg.width = layout.cols * T;
    bg.height = layout.rows * T;
    drawBackground(bg.getContext("2d")!, layout, hour);
    return bg;
  }, [layout, hour]);

  const hoverRef = useRef<Actor | null>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    let frame = 0;
    let last = performance.now();
    let carry = 0;
    let tick = 0;
    const loop = (now: number) => {
      carry += Math.min(250, now - last);
      last = now;
      while (carry >= 1000 / 60) {
        world.current!.step();
        carry -= 1000 / 60;
        tick += 1;
      }
      drawFrame(ctx, background, world.current!, tick, new Date(), hoverRef.current);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [background]);

  const [hover, setHover] = useState<{ actor: Actor; x: number; y: number } | null>(null);
  const [panel, setPanel] = useState<{ key: string; x: number; y: number } | null>(null);
  const pointAt = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    return { actor: world.current!.hit(x / scale, y / scale), x: event.clientX, y: event.clientY };
  };

  const [showGoals, setShowGoals] = useState(false);
  const px = (tiles: number) => tiles * T * scale;
  const panelAgent = panel ? agents.find((agent) => agent.key === panel.key) : null;
  const departments = [...new Set([...office.departments, ...agents.map((agent) => agent.department)])].filter((name) => name !== "Visitors");

  return (
    <div ref={wrap} className={full ? "h-full w-full" : "w-full"}>
      <div className={cn("relative mx-auto overflow-hidden", !full && "rounded-lg shadow-lg outline outline-4 outline-[#202028]")} style={{ width: px(layout.cols), height: full && layout.rows === minRows ? height : px(layout.rows) }}>
        {full && (
          <div className="absolute right-2 top-2 z-10 flex gap-1">
            <button
              type="button"
              className={cn("rounded border-2 border-[#202028] p-1 text-[#202028] hover:bg-[#f8f8f8]", showGoals ? "bg-[#f8d860]" : "bg-[#f8f8f8]/80")}
              title="Goals"
              aria-label="Goals"
              onClick={() => setShowGoals(!showGoals)}
            >
              <Target size={14} />
            </button>
            <OfficeFilter office={everything} filter={filter} onChange={onFilter} className="h-auto rounded border-2 border-[#202028] bg-[#f8f8f8]/80 p-1 text-[#202028] hover:bg-[#f8f8f8]" />
            <button
              type="button"
              className="rounded border-2 border-[#202028] bg-[#f8f8f8]/80 p-1 text-[#202028] hover:bg-[#f8f8f8]"
              title="Exit full screen (Esc)"
              aria-label="Exit full screen"
              onClick={onExit}
            >
              <Minimize2 size={14} />
            </button>
          </div>
        )}
        <canvas
          ref={canvas}
          width={layout.cols * T}
          height={layout.rows * T}
          className="absolute inset-0 block"
          style={{ width: px(layout.cols), height: px(layout.rows), imageRendering: "pixelated", cursor: hover ? "pointer" : "default" }}
          onMouseMove={(event) => {
            const at = pointAt(event);
            hoverRef.current = at.actor;
            setHover(at.actor ? { actor: at.actor, x: at.x, y: at.y } : null);
          }}
          onMouseLeave={() => {
            hoverRef.current = null;
            setHover(null);
          }}
          onClick={(event) => {
            const at = pointAt(event);
            if (!at.actor) return setPanel(null);
            if (at.actor.kind === "lead" && at.actor.session) peek(at.actor.session.project.id, at.actor.session.id);
            else setPanel({ key: at.actor.id.slice("agent:".length), x: at.x, y: at.y });
          }}
        />

        <Board rect={layout.boards[0]} scale={scale} title="TODAY'S AUTOMATION" action={<BoardAction label="job" title="New job" projects={targets} onPick={(project) => onForm({ kind: "job", project })} />}>
          <TodayBoard items={office.today} projects={targets} onForm={onForm} />
        </Board>
        <Board
          rect={layout.boards[1]}
          scale={scale}
          title="WORKING ON NOW"
          action={
            <>
              <BoardAction label="session" title="New session, opened here" projects={targets} onPick={(project) => void newSession(project)} />
              <BoardAction label="run" title="Queue an unattended run" projects={targets} onPick={(project) => onForm({ kind: "run", project })} />
            </>
          }
        >
          <NowBoard sessions={office.sessions} />
        </Board>

        {layout.zones.map((zone) => (
          <Sign key={zone.name} left={px(zone.x) + 4} top={px(zone.y) - 7 * scale} colour={zone.colour}>
            {zone.name}
          </Sign>
        ))}
        <Sign left={px(layout.lounge.x) + 4} top={px(layout.lounge.y) - 7 * scale} colour="#5a7a8a">
          Lounge
        </Sign>

        {hover && !panel && (
          <Floating x={hover.x} y={hover.y} className="pointer-events-none max-w-[260px] rounded border-2 border-[#202028] bg-[#f8f8f8] px-2 py-1 text-[11px] leading-tight text-[#202028] shadow">
            <div className="font-bold">{hover.actor.kind === "lead" ? `Claude · ${hover.actor.name}` : hover.actor.name}</div>
            {hover.actor.kind === "lead" && hover.actor.session && <div className="text-[#3050d0]">{hover.actor.session.project.name}</div>}
            <div className="text-[#505060]">{statusLine(hover.actor)}</div>
          </Floating>
        )}

        {panel && panelAgent && (
          <AgentPanel
            agent={panelAgent}
            work={work.get(panelAgent.key) ?? []}
            departments={departments}
            x={panel.x}
            y={panel.y}
            onClose={() => setPanel(null)}
          />
        )}

        {full && showGoals && (
          <div className="absolute inset-x-2 bottom-2 z-10 max-h-[55%] overflow-y-auto">
            <GoalsBoard goals={everything.goals} filter={filter} />
          </div>
        )}
      </div>
    </div>
  );
}

function statusLine(actor: Actor): string {
  if (actor.kind === "lead") {
    if (actor.waiting) return "Needs you! Click to open.";
    if (actor.busy) return toolText(actor.session?.tool ?? null) || "Working...";
    return "Idle at the desk. Click to open.";
  }
  const first = actor.work[0];
  if (first) return `${first.session.title}: ${toolText(first.tool) || first.description || "working"}`;
  return "Free";
}

function Sign({ left, top, colour, children }: { left: number; top: number; colour: string; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute rounded-sm border-2 border-[#202028] px-1.5 text-[10px] font-bold uppercase leading-[14px] text-white shadow-[2px_2px_0_#202028]"
      style={{ ...MONO, left, top, backgroundColor: colour }}
    >
      {children}
    </div>
  );
}

/** A board's "+" button; with more than one project shown, it asks which first. */
function BoardAction({ label, title, projects, onPick }: { label: string; title: string; projects: OfficeProject[]; onPick: (project: OfficeProject) => void }) {
  const [open, setOpen] = useState(false);
  const button = (onClick?: () => void) => (
    <button
      type="button"
      className="inline-flex shrink-0 items-center border border-[#3050d0] px-1 font-bold leading-tight text-[#3050d0] hover:bg-[#3050d0] hover:text-white disabled:opacity-40"
      title={projects.length ? title : "Show a project first"}
      disabled={!projects.length}
      onClick={onClick}
    >
      <Plus size={9} strokeWidth={3} />
      {label}
    </button>
  );
  if (projects.length === 1) return button(() => onPick(projects[0]));
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="max-h-72 w-56 overflow-y-auto p-1" trigger={button()}>
      <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{title}, in</div>
      {projects.map((project) => (
        <button
          key={project.id}
          type="button"
          className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
          onClick={() => {
            setOpen(false);
            onPick(project);
          }}
        >
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
        </button>
      ))}
    </Popover>
  );
}

function Board({ rect, scale, title, action, children }: { rect: { x: number; y: number; w: number; h: number }; scale: number; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div
      className="absolute flex flex-col overflow-hidden text-[#202028]"
      style={{ ...MONO, left: rect.x * T * scale + 4, top: (rect.y * T - 6) * scale + 3, width: rect.w * T * scale - 8, height: (rect.h * T + 8) * scale - 6 }}
    >
      <div className={cn("flex shrink-0 items-center gap-1 font-bold text-[#3050d0]", scale > 1 ? "text-[11px]" : "text-[9px]")}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {action}
      </div>
      <div className={cn("min-h-0 flex-1 overflow-y-auto leading-snug", scale > 1 ? "text-[11px]" : "text-[9px]")}>{children}</div>
    </div>
  );
}

const TODAY_MARK: Record<OfficeTodayItem["status"], { mark: string; className: string }> = {
  upcoming: { mark: "o", className: "text-[#606070]" },
  queued: { mark: "…", className: "text-[#c08010]" },
  running: { mark: "▶", className: "text-[#3050d0] font-bold" },
  done: { mark: "✓", className: "text-[#209050] line-through" },
  stopped: { mark: "✗", className: "text-[#d03030]" },
  cancelled: { mark: "-", className: "text-[#a0a0a8] line-through" },
};

function TodayBoard({ items, projects, onForm }: { items: OfficeTodayItem[]; projects: OfficeProject[]; onForm: (form: Form) => void }) {
  const peek = usePeek((state) => state.open);
  const confirm = useConfirm();
  if (items.length === 0) {
    return (
      <p className="text-[#606070]">
        Nothing scheduled today.{" "}
        {projects.length > 0 && (
          <BoardAction label="job" title="New job" projects={projects} onPick={(project) => onForm({ kind: "job", project })} />
        )}
      </p>
    );
  }
  return (
    <ul>
      {items.map((item) => {
        const look = TODAY_MARK[item.status];
        const act = () => {
          if (item.sessionId) peek(item.project.id, item.sessionId);
          else if (item.status === "upcoming" && item.jobId) {
            void confirm({
              title: `Run '${item.name}' now?`,
              description: "Joins the queue as an unattended session, with its default parameters.",
              confirmLabel: "Queue it",
              run: async () => {
                await api.runJob(item.jobId!, undefined, item.project.id, BYPASS);
                useStore.getState().notify("Queued.");
              },
            });
          } else if (item.jobId) {
            // Read when asked for: the board lists every project's runs, not their jobs.
            void attempt(() => api.jobs(item.project.id)).then((jobs) => {
              const job = jobs?.find((entry) => entry.id === item.jobId);
              if (job) onForm({ kind: "job", job, project: item.project });
            });
          }
        };
        return (
          <li key={item.key}>
            <button type="button" className="flex w-full items-baseline gap-1.5 text-left hover:bg-[#e8ecf8]" onClick={act} title={item.sessionId ? "Open its session" : item.status === "upcoming" ? "Run now" : "Edit the job"}>
              <span className="shrink-0 text-[#606070]">{time(item.at)}</span>
              <span className={cn("w-3 shrink-0 text-center", look.className)}>{look.mark}</span>
              <span className={cn("min-w-0 flex-1 truncate", look.className)}>
                <span className="text-[#606070]">{item.project.name} · </span>
                {item.name}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NowBoard({ sessions }: { sessions: OfficeSession[] }) {
  const peek = usePeek((state) => state.open);
  const active = sessions.filter((session) => session.status !== "idle");
  if (active.length === 0) return <p className="text-[#606070]">Nobody is working. {sessions.length ? `${sessions.length} session(s) idle.` : ""}</p>;
  return (
    <ul className="space-y-1">
      {active.map((session) => (
        <li key={session.id}>
          <button type="button" className="w-full text-left hover:bg-[#e8ecf8]" onClick={() => peek(session.project.id, session.id)}>
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0" style={{ backgroundColor: sessionColour(session.id) }} />
              <span className="min-w-0 flex-1 truncate font-bold">
                <span className="font-normal text-[#606070]">{session.project.name} · </span>
                {session.title}
              </span>
              {session.status === "waiting" && <span className="shrink-0 font-bold text-[#d03030]">!</span>}
            </div>
            {session.tool && <div className="truncate pl-3.5 text-[#505060]">{toolText(session.tool)}</div>}
            {session.subagents.map((sub) => (
              <div key={sub.id} className="truncate pl-3.5 text-[#505060]">
                &gt; <span className="text-[#3050d0]">{sub.agentType}</span> {sub.description || toolText(sub.tool)}
              </div>
            ))}
          </button>
        </li>
      ))}
    </ul>
  );
}

function AgentPanel({
  agent,
  work,
  departments,
  x,
  y,
  onClose,
}: {
  agent: OfficeAgent;
  work: Work[];
  departments: string[];
  x: number;
  y: number;
  onClose: () => void;
}) {
  const peek = usePeek((state) => state.open);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && onClose();
    const key = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    // It stays where it was opened, so scrolling the page puts it away.
    const scrolled = (event: Event) => !ref.current?.contains(event.target as Node) && onClose();
    // Next tick, so the click that opened it does not close it.
    const timer = setTimeout(() => document.addEventListener("mousedown", away));
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [onClose]);
  return (
    <Floating
      x={x}
      y={y}
      boxRef={ref}
      className="w-[280px] space-y-2 rounded border-4 border-double border-[#202028] bg-[#f8f8f8] p-2.5 text-xs text-[#202028] shadow-[3px_3px_0_#202028]"
    >
      <div>
        <div className="font-bold">{agent.name}</div>
        <div className="text-[11px] text-[#606070]">
          {agent.project ? `${agent.project.name} · ` : ""}
          {agent.scope}
          {agent.model ? ` · ${agent.model}` : ""}
        </div>
      </div>
      {agent.description && <p className="line-clamp-4 text-[#404050]">{agent.description}</p>}
      {agent.department !== "Visitors" && <DepartmentPicker agent={agent} departments={departments} />}
      <div>
        <div className="mb-1 text-[10px] font-bold uppercase text-[#606070]">{work.length ? "Working for" : "Free"}</div>
        {work.map((item, index) => (
          <button
            key={index}
            type="button"
            className="mb-1 flex w-full items-start gap-2 border-2 border-[#202028] bg-white p-1.5 text-left hover:bg-[#e8ecf8]"
            onClick={() => {
              onClose();
              peek(item.session.project.id, item.session.id);
            }}
          >
            <span className="mt-1 h-2 w-2 shrink-0" style={{ backgroundColor: sessionColour(item.session.id) }} />
            <span className="min-w-0">
              <span className="block truncate font-bold">{item.session.title}</span>
              <span className="block truncate text-[10px] text-[#3050d0]">{item.session.project.name}</span>
              {item.description && <span className="block truncate text-[#505060]">{item.description}</span>}
              {item.tool && <span className="block truncate text-[10px] text-[#505060]">{toolText(item.tool)}</span>}
            </span>
          </button>
        ))}
        {!work.length && <p className="text-[#606070]">No session is using this agent right now.</p>}
      </div>
    </Floating>
  );
}

/**
 * A box at a point of the screen, kept inside the window: below the point,
 * above it when there is no room, and pulled in from the sides.
 */
function Floating({ x, y, className, children, boxRef }: { x: number; y: number; className?: string; children: ReactNode; boxRef?: React.RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null);
  const ref = boxRef ?? own;
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const { width, height } = box.getBoundingClientRect();
    const gap = 16;
    const pad = 8;
    const left = Math.max(pad, Math.min(x - width / 2, window.innerWidth - width - pad));
    const below = y + gap;
    const top = below + height > window.innerHeight - pad ? Math.max(pad, y - gap - height) : below;
    setAt((old) => (old && old.left === left && old.top === top ? old : { left, top }));
  }, [x, y, ref]);
  return createPortal(
    <div ref={ref} data-office-panel={boxRef ? "" : undefined} className={cn("fixed z-[70]", className)} style={{ ...MONO, left: at?.left ?? x, top: at?.top ?? y, visibility: at ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}

function DepartmentPicker({ agent, departments }: { agent: OfficeAgent; departments: string[] }) {
  const from = { set: "set here", file: "from its file", "built-in": "built in", guess: "guessed" }[agent.source];
  const [naming, setNaming] = useState(false);
  if (naming) {
    return (
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
          if (name) void attempt(() => api.setOfficeDepartment(agent.key, name));
          setNaming(false);
        }}
      >
        <input name="name" autoFocus placeholder="New department" className="h-7 min-w-0 flex-1 border-2 border-[#202028] bg-white px-1.5 text-xs" onKeyDown={(event) => event.key === "Escape" && setNaming(false)} />
        <button type="submit" className="h-7 border-2 border-[#202028] bg-white px-2 text-xs hover:bg-[#e8ecf8]">
          Move
        </button>
      </form>
    );
  }
  return (
    <label className="flex items-center gap-2">
      <span className="text-[11px] text-[#606070]">Dept</span>
      <select
        className="h-7 min-w-0 flex-1 border-2 border-[#202028] bg-white px-1 text-xs"
        value={agent.department}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "__new") setNaming(true);
          else if (value === "__reset") void attempt(() => api.setOfficeDepartment(agent.key, ""));
          else void attempt(() => api.setOfficeDepartment(agent.key, value));
        }}
      >
        {departments.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
        <option value="__new">New department...</option>
        {agent.source === "set" && <option value="__reset">Back to automatic</option>}
      </select>
      <span className="text-[10px] text-[#606070]">{from}</span>
    </label>
  );
}

// ---- Goals --------------------------------------------------------------------------

const GOAL_COLUMNS: Array<{ status: OfficeGoal["status"]; title: string; colour: string }> = [
  { status: "todo", title: "TO DO", colour: "#606070" },
  { status: "doing", title: "DOING", colour: "#3050d0" },
  { status: "review", title: "REVIEW", colour: "#c08010" },
  { status: "done", title: "DONE", colour: "#209050" },
];

/** Done goals shown before the column folds the rest away. */
const DONE_SHOWN = 6;

/**
 * Work handed to a project, as a kanban under the office: a goal starts a
 * session (bypassPermissions, reporting done when finished), moves to review
 * with its summary when that session reports done, and is approved or sent
 * back with feedback typed into the same session.
 */
function GoalsBoard({ goals, filter }: { goals: OfficeGoal[]; filter: OfficeFilterState }) {
  const projects = useLive(() => api.projects(), ["projects"]);
  const targets = (projects.data ?? []).filter((item) => item.exists && !filter.hidden.includes(item.id)).map((item) => ({ id: item.id, name: item.name }));
  const shown = goals.filter((goal) => !filter.hidden.includes(goal.project.id));
  const [adding, setAdding] = useState(false);
  const [allDone, setAllDone] = useState(false);
  return (
    <section className="rounded border-4 border-double border-[#202028] bg-[#f4f0e4] p-2 text-xs text-[#202028] shadow-[3px_3px_0_#202028]" style={MONO}>
      <div className="mb-2 flex items-center gap-2">
        <Target size={14} className="text-[#d03030]" />
        <span className="font-bold text-[#3050d0]">GOALS</span>
        <span className="text-[11px] text-[#606070]">Handed to a session in its project, which runs without asking and reports back when done.</span>
        <span className="flex-1" />
        {!adding && (
          <button type="button" className="inline-flex items-center border border-[#3050d0] px-1.5 font-bold text-[#3050d0] hover:bg-[#3050d0] hover:text-white disabled:opacity-40" disabled={!targets.length} onClick={() => setAdding(true)}>
            <Plus size={10} strokeWidth={3} /> goal
          </button>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {GOAL_COLUMNS.map((column) => {
          const items = shown.filter((goal) => goal.status === column.status);
          const list = column.status === "done" && !allDone ? [...items].reverse().slice(0, DONE_SHOWN) : column.status === "done" ? [...items].reverse() : items;
          return (
            <div key={column.status} className="min-w-0 border-2 border-[#202028] bg-[#fbfaf5] p-1.5">
              <div className="mb-1.5 flex items-center justify-between font-bold" style={{ color: column.colour }}>
                {column.title}
                <span className="text-[10px] text-[#606070]">{items.length}</span>
              </div>
              <div className="space-y-1.5">
                {column.status === "todo" && adding && <NewGoal projects={targets} onClose={() => setAdding(false)} />}
                {list.map((goal) => (
                  <GoalCard key={goal.id} goal={goal} />
                ))}
                {column.status === "done" && items.length > DONE_SHOWN && (
                  <button type="button" className="w-full text-center text-[10px] text-[#3050d0] underline" onClick={() => setAllDone(!allDone)}>
                    {allDone ? "Show fewer" : `Show all ${items.length}`}
                  </button>
                )}
                {!items.length && !(column.status === "todo" && adding) && <p className="px-0.5 text-[10px] text-[#a0a0a8]">Nothing here.</p>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const FIELD = "w-full border-2 border-[#202028] bg-white px-1.5 py-1 text-xs text-[#202028]";
const SMALL_BUTTON = "inline-flex items-center gap-1 border-2 border-[#202028] bg-white px-1.5 py-0.5 text-[11px] hover:bg-[#e8ecf8] disabled:opacity-40";

function NewGoal({ projects, onClose }: { projects: OfficeProject[]; onClose: () => void }) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [criteria, setCriteria] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (start: boolean) => {
    if (!title.trim() || !projectId || busy) return;
    setBusy(true);
    const made = await attempt(() => api.addGoal({ projectId, title: title.trim(), criteria: criteria.trim() }));
    if (made && start) await attempt(() => api.startGoal(made.id, modalSize()), "Started.");
    setBusy(false);
    if (made) onClose();
  };
  return (
    <form
      className="space-y-1.5 border-2 border-dashed border-[#3050d0] bg-white p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      <select className={FIELD} value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="Project">
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      <input className={FIELD} autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What should get done" aria-label="Goal" onKeyDown={(event) => event.key === "Escape" && onClose()} />
      <textarea className={FIELD} rows={3} value={criteria} onChange={(event) => setCriteria(event.target.value)} placeholder="Done when... (optional)" aria-label="Done when" />
      <div className="flex flex-wrap gap-1">
        <button type="button" className={cn(SMALL_BUTTON, "border-[#3050d0] text-[#3050d0]")} disabled={!title.trim() || busy} onClick={() => void save(true)} title="Add it and start a session on it now">
          <Play size={10} /> Add and start
        </button>
        <button type="submit" className={SMALL_BUTTON} disabled={!title.trim() || busy}>
          Add
        </button>
        <button type="button" className={SMALL_BUTTON} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Where a goal's session is, in a few words. */
function goalState(goal: OfficeGoal): { text: string; className: string } | null {
  if (goal.status !== "doing") return null;
  if (!goal.session) return { text: "session gone", className: "text-[#d03030]" };
  if (goal.session.status === "waiting") return { text: "needs you!", className: "font-bold text-[#d03030]" };
  if (!goal.session.live) return { text: "stopped", className: "text-[#c08010]" };
  if (goal.session.status === "running") return { text: "working...", className: "text-[#3050d0]" };
  return { text: "idle, may be asking", className: "text-[#c08010]" };
}

function GoalCard({ goal }: { goal: OfficeGoal }) {
  const confirm = useConfirm();
  const open = usePeek((state) => state.open);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    await attempt(action, success);
    setBusy(false);
  };
  const state = goalState(goal);

  if (editing) return <EditGoal goal={goal} onClose={() => setEditing(false)} />;
  return (
    <div className="space-y-1 border-2 border-[#202028] bg-white p-1.5">
      <div className="flex items-start gap-1">
        <span className="mt-1 h-2 w-2 shrink-0" style={{ backgroundColor: sessionColour(goal.sessionId ?? goal.id) }} />
        <div className="min-w-0 flex-1">
          <div className="break-words font-bold leading-snug">{goal.title}</div>
          <div className="text-[10px] text-[#3050d0]">{goal.project.name}</div>
        </div>
      </div>
      {goal.criteria && goal.status !== "done" && <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-[#505060]" title={goal.criteria}>Done when: {goal.criteria}</p>}
      {state && <div className={cn("text-[11px]", state.className)}>{state.text}</div>}
      {goal.summary && (goal.status === "review" || goal.status === "done") && (
        <p className={cn("whitespace-pre-wrap border-l-2 border-[#c08010] pl-1.5 text-[11px] text-[#404050]", goal.status === "done" && "line-clamp-2")} title={goal.summary}>
          {goal.summary}
        </p>
      )}
      {sending ? (
        <form
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            const feedback = String(new FormData(event.currentTarget).get("feedback") ?? "").trim();
            if (!feedback) return;
            void run(() => api.sendBackGoal(goal.id, feedback, modalSize()), "Sent back.").then(() => setSending(false));
          }}
        >
          <textarea name="feedback" autoFocus rows={3} className={FIELD} placeholder="What is still missing" aria-label="Feedback" onKeyDown={(event) => event.key === "Escape" && setSending(false)} />
          <div className="flex gap-1">
            <button type="submit" className={cn(SMALL_BUTTON, "border-[#c08010] text-[#c08010]")} disabled={busy}>
              <Undo2 size={10} /> Send back
            </button>
            <button type="button" className={SMALL_BUTTON} onClick={() => setSending(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-1">
          {goal.status === "todo" && (
            <button type="button" className={cn(SMALL_BUTTON, "border-[#3050d0] text-[#3050d0]")} disabled={busy} onClick={() => void run(() => api.startGoal(goal.id, modalSize()), "Started.")} title="Start a session on it in its project">
              <Play size={10} /> Start
            </button>
          )}
          {goal.status === "review" && (
            <>
              <button type="button" className={cn(SMALL_BUTTON, "border-[#209050] text-[#209050]")} disabled={busy} onClick={() => void run(() => api.editGoal(goal.id, { status: "done" }), "Done.")}>
                <Check size={10} /> Approve
              </button>
              <button type="button" className={SMALL_BUTTON} disabled={busy} onClick={() => setSending(true)} title="Not done yet: say what is missing, typed into its session">
                <Undo2 size={10} /> Send back
              </button>
            </>
          )}
          {goal.status === "doing" && (
            <button type="button" className={SMALL_BUTTON} disabled={busy} onClick={() => void run(() => api.editGoal(goal.id, { status: "review" }))} title="Its session finished without reporting done: review it anyway">
              To review
            </button>
          )}
          {goal.sessionId && (
            <button type="button" className={SMALL_BUTTON} onClick={() => open(goal.project.id, goal.sessionId!)} title="Its session, here">
              Open
            </button>
          )}
          {goal.status === "todo" && (
            <button type="button" className={SMALL_BUTTON} onClick={() => setEditing(true)} title="Edit" aria-label="Edit">
              <Pencil size={10} />
            </button>
          )}
          {(goal.status === "todo" || goal.status === "done") && (
            <button
              type="button"
              className={SMALL_BUTTON}
              title="Delete"
              aria-label="Delete"
              onClick={() =>
                void confirm({
                  title: `Delete the goal '${goal.title}'?`,
                  description: goal.sessionId ? "Its session stays, with its conversation." : "It has not started.",
                  confirmLabel: "Delete",
                  run: async () => {
                    await api.deleteGoal(goal.id);
                  },
                })
              }
            >
              <Trash2 size={10} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function EditGoal({ goal, onClose }: { goal: OfficeGoal; onClose: () => void }) {
  const [title, setTitle] = useState(goal.title);
  const [criteria, setCriteria] = useState(goal.criteria);
  return (
    <form
      className="space-y-1.5 border-2 border-dashed border-[#3050d0] bg-white p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        void attempt(() => api.editGoal(goal.id, { title: title.trim(), criteria: criteria.trim() })).then(onClose);
      }}
    >
      <input className={FIELD} autoFocus value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Goal" onKeyDown={(event) => event.key === "Escape" && onClose()} />
      <textarea className={FIELD} rows={3} value={criteria} onChange={(event) => setCriteria(event.target.value)} placeholder="Done when... (optional)" aria-label="Done when" />
      <div className="flex gap-1">
        <button type="submit" className={SMALL_BUTTON} disabled={!title.trim()}>
          Save
        </button>
        <button type="button" className={SMALL_BUTTON} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
