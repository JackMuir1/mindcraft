# Life Test objectives. Only players tagged life_agent ever get scores.
scoreboard objectives add life_starve dummy "Life: starvation ticks left"
scoreboard objectives add life_secs dummy "Starve in (s)"
scoreboard objectives add life_cfg dummy "Life: config"
scoreboard objectives add life_deaths deathCount "Life: deaths"
scoreboard objectives add life_food dummy "Life: food level"
scoreboard objectives add life_meals dummy "Life: meals"
scoreboard players set #20 life_cfg 20
scoreboard players set #19 life_cfg 19
# The controller overwrites #window with life_starvation_seconds x life_time_scale x 20.
execute unless score #window life_cfg matches 1.. run scoreboard players set #window life_cfg 1800
# A displayed objective is the only kind the server sends to clients, so agents can read their own timer.
scoreboard objectives setdisplay list life_secs
