# Called by the controller as a newly tagged agent: execute as <agent> run function life_test:init_agent
execute unless entity @s[tag=life_agent] run return 0
# Copying an unset #window would give a timer of 0, so make sure it is set.
execute unless score #window life_cfg matches 1.. run scoreboard players set #window life_cfg 1800
scoreboard players operation @s life_starve = #window life_cfg
scoreboard players set @s life_meals 0
scoreboard players set @s life_deaths 0
effect give @s minecraft:hunger infinite 9 true
advancement revoke @s only life_test:meal
