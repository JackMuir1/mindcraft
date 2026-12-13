# Reward of life_test:meal: a meal resets the starvation timer to the full window.
advancement revoke @s only life_test:meal
execute unless entity @s[tag=life_agent] run return 0
# Copying an unset #window would give a timer of 0, so make sure it is set.
execute unless score #window life_cfg matches 1.. run scoreboard players set #window life_cfg 1800
scoreboard players operation @s life_starve = #window life_cfg
scoreboard players add @s life_meals 1
