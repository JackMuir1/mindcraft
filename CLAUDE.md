# CLAUDE.md — mindcraft-ce research harness

Fork of **mindcraft-ce** (LLM-driven Mineflayer bots for Minecraft Java). Goal of this fork: turn it into an
**experiment harness**: several agents in one world, studying how they interact, and making them better at the
game. Prefer changes that are measurable, reproducible and configurable (settings/profile flags) over hard-coded behavior.

## Run / test

- Node `>=22.24` (`.nvmrc` = 22). ESM throughout (`"type": "module"`). Windows dev box: use PowerShell or Git Bash.
- `npm install` runs `patch-package --error-on-fail` (see `patches/`). Never hand-edit `node_modules`; change a patch.
- `node main.js` starts the MindServer (UI at `http://localhost:8080`) and every profile in `settings.js`.
  - `node main.js --profiles ./andy.json ./profiles/claude.json`: several agents
  - `node main.js --task_path tasks/basic/single_agent.json --task_id gather_oak_logs`: scored task run
- Minecraft: open a world to LAN on `settings.port` (55916 by default; `-1` scans), version `settings.minecraft_version`.
- **Verify live with `node main.js --smoke`** (bounded, see USER DEFINED RULES). Never run `main.js` without it.
- `npm test` runs `node --test "tests/**/*.test.js"` (~790 offline tests, no server/LLM needed).
  - One file: `node --test tests/native_tools.test.js`
- Live gameplay scenarios (needs a server jar via `MC_TEST_SERVER_JAR`): `tests/live/*.js`, built on
  `tests/live/stage.js` (throwaway flat world, `GROUND_Y = -60`, console helpers `cmd/fill/tp/give`).
- Lint: `npx eslint <files>` (`eslint.config.js`: semicolons required, `require-await`, no floating promises).
- API keys: `keys.json` (copy of `keys.example.json`) or env vars, read via `src/utils/keys.js#getKey`. Don't commit keys.

## Process architecture

```
main.js ──► src/mindcraft/mindcraft.js  (init MindServer, createAgent per profile)
              │  mindserver.js: express + socket.io hub, UI (public/index.html), auth tokens (security.js)
              │  mcserver.js: pings/scans for the MC server and its version
              └─► AgentProcess (src/process/agent_process.js): one CHILD PROCESS per bot
                     └─ init_agent.js → serverProxy.connect() → fetch per-agent settings → new Agent().start()
```

- **Each bot is its own Node process.** Bots don't share memory; they talk only through MindServer sockets
  (`mindserver_proxy.js`) or in-game chat. Crash → auto-restart with `load_memory=true` (unless exit within 10s).
  Exit code `>1` from a child ends the whole run (used by tasks: `cleanKill(msg, 4)`).
