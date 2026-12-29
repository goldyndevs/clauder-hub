# Clauder Hub

A local dashboard over the Claude Code sessions of every project on the
machine: real `claude` processes in ptys shown with xterm.js, stats read from
the transcripts, cron/webhook automation through a queue per project, and
channels (Slack, Telegram, webhooks) that relay what sessions ask.

## The rules that matter

- **Many projects, each kept apart.** One hub runs per machine (`hub.lock` in
  `~/.clauder-hub`; a second start hands its folder to the running one). Every
  project has its own database (`~/.clauder-hub/projects/<id>/hub.db`), queue,
  cron jobs, channels, Claude settings, categories and presets, and all of
  them run whichever project the page shows. Only the project list and the
  hub prompts are global (`globalDb`). Work runs inside a project context
  (`server/src/context.ts`, AsyncLocalStorage): `/api/p/<id>/...` enters it,
  a hook finds it from its terminal's token, cron ticks, channel replies, pty
  events and timers are wrapped with `bindProject`. `db`, `projectRoot()` and
  `transcriptsDir()` read it, so a callback that outlives its request must be
  bound, and module state keyed by an id that is only unique per project must
  carry the project id. `projects.ts` adds, boots and stops projects; a
  project's old `<project>/.clauder-hub/data/hub.db` is imported once. The
  page routes are `#/global/...` (also `#/`; there is no separate home: the
  global page opens and adds folders) and `#/<project id>/...`; `web/src/lib/project.ts` prefixes every project call,
  and `lib/projectStores.ts` swaps what the page keeps per project.
- **The global context (`#/global`).** The hub's own context beside the
  projects, id `global`, a folder `~/.clauder-hub/global` and a database
  there; never listed as a project, served at `/api/p/global` so its hub
  tasks and terminals reuse the project code. Its channels are the global
  channels: `channels/index.ts` `notifyChannels` delivers to the project's
  own, then to the global ones (unless muted there) with the project's name,
  storing `project_id` on `channel_refs`/`channel_threads`; a reply there is
  routed back into that project (`handleGlobalReply`), and `/projects`,
  `/use` pick the project the other commands act on (card buttons carry
  `@<project id>`). A bot listens in one place only (`refuseSharedBot`).
  The page shows every project's card, one inbox (`/api/global/*`) and the
  global channels.
- **The Office (`#/global/office`).** Every project's agents as staff in a
  canvas pixel office (`web/src/components/OfficePage.tsx`, `office/`;
  `server/src/office.ts`, `/api/global/office`). A user, plugin or built-in
  agent is one desk keyed by its name, a project's own `<project id>:<name>`;
  departments set on the page or guessed by the small model are kept in the
  global `office_departments`. Live sessions sit at lead desks, subagents come
  from `transcripts.ts` `activeWork`. Nothing there navigates away: sessions
  open in a modal (`ForeignSessionView`) and forms take a `scope` (the project
  they act on, `api` calls with a `projectId`). A filter (this browser) hides
  projects and kinds of staff; the hub setting `office` hides the page and its
  button beside New session. WORKING ON NOW is the live panel's open
  sessions, a tab per project. Goals (`office_goals`, global) are its kanban:
  + goal opens an empty terminal in the picked project (`openGoal`, titled as
  its session), where the goal is told to Claude; an older todo goal's Start
  types it in. Either session runs category `auto`, so it reports done, and its
  done report moves it to review with the summary; Approve ends it, Send back
  types the feedback into the same session (`typed.officeGoal*` prompts).
  Everything the Office starts or resumes (goals, sessions, runs, Run now,
  Set up with Claude) runs `bypassPermissions` with `handedOver`: the caller
  asked for bypass, so `skipDangerousModePermissionPrompt` goes into that
  process's `--settings` and Claude Code's warning does not stop it. Bypass
  from Claude settings (`runPermissionMode`) still shows the warning.
- **Nothing is installed into Claude Code.** No MCP server, skill, plugin or
  settings file is written. A session gets the hub's hooks with `--settings`
  and its prompt with `--append-system-prompt-file`, per process, from
  `server/src/sessions.ts`. The only exceptions are things the user asks for
  by name: running a suggested `claude mcp add` (always `--scope project`)
  and saving an instruction file from Prompts & memory after a diff, and a
  value rotated on the Variables page (`variables.ts`: that one key rewritten
  in its file, after a confirm; values leave the hub only to this page).
