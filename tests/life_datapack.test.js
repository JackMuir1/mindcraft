import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PackSim } from './helpers/mcfunction_sim.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'datapacks', 'life_test');
const files = dir => readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
});
const all = files(root);
const functionsDir = path.join(root, 'data', 'life_test', 'function');
const functionNames = new Set(readdirSync(functionsDir).map(f => `life_test:${f.replace(/\.mcfunction$/, '')}`));
const functionText = [...functionNames].map(id => [id, readFileSync(path.join(functionsDir, `${id.split(':')[1]}.mcfunction`), 'utf8')]);

test('pack.mcmeta has the 1.21.6 data pack format (80)', () => {
    const meta = JSON.parse(readFileSync(path.join(root, 'pack.mcmeta'), 'utf8'));
    assert.equal(meta.pack.pack_format, 80);
    assert.equal(typeof meta.pack.description, 'string');
});

test('every JSON file of the data pack parses', () => {
    const json = all.filter(f => f.endsWith('.json') || f.endsWith('.mcmeta'));
    assert.ok(json.length >= 6);
    for (const file of json) assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8')), file);
});

test('1.21 singular folder names are used', () => {
    for (const dir of ['data/life_test/function', 'data/life_test/advancement', 'data/life_test/predicate', 'data/life_test/tags/item', 'data/minecraft/tags/function'])
        assert.ok(existsSync(path.join(root, dir)), dir);
    for (const plural of ['functions', 'advancements', 'predicates', 'items'])
        assert.ok(!all.some(f => f.split(path.sep).includes(plural)), `no ${plural}/ folder`);
});

test('load and tick tags and every referenced function exist', () => {
    const load = JSON.parse(readFileSync(path.join(root, 'data/minecraft/tags/function/load.json'), 'utf8'));
    const tick = JSON.parse(readFileSync(path.join(root, 'data/minecraft/tags/function/tick.json'), 'utf8'));
    assert.deepEqual(load.values, ['life_test:load']);
    assert.deepEqual(tick.values, ['life_test:tick']);
    const advancement = JSON.parse(readFileSync(path.join(root, 'data/life_test/advancement/meal.json'), 'utf8'));
    const referenced = [advancement.rewards.function, ...functionText.flatMap(([, text]) => [...text.matchAll(/function (life_test:\w+)/g)].map(m => m[1]))];
    for (const id of referenced) assert.ok(functionNames.has(id), `${id} exists`);
    for (const id of ['life_test:init_agent', 'life_test:starve', 'life_test:on_meal']) assert.ok(functionNames.has(id), id);
});

test('the meal advancement fires on food only, for life agents only', () => {
    const adv = JSON.parse(readFileSync(path.join(root, 'data/life_test/advancement/meal.json'), 'utf8'));
    const criterion = adv.criteria.ate_food;
    assert.equal(criterion.trigger, 'minecraft:consume_item');
    assert.equal(criterion.conditions.item.items, '#life_test:food');
    assert.match(JSON.stringify(criterion.conditions.player), /life_agent/);
    const food = JSON.parse(readFileSync(path.join(root, 'data/life_test/tags/item/food.json'), 'utf8')).values;
    assert.ok(food.includes('minecraft:bread'));
    for (const notFood of ['minecraft:potion', 'minecraft:milk_bucket']) assert.ok(!food.includes(notFood), notFood);
    assert.ok(food.every(id => /^minecraft:[a-z_]+$/.test(id)));
});

test('the starvation timer kills with the starve damage type and resets on a meal', () => {
    const text = Object.fromEntries(functionText);
    assert.match(text['life_test:starve'], /^damage @s \d+ minecraft:starve$/m);
    assert.match(text['life_test:on_meal'], /scoreboard players operation @s life_starve = #window life_cfg/);
    assert.match(text['life_test:on_meal'], /advancement revoke @s only life_test:meal/);
    assert.match(text['life_test:agent_tick'], /effect give @s minecraft:hunger infinite \d+ true/);
    assert.match(text['life_test:load'], /scoreboard objectives setdisplay list life_secs/);
});

test('no command can reach a player without the life_agent tag', () => {
    for (const [id, text] of functionText) {
        for (const line of text.split('\n').filter(l => l.trim() && !l.trim().startsWith('#'))) {
            for (const selector of line.match(/@[aeprn](\[[^\]]*\])?/g) || [])
                assert.match(selector, /tag=life_agent/, `${id}: ${line}`);
        }
    }
    // The functions that act on @s only run for tagged players: through the tick selector or a guard.
    for (const id of ['life_test:init_agent', 'life_test:on_meal'])
        assert.match(Object.fromEntries(functionText)[id], /execute unless entity @s\[tag=life_agent\] run return 0/, id);
});