- Settings flow: `settings.js` → env overrides (`MINECRAFT_PORT`, `PROFILES`, `SETTINGS_JSON`, …) in `main.js` →
  MindServer → child via `get-settings` → `src/agent/settings.js` (shared mutable singleton; import it, don't copy).
  **Modules snapshot settings at import time**, so `init_agent.js` imports `Agent` only *after* the handshake.
- Profile merge (`Prompter` constructor): `profiles/defaults/_default.json` < base profile
  (`settings.base_profile` → `survival|assistant|creative|god_mode.json`) < individual profile (`andy.json`, `profiles/*.json`).
  Profiles may override most global settings (`profile.x ?? settings.x` pattern everywhere).
- Per-bot state lives in `bots/<name>/`: `memory.json` (history+summary+brain snapshot), `histories/*.json`
  (full logs, good for experiment analysis), `usage.json` (token/cost meter), `action-code/` (generated code).
- Viewer per bot at port `3000 + count_id` when `render_bot_view`. `count_id` = agent index, also keys task inventories.

## Agent runtime (src/agent/)

- `agent.js`: `Agent.start()` wires Prompter, History, Coder, NPC controller, MemoryBank, SelfPrompter,
  DecisionService, convoManager, Task, then `initBot` (mineflayer) and events. 300ms `update()` loop ticks
  modes, self-prompter, agentSystem, task completion.
- `handleMessage(source, message)`: entry for all input (player, `system`, other bots). Player `!commands` run
  directly. Then either:
  - **Native tools (default, `use_function_calling: true`)**: `agents/system.js` `AgentSystem.handleMessage` →
    `TaskAgent.runLoop` (`agents/task.js`) → `prompter.promptTools` → `tool_registry.executeTool`. Bounded by
    `agent_max_steps`, `agent_max_tool_calls`, `max_tool_calls_per_response`.
  - **Brain mode (`use_brain_agent`)**: `BrainAgent` (planner with tools `directTask/injectNote/stopTask/say/wait/
    addGoal/completeGoal/removeGoal`) supervises a `TaskAgent`; `RPAgent` optionally rewrites replies in character.
    Per-role models: `brain_model`, `task_model`, `rp_model`; `model_selection` roster lets Brain pick a Task model.
  - **Legacy text mode**: loop in `Agent.handleMessage` parsing `!command(args)` out of model text.
- `commands/`: canonical action/query registry. `actions.js` (`!` actions, wrapped by `runAsAction` →
  `ActionManager.runAction`), `queries.js` (read-only), `topography.js` (map service). `index.js` parses/executes
  text commands; `tool_registry.js` turns the **same** command defs into native tool schemas (plus extra
  `BaseTool` classes in `commands/tools/`). Add capabilities once, in the command list, unless it needs a schema.
- `action_manager.js`/`action_runtime.js`/`action_context.js`: one action at a time, ownership tokens, stop/resume,
  progress tracking. Long actions must check `bot.interrupt_code` / use `cancellable`, `assertActionOwner`.
- `tool_result.js`: structured outcomes (ok / partial / failed / blocked / cancelled). Return these from tools.
- `library/skills.js` (~2500 lines): mineflayer primitives (`collectBlock`, `craftRecipe`, `placeBlock`, `goToPosition`,
  …), signature `fn(bot, ...)`, log via `skills.log(bot, msg)`. `library/world.js`: world queries.
  `route_travel.js`, `mining.js`, `bridge_plan.js`: navigation/mining helpers.
- `modes.js`: reactive behaviors ticked every update (`self_preservation`, `unstuck`, `cowardice`, `self_defense`,
  `hunting`, `item_collecting`, `torch_placing`, `elbow_room`, `idle_staring`, `cheat`); toggled per profile `modes`.
- `coder.js` + `library/lockdown.js`: `!newAction`/`executeCode` generate JS run in an SES Compartment, linted with
  `bots/lintTemplate.js`. Gated by `allow_insecure_coding` (off by default).
- `history.js`: turns + rolling summarized memory (`max_messages`, summarized in chunks of 5 via `promptMemSaving`).
- `self_prompter.js` (`!goal` autonomous loop), `npc/` (goal-driven building/items), `perception/`, `vision/`,
  `topography/` (optional Cartography service), `decisions.js` (optional classifier), `narration.js` (chat chatter policy).
- `tasks/tasks.js`: MineCollab-style tasks (`techtree`, `construction`, `cooking`), initial inventories per agent
  index, `blocked_actions` per agent, timeout, scoring via `isDone()` → kills all on completion.

## Multi-agent (core of this fork's experiments)

- `conversation.js` (`convoManager`, a per-process singleton): bot↔bot conversations via MindServer
  `chat-message` events, not Minecraft chat. Commands `!startConversation(name, msg)` / `!endConversation(name)`.
  One active conversation at a time; others get "I'm talking to someone else". Monitor re-prompts on 30s silence (doubling).
- When other agents are online, **bots ignore public chat** and only respond to whispers (`agent.js` `bot.on('chat')`).
  `only_chat_with` restricts listeners. `chat_bot_messages` controls whether bot-to-bot messages also appear publicly.
- MindServer tracks `agent_connections` and broadcasts the agent list (`convoManager.updateAgents`).
  Operator control events (`send-message`, `restart-agent`, `set-agent-settings`, …) require the control token.
- Multi-agent tasks: `tasks/multiagent_crafting_tasks.json`, `tasks/*_tasks/`, Python runners/analysis in `tasks/`
  (`run_task_file.py`, `evaluation_script.py`, `analyse_results.py`; deps in `requirements.txt`).
- Harness-relevant gaps to keep in mind: no shared world/experiment logger across processes, no central metrics,
  conversation model is strictly pairwise; `hells_kitchen_progress.json` in cwd is the only cross-agent task state.

## Life Test (`src/life/`, `docs/life-test.md`)

- `node main.js --life [--profiles ...]` (or `life_enabled`): agents with hidden lifespans, a starvation clock and one
  verified 3-step reproduction handshake. Every rule is a `life_*` setting. Profiles: `profiles/life/`.
- `rules.js` pure state machine; `controller.js` (MindServer process) spawns/ends agents and writes `bots/_life/<run_id>/`;
  `client.js` is the agent side; `output_log.js` captures console output.
- `datapacks/life_test/` enforces starvation in-world: reinstall with `datapacks/install.ps1`, then `/reload`.
  Its commands are unit-tested via `tests/helpers/mcfunction_sim.js`.
- Run folder: `events.jsonl`, `summary.json`, `output.log`, `agents/`. `/life-chronicle [run_id]` (`.claude/skills/`)
  renders `chronicle.html`. `observer_chat` (`agent/observer.js`) mirrors speech/reasoning/tool calls into MC chat.
- Ctrl+C or the UI "End run" button writes the summary first. Dead agents stay dead; one that joins dead is revived once.
- Unverified: `summary.json` `meals` read 30098 for a 209s run; sanity-check run numbers before trusting them.

## Models (src/models/)

- `_model_map.js` auto-discovers every `*.js` exporting a class with `static prefix` (e.g. `anthropic`, `openai`,
  `google`, `ollama`, `openrouter`, `andy`, `replay`). Profile `model` is `"prefix/name"`, a bare name, or
  `{api, model, url, params}`.
- Provider class interface: `constructor(model_name, url, params)`, `sendRequest(turns, systemMessage)`,
  optional `sendVisionRequest`, `embed`, and native tool support (see `_tool_request.js` `supportsNativeTools`,
  `sendToolRequest`, `normalizeToolResponse`, `toolCallMessage`).
- `prompter.js`: builds system prompts from templates with `$NAME`, `$COMMAND_DOCS`, `$MEMORY`, `$STATS`,
  `$INVENTORY`, `$TOPOGRAPHY`, `$EXAMPLES`, …; state blocks are sent *after* the conversation to keep the
  prompt prefix cache-stable. Templates: `profiles/defaults/tools/*.xml` (native), `profiles/defaults/commands/*.xml` (legacy).
- `usage.js` `UsageMeter`: token/cost budgets (`usage_budget`, `model_pricing`). `replay.js`: recorded-response
  provider, useful for deterministic tests. `claude_limits.js`: Claude-specific limits.

## Adding things (checklists)

- **New setting**: add to `settings.js` *and* `src/mindcraft/public/settings_spec.json` (typed entry) or
  `tests/settings_spec_coverage.test.js` fails. Read as `profile.key ?? settings.key ?? default`.
- **New command/tool**: add `{name: '!x', description, params: {p: {type, description, domain?, optional?}}, perform}`
  to `actions.js` (wrap with `runAsAction`) or `queries.js`. Param types: `int|float|string|boolean|BlockName|ItemName|BlockOrItemName`.
  Native schema is derived automatically. Use `BaseTool` in `commands/tools/` only for custom schemas.
- **New provider**: new file in `src/models/` with `static prefix`; no registration needed.
- **New mode**: entry in `modes_list` in `modes.js` + default in `profiles/defaults/*.json` `modes`.
- **New test**: `tests/<topic>.test.js` with `node:test` + `node:assert/strict`, fake `bot`/`agent` as plain
  objects with `EventEmitter` (see `tests/agent_lifecycle.test.js`, `tests/helpers/`). No network or LLM calls.

## Code style

- 4-space indent, semicolons, mostly single quotes, ESM `import`/`export`, `.js` extensions in import paths.
- Classes in PascalCase; functions/methods camelCase; **settings keys, profile keys and many fields are snake_case**
  (`max_messages`, `use_function_calling`, `self_prompter`). Keep each file's existing convention.
- Older files (`agent.js`, `skills.js`, `history.js`) are conventional, spaced-out code. Newer agent-system files
  (`agents/system.js`, `brain.js`, `task.js`, `tool_registry.js`) are dense: several statements per line, few
  braces. Match the density of the file being edited; don't reformat unrelated code.
- Never leave a promise floating: `await`, or `.catch(...)`, or `void p.catch(...)`. `async` functions must `await`.
- Errors in agent code are logged with `console.warn/error` and the agent continues; only fatal startup issues
  `process.exit`. User-facing problem text goes through `user_messages.js`.
- Keep new code comments to one concise line (user preference). Existing code has longer "why" comments; leave them.
- Docs live in `docs/` (`agent-system.md`, `agent-system-roadmap.md`, `perception.md`, `minecollab.md`, …);
  update the relevant one when behavior changes.

## Workflow

- Plan first (features: write the plan to `docs/`), build the smallest runnable slice, then expand.
- Commit after each working slice: one change per commit, on a feature branch. Don't leave a session's work uncommitted.
- Offline tests miss world/data-pack bugs. Verify live with `--smoke`, then read the output numbers for plausibility.
- Finish each feature by updating this file and the relevant `docs/` page. Confirm the working dir is `mindcraft-ce`.
- Split long jobs: one session each for spec/plan, build, and debug (attach the run logs to the debug one).

## Gotchas

- `settings.js` `profiles` points at `./andy.json` (local, model `gpt-6-luna`); `bots/` holds local run data.
- `blacklistCommands` mutates the global command map; `!stop`, `!stats`, `!inventory`, `!goal` can't be blocked.
- Native tools require a tool-capable provider or the Prompter throws; Brain mode requires native tools.
- `request_timeout_seconds` aborts provider calls; stopping (`!stop`, "stop") cancels via `prompter.cancelPending`.
- Patched deps: mineflayer, pathfinder, collectblock, pvp, prismarine-block/item/viewer, protodef (`patches/README.md`).
- MindServer binds to 127.0.0.1 by default; non-loopback requires `MINDCRAFT_CONTROL_TOKEN` (Docker sets it).

## USER DEFINED RULES
- **Exact command to run agents: `node main.js --smoke`** (`--smoke_seconds N`, default 30, max 60; combine with `--life` or
  `--profiles ...`; `npm start -- --smoke` also works). Agents exit N s after "logged in!" and the process ends, with a hard
  deadline of `spawn_timeout + N + 15` s (`src/utils/smoke.js`). `.claude/hooks/guard_main_run.mjs` blocks launches without it.
- **Default to `node main.js --smoke_no_llm`** (implies `--smoke`; also with `--life` or `--profiles ...`). Every model is replaced
  by an offline stub (`src/models/no_llm.js`: no API call, no key needed, embeddings and the decision classifier off), so use it
  for login, connection, data pack, life-controller and shutdown checks.
- **Smoke runs with live AI API access (plain `--smoke`) are rare and deliberate**: use them sparingly, for select runs only,
  and keep N short. Prefer no AI API connection whenever possible: `--smoke_no_llm`, offline tests (`npm test`), fakes, the
  `replay` provider, or code review.
- do not run main.js past the point when the server outputs: "$AGENT_NAME logged in!". At this point you are unable to view the minecraft game state so assume that logging in implies a functioning agent. If you want to extend this window of a functioning agent, an explicit function must be created that end the agent process after a certain time not exceeding 1 minute past log in. Agents running cost money and are to be used sparingly for verification