- **The terminal is not reimplemented.** The page shows the pty as it is. An
  answer from a channel or the dashboard is delivered by typing into the pty
  (`terminals.ts`: `pressKeys`, `typeMessage`), never by another API.
- **What hooks cannot see is read from the screen.** `watchdog.ts`: Claude Code's trust-folder dialog
  (before any hook) becomes a question answered by typing 1 or 2; an unattended run whose screen has not
  changed for 8 minutes is reported once as stuck (a turn: a reply types into it). Nothing is decided for
  the person. Plan usage is read the same way (`usage.ts`): a hidden `claude` per account in the hub's
  folder, `/usage` typed, its bars parsed; no model call and no credentials read.
- **Hooks never decide and never wait.** `/api/hooks/:token` answers `{}`
  before doing anything (`routes.ts`), so a hook can neither approve nor delay
  a tool call. Keep it that way.
- **Stats are read, not collected.** `transcripts.ts` parses the JSONL Claude
  Code writes. The format is private: read every field defensively, and
  dedupe usage by `message.id` (one line per content block repeats it) and a
  fork's inherited lines against its parent.
  A transcript quiet for six hours has its summary and totals kept in the
  global `transcript_cache` (keyed by file, size and mtime) and is not parsed
  again; bump `CACHE_VERSION` when what is read from a transcript changes.
- **Several Claude accounts.** `profiles.ts`: an account is a Claude config
  folder (`CLAUDE_CONFIG_DIR`); "default" is `~/.claude`, the others live in
  `~/.clauder-hub/profiles/<id>` with skills, agents, commands, rules, output
  styles and plugins as junctions to the default folder's, `CLAUDE.md` hard
  linked, and the default `settings.json` merged into each session's
  `--settings`. A new session runs under the account picked for it, else the
  project's (Claude settings `account`), else the hub's default (Global page);
  a resume runs under the account whose folder holds its transcript
  (`paths.ts` `transcriptFile`, which looks in every account's folder, as do
  the transcript list and watcher). The account chip under a session's title
  moves it (`sessions.ts` `moveSessionToProfile`: transcript and its folder to
  the other account's folder, a live one resumed there; one that saved
  nothing yet just starts again there). An account can instead sign in with a
  long-lived token (`setupToken.ts`: `claude setup-token` in a `utility`
  terminal shown in a dialog, the printed token taken from its output and kept
  in `profile_tokens`, never sent to the page), given to its sessions as
  `CLAUDE_CODE_OAUTH_TOKEN` by `profileEnv`. The pages that read `~/.claude`
  (inventory, Variables) read the default account's.
- **Sessions outlive the hub.** The ptys belong to the terminal host
  (`bin/pty-host.mjs`, plain JS so dev and the bundle share it), a detached
  process per hub home reached over a local pipe (`server/src/ptyHost.ts`);
  `Terminal.pty` is a handle on it. It runs from its own copy (with node-pty)
  under `run/pty-host/<hash>`, never from the installed package, which npm
  rewrites on an update while the host still uses its files. Stopping or restarting the hub only lets
  go of the pipe; the host keeps the terminals and their recent output, and
  the next start adopts them as each project boots (`terminals.ts`
  `adoptTerminals`, before `recoverRuns`, which leaves adopted sessions alone).
  One that ended meanwhile counts as ended; anything else still marked live
  (the host died, the machine restarted) is resumed (`resume.ts`): a run back
  on the queue, any other session on `--resume`; a switch on the Global page.
  Stop all there ends every session (`stopAllTerminals`). The host quits a
  minute after it has neither terminals nor a hub. Hooks keep the port they
  started with, so a hub that comes back on another port misses them.
- **One queue per project.** Every triggered run goes through `jobs.ts`
  `enqueue`; up to `maxRuns()` of a project's runs run side by side (settings
  key `maxRuns`, 1 unless changed with the gear on the Automation tabs);
  projects run side by side. A run
  ends when its session reports done (`hooks.ts` `onStop`) or its terminal
  exits.
- **Every word the hub sends is in `prompts.ts`** and read through
  `promptText`/`renderPrompt`, so the Prompts page can override it.
- **One confirmation.** Anything that deletes, stops, writes a file, runs a
  command or starts an unattended run asks through `useConfirm()`
  (`web/src/components/Confirm.tsx`), passing the action as `run` so the
  dialog stays busy until it is through. Never the browser's `confirm()`.
  Answering an interaction is the exception: it is a reply, like typing.
  So is the sidebar's Files tab (`FileTree.tsx`, `server/src/files.ts`): the
  user chose no dialog there for save, create, rename/move or delete; delete
  stays in the row's context menu, never an always-visible button.
