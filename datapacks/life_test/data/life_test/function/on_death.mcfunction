# A life agent died (any cause): it is no longer a life agent.
tag @s remove life_agent
scoreboard players reset @s life_starve
scoreboard players reset @s life_secs
scoreboard players reset @s life_food
scoreboard players set @s life_deaths 0
