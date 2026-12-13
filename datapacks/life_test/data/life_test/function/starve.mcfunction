# The starvation timer ran out: a lethal starve hit, so the death message reads as starvation.
scoreboard players set @s life_starve -1
scoreboard players set @s life_secs 0
damage @s 1000000 minecraft:starve
