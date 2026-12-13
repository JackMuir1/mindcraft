# One life agent's tick, run as that agent.
execute if score @s life_deaths matches 1.. run return run function life_test:on_death
# Nothing runs until init_agent sets the timer: reading an unset score in an operation would create it as 0.
execute unless score @s life_starve matches -2147483648..2147483647 run return 0
execute if score @s life_starve matches 1.. run scoreboard players remove @s life_starve 1
execute if score @s life_starve matches 0 run return run function life_test:starve
# Seconds left, rounded up, for the tab list and the agent's own reading.
execute if score @s life_starve matches 0.. run scoreboard players operation @s life_secs = @s life_starve
execute if score @s life_starve matches 0.. run scoreboard players operation @s life_secs += #19 life_cfg
execute if score @s life_starve matches 0.. run scoreboard players operation @s life_secs /= #20 life_cfg
# Keep the hunger bar draining (milk or a lost effect would stop it).
execute unless predicate life_test:has_hunger run effect give @s minecraft:hunger infinite 9 true
# Vanilla refuses food at a full bar, so a full bar gets a short strong drain.
execute store result score @s life_food run data get entity @s foodLevel
execute if score @s life_food matches 20.. run effect give @s minecraft:hunger 1 100 true
