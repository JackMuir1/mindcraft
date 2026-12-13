# Data packs

## `life_test/` (Minecraft Java 1.21.6, `pack_format` 80)

Holds the Life Test starvation clock in the world, so it runs at game speed and starvation is a real in-game
death. See [docs/life-test.md](../docs/life-test.md) for the whole experiment.

It only acts on players tagged `life_agent`, which the life controller adds when an agent spawns. Players without
the tag never get a timer, the hunger effect or a starvation death.

### Install

1. Copy `datapacks/life_test` into `<world>/datapacks/`, or on Windows run:
   ```powershell
   .\datapacks\install.ps1 "$env:APPDATA\.minecraft\saves\<World>"
   ```
2. Open the world (singleplayer, **Open to LAN** with **Allow Cheats: ON**) and run `/reload`.
3. Check it with `/datapack list enabled`. It should list `file/life_test`. If it is listed as available but
   not enabled, run `/datapack enable "file/life_test"`.
4. Set the difficulty to **Easy or Normal**: `/difficulty normal`. On Peaceful the hunger bar doesn't drain.
   On Hard the vanilla hunger bar can kill before the life timer does.

### What it does

| File | Role |
|---|---|
| `function/load` | Creates the objectives `life_starve` (ticks left), `life_secs` (seconds left, shown in the tab list), `life_cfg` (`#window`, constants), `life_deaths` (deathCount), `life_food`, `life_meals`. |
| `function/tick` → `agent_tick` | For each `@a[tag=life_agent]` whose timer is set: count the timer down, starve at 0, update `life_secs`, keep the hunger effect, break a full hunger bar. A tagged player is left alone until `init_agent` sets its timer. |
| `function/init_agent` | Run by the controller as the new agent (`execute as <agent> run function life_test:init_agent`): timer = `#window`, hunger effect. |
| `advancement/meal` | `minecraft:consume_item` with an item from `#life_test:food`, only for players with the tag. Its reward `on_meal` resets the timer and revokes the advancement so it can fire again. |
| `function/starve` | `damage @s 1000000 minecraft:starve`, so the death message is "X starved to death". |
| `function/on_death` | Any death removes the tag and the scores: a dead agent is no longer a life agent. |
| `tags/item/food` | The 40 food items of 1.21.6 (from minecraft-data `foods.json`). Potions and milk aren't food. |
| `predicate/has_hunger` | Used to re-apply the hunger effect if it is lost (milk, `/effect clear`). |

The window comes from the controller: it runs `/scoreboard players set #window life_cfg <ticks>` with
`life_starvation_seconds × life_time_scale × 20`. Without a controller it defaults to 1800 ticks (90 s).

The hunger effect is `minecraft:hunger` amplifier 9 (0.05 exhaustion a tick), so a full bar plus 5 saturation
drains in about 100 s, close to the default window. The bar is only a visual; the scoreboard timer is the rule.
Vanilla refuses food at a full bar, so a full bar gets a 1 s `hunger 100` burst and is always below full again
within a moment.

No command blocks are needed.