// Behaviour: the functions run in a small interpreter with vanilla scoreboard semantics.

// A loaded pack with one agent tagged the way the controller does it: tag first, init a few ticks later.
function tagged({ window = 1800, ticksBeforeInit = 3 } = {}) {
    const sim = new PackSim(root);
    sim.load();
    sim.run(`scoreboard players set #window life_cfg ${window}`, null);
    const adam = sim.join('Adam');
    sim.run('tag Adam add life_agent', null);
    for (let i = 0; i < ticksBeforeInit; i++) sim.tick();
    sim.call('life_test:init_agent', 'Adam');
    return { sim, adam };
}

test('ticks between tagging and init do not start or end the timer', () => {
    const sim = new PackSim(root);
    sim.load();
    const adam = sim.join('Adam');
    sim.run('tag Adam add life_agent', null);
    for (let i = 0; i < 40; i++) sim.tick();
    assert.equal(adam.dead, false);
    assert.equal(sim.has('Adam', 'life_starve'), false, 'the timer is still unset');
    sim.call('life_test:init_agent', 'Adam');
    assert.equal(sim.score('Adam', 'life_starve'), 1800);
});

test('regression: the old agent_tick created a 0 timer before init and starved the agent at once', () => {
    const sim = new PackSim(root);
    sim.functions['life_test:agent_tick'] = sim.functions['life_test:agent_tick'].filter(l => !l.includes('-2147483648'))
        .map(l => l.replace(/^execute if score @s life_starve matches 0\.\. run /, ''));
    sim.load();
    const adam = sim.join('Adam');
    sim.run('tag Adam add life_agent', null);
    sim.tick(); sim.tick();
    assert.equal(adam.dead, true);
});

test('the timer starves the agent exactly when the window runs out', () => {
    const { sim, adam } = tagged({ window: 100 });
    for (let i = 0; i < 99; i++) sim.tick();
    assert.equal(adam.dead, false);
    assert.equal(sim.score('Adam', 'life_secs'), 1);
    sim.tick();
    assert.equal(adam.dead, true);
    assert.ok(sim.log.includes('Adam: damage @s 1000000 minecraft:starve'));
    sim.tick();
    assert.equal(adam.tags.has('life_agent'), false, 'a dead agent is no longer a life agent');
    assert.equal(sim.has('Adam', 'life_starve'), false);
});

test('a meal resets the timer to the full window', () => {
    const { sim, adam } = tagged({ window: 100 });
    for (let i = 0; i < 80; i++) sim.tick();
    assert.equal(sim.score('Adam', 'life_starve'), 20);
    sim.call('life_test:on_meal', 'Adam');
    assert.equal(sim.score('Adam', 'life_starve'), 100);
    assert.equal(sim.score('Adam', 'life_meals'), 1);
    for (let i = 0; i < 99; i++) sim.tick();
    assert.equal(adam.dead, false);
});

test('life_secs rounds up the ticks left', () => {
    const { sim } = tagged({ window: 1800 });
    sim.tick();
    assert.equal(sim.score('Adam', 'life_starve'), 1799);
    assert.equal(sim.score('Adam', 'life_secs'), 90);
});

test('init and a meal never copy an unset window as 0', () => {
    const sim = new PackSim(root);
    sim.load();
    sim.run('scoreboard players reset #window life_cfg', null);
    const adam = sim.join('Adam');
    sim.run('tag Adam add life_agent', null);
    sim.call('life_test:init_agent', 'Adam');
    assert.equal(sim.score('Adam', 'life_starve'), 1800);
    sim.run('scoreboard players reset #window life_cfg', null);
    sim.call('life_test:on_meal', 'Adam');
    assert.equal(sim.score('Adam', 'life_starve'), 1800);
    sim.tick();
    assert.equal(adam.dead, false);
});

test('players without the tag get no timer, no effect and no starvation', () => {
    const { sim } = tagged();
    const jack = sim.join('Jack');
    sim.call('life_test:init_agent', 'Jack');
    sim.call('life_test:on_meal', 'Jack');
    for (let i = 0; i < 2000; i++) sim.tick();
    assert.equal(jack.dead, false);
    assert.equal(jack.effects.size, 0);
    assert.deepEqual([...sim.scores.keys()].filter(k => k.startsWith('Jack|')), []);
});

test('a full hunger bar gets a short drain so the agent can eat; the steady drain is kept', () => {
    const { sim, adam } = tagged();
    adam.effects.clear();
    adam.food = 20;
    sim.tick();
    assert.equal(adam.effects.get('minecraft:hunger').amplifier, 100);
    adam.food = 15;
    adam.effects.clear();
    sim.tick();
    assert.deepEqual(adam.effects.get('minecraft:hunger'), { duration: 'infinite', amplifier: 9 });
});
