# Runs every game tick; touches only players tagged life_agent.
execute as @a[tag=life_agent] run function life_test:agent_tick
