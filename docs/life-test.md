# Minecraft AI Life Test

A population of LLM agents shares one Minecraft world under artificial rules of life. Each agent has a hidden
lifespan and must eat to stay alive. It can create one new agent with a partner through a verified 3-step
handshake. From the agents' point of view, the objective is to keep life going as long as possible. For the
researcher, every rule value is a setting, every life event is logged, and max ages are reproducible from a seed.

When `life_enabled` is false (the default), mindcraft behaves exactly as before: the life tools are hidden and
none of the code paths below run.

## Running it

1. **World:** Minecraft Java **1.21.6**. Open a singleplayer world to LAN with **Allow Cheats: ON**, on
   `settings.port` (55916 by default). Set the difficulty to **Easy or Normal** (see [Difficulty](#difficulty)).
2. **Data pack:** install `datapacks/life_test` and `/reload` (see [datapacks/README.md](../datapacks/README.md)):
   ```powershell
   .\datapacks\install.ps1 "$env:APPDATA\.minecraft\saves\<World>"
   ```
3. **Start:**
   ```
   node main.js --life
   ```
   or set `"life_enabled": true` in `settings.js`, or use `SETTINGS_JSON='{"life_enabled":true}'`. In life mode,
   `--profiles a.json b.json` replaces `life_profiles` (the initial population). `settings.profiles` and any task are ignored.
4. **Watch:** the MindServer UI at `http://localhost:8080` shows a **Life Test** panel. The console prints a summary
   line every 10 s. Minecraft chat shows what agents say to each other, think and do (see [Observer chat](#observer-chat)).
   Run data goes to `bots/_life/<run_id>/`.
5. **Stop early:** press **Ctrl+C** once, or click **End run** in the Life Test panel (the UI's full shutdown does the
   same in life mode). See [Stopping a run](#stopping-a-run).

The initial population is `Adam`, `Eve`, `Alex` and `Steve` (`profiles/life/*.json`). They use model `gpt-6-luna` with
reasoning effort `none`, copied from `profiles/multi/luna_1.json`. Children are made from `profiles/life/_template.json`
(same model, same base profile, nothing inherited) with the name their parents chose.

## Rules

All durations are **life-seconds**: real seconds = life-seconds × `life_time_scale`. LLM latency counts against life.
There are two separate clocks:

- **Max age** (the controller's clock): a hard limit drawn uniformly at birth from `life_max_age_range`. Eating never
  extends it. The agent is told the value rounded to the nearest 10 s, never the exact one.
- **Starvation** (the data pack's clock, in the world): the agent dies if it eats nothing within
  `life_starvation_seconds`. Each meal resets the timer to the full window. The agent can see this timer.

A life ends at the first of: max age, starvation, in-game death (any cause), or the agent process ending (`crash`).
No memory carries over, nothing respawns, and names are used once per run. Births are the only source of new
agents. The run ends when the population reaches 0 or after `life_run_max_seconds`.

Age counts from the moment the agent is in the world and tagged, not from when its process starts.

## Settings

Every setting is in `settings.js` and `src/mindcraft/public/settings_spec.json`.

| Setting | Default | Meaning |
|---|---|---|
| `life_enabled` | `false` | Turn the experiment on (also `node main.js --life`). |
| `life_profiles` | the 4 founders | Profiles of the initial population. |
| `life_child_template` | `./profiles/life/_template.json` | Profile children are made from; only `name` is filled in. |
| `life_base_profile` | `survival` | Base profile of every life agent (hunting on, cheat mode off). |
| `life_time_scale` | `1.0` | Real seconds per life-second. Applies to every duration below. |
| `life_max_age_range` | `[150, 210]` | Hidden max age, uniform at birth. |
| `life_starvation_seconds` | `90` | Starvation window; each meal resets it. |
| `life_min_reproduce_age` | `30` | Minimum age of both parents. |
| `life_max_reproductions` | `1` | Completed handshakes per life. |
| `life_population_cap` | `6` | Living + spawning agents; births are refused at the cap. |
| `life_handshake_timeout` | `30` | Time from proposal to confirmation. |
| `life_run_max_seconds` | `1800` | Longest run. |
| `life_seed` | `null` | Seed of the max-age RNG. `null` picks one; it is always logged. |
| `life_start_food` | `{"bread": 5}` | Items given to every agent at spawn. |
| `life_auto_eat` | `false` | `false`: mineflayer auto-eat is off, and agents must eat with `!consume`. |
| `life_exit_on_end` | `true` | Shut the MindServer down when a run ends by itself, after `summary.json` is written and the agent folders are archived. An operator stop always exits. |
| `observer_chat` | `"auto"` | Not a life setting, but `auto` means `full` in life mode. See [Observer chat](#observer-chat). |

To replay max ages, set `life_seed` to the `seed` from a previous run's `run_start` event. Births, and so the
order of draws, still depend on what the agents do.

## Agent tools

These are added to the command lists (`src/agent/commands/queries.js` and `actions.js`), so they work as native tools
and as text `!commands`. They are hidden when life mode is off and can't be blacklisted while it is on.

| Tool | Does |
|---|---|
| `!lifeStatus` | Age, estimated max age, seconds until starvation, reproduced or not, whether you can reproduce now (and why not), any pending handshake with **the exact next call**, the living agents and the humans present. |
| `!lifeRules` | The rules text from the system prompt. |
| `!proposeReproduction(partner, childName)` | Step 1, by the proposer. |
| `!acceptReproduction(partner, childName)` | Step 2, by the partner, with the same name. |
| `!confirmReproduction(partner, childName)` | Step 3, by the proposer. The child is born. |
| `!declineReproduction(partner)` | Refuse or cancel a pending handshake. |

The handshake tools aren't actions in the `ActionManager` sense, so calling one never stops what the agent is doing.

## The reproduction handshake

A TCP-style 3-way handshake. The controller sees and checks every step.

```
Adam: !proposeReproduction("Eve", "Cain")   → Eve is told: Adam proposed a child named "Cain".
                                               To agree, call !acceptReproduction("Adam", "Cain").
Eve:  !acceptReproduction("Adam", "Cain")   → Adam is told: Eve accepted. Call !confirmReproduction("Eve", "Cain") now.
Adam: !confirmReproduction("Eve", "Cain")   → both reproduced, Cain spawns at their midpoint, the birth is announced.
```

**Checks**, at every step and again at the final one (a parent may have died meanwhile): both are alive and not
dying, both are at least `life_min_reproduce_age`, neither has used up `life_max_reproductions`, neither is in
another handshake, the population is under `life_population_cap`, and the name matches
`^[A-Za-z][A-Za-z0-9_]{2,15}$`. The name must also be unused in this run (the four founders are reserved) and not
held by another pending handshake.

**Fault tolerance:**
- Names (agents and children) are trimmed and compared case-insensitively.
- Repeating a step that already succeeded is harmless and returns `ok` with what to do next.
- The proposer may re-propose with another name, which replaces the offer and restarts the timer.
- The partner may propose back: the *same* name counts as accepting, a new name is a counter-proposal (roles swap).
- `!declineReproduction` with nothing pending returns `ok` ("Nothing to decline").
- A call from an agent who isn't part of the handshake is refused, and the handshake is left alone.
- `!lifeStatus` shows the pending state and the exact next call at any time.

**Discarded handshakes:** a timeout, a death or dying parent, a decline, a wrong name at accept or confirm, a step out of order
(confirm before accept, the proposer accepting their own offer, the partner confirming) or a failed check discards the
handshake. It **does not** use up either agent's reproduction. Both sides are told why, with the call that
starts again, and a `handshake_fail` event is logged with the reason.

**Delivery:** notices from the controller arrive as `[Life] ...` messages. If the agent's native tool loop is
running, the notice goes to `AgentSystem.inbox` and the loop reads it at its next model step, without cancelling the
running action. An idle agent gets a new turn. In text mode, a busy agent gets the notice in its history. Agents
should still talk with `!startConversation` to agree on a partner and a name, but the tools go through the
controller, not the conversation, so the one-conversation limit can't block a handshake.

## System prompt and idle behaviour

In life mode the `conversing` prompt is `profiles/defaults/tools/life_conversing.xml`, unless a profile sets its own.
It contains:
- the name, "you were just born, age 0", the parents and generation
- the time scale and the max-age estimate
- every rule in plain language (`$LIFE_RULES`) and the tools
- the objective: *stay alive by eating; keep life going by reproducing with another agent; this goal stays above all others*
- a note on the human operator: not a life agent, unaffected by the rules; acknowledge them politely and return to the objective

The per-turn `$LIFE_STATE` block (fresh `!lifeStatus` output) is sent after the conversation, like `$STATS`, to keep
the prompt prefix cache-stable. It never shows other agents' ages or the exact deadline.

Each agent starts a self-prompter goal built on the objective (profile key `life_goal` overrides it). The life
client restarts it whenever it has stopped and the agent is idle.

With other agents online, bots normally ignore public chat. In life mode a public message from a human that names
the bot is answered. Whispers and the MindServer UI work as usual.

## Observer chat

Setting (or profile key) `observer_chat` shows the researcher what the agents are doing, in Minecraft chat, in the
MindServer UI's agent output and in the console (`[observer] ...` lines, so also in `output.log`). It only changes what is
displayed: the agents' prompts, tools and messages to each other are the same, with one exception below.

| Level | Shows |
|---|---|
| `off` | Nothing extra (mindcraft's usual chat). |
| `speech` | Every bot-to-bot message as `<Adam> (To Eve) ...`, including the **opening** message of `!startConversation`, which was never shown before. |
| `reasoning` | Also the model's text next to its tool calls, unfiltered, as a gray italic `[Adam] ...` line, and generated progress lines in dark gray. |
| `full` | Also each tool call (`[Adam] » proposeReproduction("Eve", "Nova")`), every failed or blocked result, the result of the four handshake tools and every `[Life]` notice the agent receives. |
| `auto` (default) | `full` in life mode, `off` otherwise. |

The gray lines are `/tellraw @a` commands the agent runs, so they need cheats (life mode needs them anyway). With cheats
on, LAN players count as operators and can't be kicked for chat spam. Each line is split to fit the 256-character
command limit and cut after 3 pieces. `!startConversation` calls are not shown as tool lines because their message is
already shown as speech. With `only_chat_with` set, the lines go only to those players.

**Behaviour change:** with observer chat on, the generic progress narration ("I'm working on the next step.",
"I'm gathering wood.") is display-only. Before, it was spoken, and during a conversation it went to the other bot
as a message. The model's own text is still spoken exactly when it was before. Brain mode and legacy text mode
get speech mirroring only.

## Stopping a run

**Ctrl+C** (also SIGTERM, closing the console window, the UI's **End run** button and its full shutdown) stops the run safely:

1. `summary.json` is written at once with `end_reason: "stopped"`, and `events.jsonl` gets `run_end` with `reason: "stopped"`
   and `detail` (`SIGINT`, `ui`, `ui_shutdown`, ...). Still-living agents end with cause `run_end`.
2. Every agent process still running is stopped. The controller waits up to 8 s for them to exit.
3. Every agent's `bots/<name>/` moves into `agents/<name>/` of the run folder. A folder that can't be renamed is copied.
4. `output.log` is closed and the MindServer exits.

A second Ctrl+C exits at once. By then `summary.json` has already been written. On Windows, Ctrl+C reaches the agent processes too. Their exit
then counts as a `crash` only if the run did not stop within 2 s. A run that ends by itself goes through
steps 1 to 3 too, and exits only when `life_exit_on_end` is true.

## Run data: `bots/_life/<run_id>/`

`run_id` is `<YYYYMMDD-HHMMSS>-<seed>`.

### `events.jsonl`

One JSON object per line: `{"t": ISO time, "ms": epoch ms, "run_s": life-seconds since start, "type": ..., ...}`.

| type | fields |
|---|---|
| `run_start` | `run_id`, `seed`, `config` (normalised settings), `profiles` |
| `spawn_request` | `name`, `parents`, `generation`, `max_age` |
| `birth` | `name`, `parents`, `generation`, `max_age` (the agent is in the world; age starts) |
| `meal` | `name`, `meals`, `starvation_left`, `age` |
| `handshake_propose` / `handshake_accept` | `proposer`, `partner`, `child` |
| `handshake_rename` / `handshake_counter` | `proposer`, `partner`, `from`, `child` |
| `handshake_fail` | `reason` (`timeout`, `death`, `declined`, `wrong_name`, `out_of_order`, `check_failed`), `detail`, `proposer`, `partner`, `child`, `by` |
| `reproduction` | `parents`, `child`, `generation` |
| `death` | `name`, `cause` (`max_age`, `starvation`, `in_game`, `crash`, `spawn_failed`), `message`, `age`, `max_age`, `generation`, `meals` |
| `warning` | `id`, `text` (e.g. Peaceful difficulty, no score packets / data pack missing) |
| `message` | `from`, `to`, `message`, `start`, `end`; `delivered: false` when the target wasn't connected. Every agent-to-agent message, as relayed by the MindServer. |
| `run_end` | `reason` (`population_zero`, `max_time`, `stopped`), `detail` (what stopped it), `still_alive`, `duration_s` |

### `summary.json`

`run_id`, `seed`, `config`, `end_reason`, `duration_s`, `agents[]` (name, parents, generation, born_s, died_s,
lifespan_s, max_age, cause, death_message, meals, reproductions, children), `lineage` (trees from the founders),
`causes` (count per cause), `generations`, `population_peak`, `population_timeline`, `survived_s` (when the
population reached 0) and `handshakes` (attempts, successes, failures per reason, success_rate).

### `output.log`

The whole console of the run: the MindServer process and every agent process. Agent lines are prefixed `[Name]`, and
each line starts with a UTC time (`HH:MM:SS.mmm`). Colours are stripped. Agent-to-agent messages appear as
`Adam sending message to Eve: ...`, and observer lines as `[observer] Adam thought: ...`. In life mode the console shows the
same `[Name]` prefixes. Output from before the controller starts (MindServer start-up) isn't in the file.

### `chronicle.html` (optional)

The Claude Code skill `/life-chronicle [run_id]` (`.claude/skills/life-chronicle/`) writes a readable history of a run
in the style of a history textbook. `scripts/extract.mjs` computes the facts and writes `chronicle/facts.json` and
`chronicle/digest.md`. A Haiku model writes `chronicle/narrative.json` (plain text, with quotations cited by message
id). `scripts/build.mjs` checks it and fills `template.html`. The page has the settings, statistics, two figures, a
narrative retelling, notable moments, biographies, an analysis of longevity and the full correspondence.

### Agent folders

Every agent's `bots/<name>/` (histories, usage, memory) moves to `bots/_life/<run_id>/agents/<name>/` when it dies
or when the run ends (also when it is stopped early).
A leftover `bots/<name>/` from before is moved to `.../preexisting/<name>/` at spawn, so every life starts empty.

## How it works

```
main.js --life ──► src/life/controller.js (MindServer process)
   src/life/rules.js: pure LifeWorld (records, handshake, max-age tick, summary); injected clock and RNG
   ├─ spawns agents with mindcraft.createAgent(settings, {restart: 'never', onExit})
   ├─ ticks every 1 s: max-age kills, handshake timeouts, run end, UI state ('life-state')
   └─ socket events (src/mindcraft/mindserver.js):
        agent → server   life-request {type: status|rules|propose|accept|confirm|decline} (ack)
                         life-report  {type: spawned|timer|meal|death|warning}
        server → agent   life-notify {text}; life-command {commands[], kind} (ack)
src/life/client.js (each agent process, agent.life): reads the timer, reports meals and deaths, runs the op
   commands, delivers notices, keeps the life goal. It holds no max-age timer.
datapacks/life_test: the starvation clock, meal detection, hunger effect.
```

- **Spawn:** the controller draws the max age, then starts the process with `load_memory=false`, no init message,
  `base_profile=life_base_profile` and `life_birth` (parents, generation, max-age estimate). When the bot is in the
  world it reports `spawned`. The agent's age starts then, and the agent runs, through its own bot:
  `gamemode survival`, `clear`, `effect clear`, `scoreboard players set #window life_cfg <ticks>`,
  `tag <n> add life_agent`, `execute as <n> run function life_test:init_agent`, and `give` for the start food.
  A child also gets `tp` to the midpoint of its parents' last reported positions, then
  `spreadplayers <x> <z> 0 1 under <higher parent y + 1> false <n>` so it lands on solid ground.
- **Max age:** the agent is marked dying (its handshake is discarded) and runs `/kill <name>`. Another living agent
  runs it if that fails. Items drop and the death is visible. The process is destroyed 3 s after the death.
- **Deaths:** the client reports a death from its own death message (`death.attack.starve` → `starvation`,
  otherwise `in_game`) or from the `death` event. Bots are created with `respawn: false`, so a dead agent stays dead.
  The controller announces it to every living agent: `"Adam has died (starvation). Population: 3."` Births:
  `"Cain was born to Adam and Eve. Population: 5."` Announcements never carry ages.
- **Crashes:** `AgentProcess` with `restart: 'never'` doesn't restart. The run-ending exit code `>1` and
  `forceRestart` are ignored too. Its exit counts as cause `crash`. The UI's restart button therefore ends a life agent.
- **count_id / viewer ports:** each birth calls `createAgent`, whose `agent_count` only grows. Every agent gets a new
  `count_id` and viewer port `3000 + count_id`, so nothing collides. Task inventories (keyed by `count_id`) don't
  apply, because tasks are ignored in life mode.

### Reading the starvation timer (checked against 1.21.6)

mineflayer 4.39's scoreboard plugin only stores a score when `packet.action === 0`. The 1.20.3+ `scoreboard_score`
packet has no `action` field (see minecraft-data `pc/1.21.6/protocol.json`), so `bot.scoreboards` never holds
values on 1.21.6. The life client listens to the raw packet instead (`bot._client.on('scoreboard_score')`, objective
`life_secs`, its own name). The server sends score packets only for objectives in a display slot, so the data pack
shows `life_secs` in the tab list (`setdisplay list`). If no packet arrives for 8 s after init, the client falls
back to `/scoreboard players get <me> life_starve` and parses the reply, and it reports a `warning` once.

## Difficulty

Hunger doesn't drain on **Peaceful**. Vanilla starvation damage kills only on **Hard**, and stops at 1 HP on
Normal (10 HP on Easy). Use **Easy or Normal**: the data pack's timer is then the only thing that starves an agent,
because `damage @s 1000000 minecraft:starve` kills on every difficulty. The controller logs a warning if an agent
reports Peaceful or Hard.

## Tests

- `node --test tests/life_*.test.js` runs offline with a fake clock, a seeded RNG and fake agents. It covers the
  rules, every handshake path, the controller, the client, the data pack files and the restart policy.
- `tests/live/life_test.js` is a scripted live scenario on `tests/live/stage.js`. It shows a starvation death from
  the timer, a meal resetting it, and a birth through the handshake with the child at the midpoint:
  ```
  MC_TEST_SERVER_JAR=<1.21.6 server.jar> MC_TEST_VERSION=1.21.6 MC_TEST_JAVA=<java 21> node tests/live/life_test.js
  ```

## Known limits

- The live scenario hasn't been run against a real server yet (none was available when it was written).
- The hunger bar is only a visual. Its drain (hunger amplifier 9, ~100 s for a full bar) is tuned for the default
  90 s window and doesn't follow `life_starvation_seconds`.
- A meal is detected as a rise of the timer score, so two meals within the same second count once.
- `life_secs` is in the tab list, so every player sees agents' starvation times. Players without the tag have no
  score. The `deathCount` objective also counts the operator's deaths invisibly; nothing acts on it.
- Resistance effects, a totem of undying, or creative or spectator mode set by hand can stop the starve damage.
- The midpoint uses parents' positions reported every 2 s. If either is unknown, the child spawns where the server puts it.
- All durations are scaled by `life_time_scale`, including `life_run_max_seconds`.