- **Menu groups.** Operation (what is happening), Project (what sessions are
  made of, all scopes), Settings (how the hub behaves), under the sidebar's
  Workspace tab; the Sessions tab lists the sessions. `NAV_GROUPS` in
  `Sidebar.tsx`; pages are `PAGES` in `store.ts`. `#/w/...` is the same view
  in a window of its own, without the sidebar. New session starts a plain
  `claude` straight into its terminal, no form.
- **Toolsets go through --settings only.** `toolset.ts` turns "what is off"
  into settings keys merged into the session's own `--settings` file:
  plugins `enabledPlugins: false`, user/project skills `skillOverrides: "off"`
  (both leave the context), agents `Agent(name)` deny, plugin skills
  `Skill(name)` deny and MCP servers `mcp__server` deny (block use only). It is
  read at start-up, so changing a live session goes through `restartSession`.
  Hooks and commands are not offered: Claude Code can only turn all of them off.
- **Markdown is shown through `MarkdownBox`** (`web/src/components/ui/MarkdownBox.tsx`):
  View mode (rendered) by default, Edit mode (raw) behind an icon switch in its
  top-right corner. Without `onChange` the raw text is read-only.
- **One presented shape per interaction.** `server/src/presentation.ts`
  turns an interaction into a headline, question, choices, quick replies and
  folded details. The inbox card and every channel draw from it (Slack blocks
  and Telegram inline buttons send a choice ref that `resolveChoice` turns back
  into the answer). The channel prompts in `prompts.ts` stay as the plain-text
  notification and fallback.
- **Channel commands, BotFather style.** `channels/commands.ts`: `/new`,
  `/run`, `/jobs` and `/job <name>` (a saved job, asked before it queues), `/resume` (a stopped
  run queued again on its own session, `jobs.ts` `resumeRun`), `/sessions`, `/summary`, `/stop`, `/queue`, `/cancel`, `/help`
  (`!` on Slack, which takes `/` for its own). Answers are `ChannelCard`s
  (title, lines, quote, buttons that run another command, `c|<command>`);
  a button turns its card into the answer, and a missing argument is asked
  for. Only a message that leads to no session is a command: in a session's
  thread, text goes to the session. `/summary` reads the transcript, no tokens.
  When what was typed does not fit (a misspelled command, a session or
  project described instead of named, text with nowhere to go, a folder
  described for `/addproject`), `smallModel.ts` asks Claude (Haiku, no tools,
  in the hub's own folder) and the guesses come back as buttons; nothing runs
  until one is pressed. Plain text on Slack is never guessed at: people talk
  there. The questions are `typed.pickMatches`, `typed.interpretCommand` and
  `typed.findFolders` in `prompts.ts`.
- **A form, or a Claude session.** Creating or editing a job, a run, a
  category or a channel opens its form (`web/src/components/HubForms.tsx`;
  a preset's is its editor on the Presets page). Bottom left, "Set up with
  Claude" hands it over instead: a session with a `purpose`
  (`server/src/purposes.ts`) whose `draft` is what the form held (secrets left
  out), so Claude starts from it. The general `hub` purpose covers all of them
  at once and the sidebar's Hub task menu opens these sessions directly. The
  note (purpose, every parameter with an example, samples, the API) is shown
  highlighted at the top of the session and appended to its system prompt;
  Claude asks, shows the final JSON, saves through the hub API with curl after
  a yes, and the session stays open for more edits. Adding a field to one of
  these objects means adding it to its form and to its param list there.
- **Server pushes topics, not state.** `events.ts` broadcasts "this changed";
  the page refetches through the same API (`useLive` in `web/src/lib/store.ts`).

## Layout

- `server/src/` Express + ws. `index.ts` boots; `routes.ts` is the API: `api`
  per project, `hubApi` for the hub (projects, folders, the live feed, hooks).
- `server/src/channels/` one adapter per platform behind `types.ts`.
- `web/src/` React + Tailwind + Radix, styled like claude-review-hub
  (`components/ui` is shared with it).

## Commands

- `npm run dev [-- <project path>]` runs both halves with reload; a path adds
  that project to the hub.
- `npm run typecheck`, `npm run build`.
