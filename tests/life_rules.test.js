import test from 'node:test';
import assert from 'node:assert/strict';
import { LifeWorld, lifeConfig, createRng, validateChildName, lifeRulesText, midpoint } from '../src/life/rules.js';
import { makeWorld, handshake } from './helpers/life_world.js';

test('lifeConfig keeps the defaults of the rules table', () => {
    const cfg = lifeConfig({});
    assert.deepEqual(cfg.max_age_range, [150, 210]);
    assert.equal(cfg.starvation_seconds, 90);
    assert.equal(cfg.min_reproduce_age, 30);
    assert.equal(cfg.max_reproductions, 1);
    assert.equal(cfg.population_cap, 6);
    assert.equal(cfg.handshake_timeout, 30);
    assert.equal(cfg.run_max_seconds, 1800);
    assert.equal(cfg.time_scale, 1);
    assert.deepEqual(cfg.start_food, { bread: 5 });
});

test('the same seed draws the same max ages, inside the range', () => {
    const draw = seed => {
        const world = new LifeWorld({ config: lifeConfig({}), now: () => 0, rng: createRng(seed) });
        return ['Adam', 'Eve', 'Alex', 'Steve'].map(name => world.addAgent({ name }).max_age);
    };
    assert.deepEqual(draw(7), draw(7));
    assert.notDeepEqual(draw(7), draw(8));
    for (const age of draw(123)) assert.ok(age >= 150 && age <= 210, `${age} in range`);
});

test('the max-age estimate is the true max age rounded to the nearest 10 s', () => {
    const { world } = makeWorld();
    for (const rec of world.agents.values()) assert.equal(rec.max_age_estimate, Math.round(rec.max_age / 10) * 10);
});

test('an agent past its max age is marked dying and listed for the kill', () => {
    const { world, advance } = makeWorld({}, { names: ['Adam', 'Eve'] });
    const adam = world.get('Adam'), eve = world.get('Eve');
    const first = Math.min(adam.max_age, eve.max_age);
    advance(first - 1);
    assert.deepEqual(world.tick().kills, []);
    advance(1.01);
    const { kills } = world.tick();
    const who = adam.max_age <= eve.max_age ? 'Adam' : 'Eve';
    assert.deepEqual(kills, [who]);
    assert.equal(world.get(who).status, 'dying');
    // Its death keeps the max_age cause even though the game reports another one.
    world.recordDeath(who, 'in_game', `${who} was killed`);
    assert.equal(world.get(who).cause, 'max_age');
    assert.deepEqual(world.tick().kills, []);
});

test('the time scale stretches every duration', () => {
    const { world, advance } = makeWorld({ life_time_scale: 2 }, { names: ['Adam'] });
    advance(10);
    assert.equal(Math.round(world.age(world.get('Adam'))), 10);
    assert.equal(world.lifeSeconds(20000), 10);
});

test('a starvation death is recorded once with its cause', () => {
    const { world, events } = makeWorld({}, { names: ['Adam', 'Eve'] });
    const res = world.recordDeath('Adam', 'starvation', 'Adam starved to death');
    assert.equal(world.get('Adam').cause, 'starvation');
    assert.match(res.announcement, /Adam has died \(starvation\)\. Population: 1\./);
    assert.equal(world.recordDeath('Adam', 'crash'), null);
    assert.equal(events.filter(e => e.type === 'death').length, 1);
});

test('a meal resets the starvation reading to the full window', () => {
    const { world, advance, events } = makeWorld({}, { names: ['Adam'] });
    advance(50);
    world.recordTimer('Adam', 40);
    assert.equal(Math.round(world.starvationLeft(world.get('Adam'))), 40);
    advance(10);
    assert.equal(Math.round(world.starvationLeft(world.get('Adam'))), 30);
    world.recordMeal('Adam', 90);
    assert.equal(Math.round(world.starvationLeft(world.get('Adam'))), 90);
    assert.equal(world.get('Adam').meals, 1);
    assert.ok(events.some(e => e.type === 'meal' && e.name === 'Adam'));
});

test('reproduction is refused before the minimum age', () => {
    const { world, advance } = makeWorld({}, { names: ['Adam', 'Eve'] });
    advance(20);
    const res = world.propose('Adam', 'Eve', 'Cain');
    assert.equal(res.status, 'failed');
    assert.match(res.text, /only 20 s old; reproduction is allowed from age 30 s/);
    advance(10);
    assert.equal(world.propose('Adam', 'Eve', 'Cain').status, 'ok');
});

test('an agent reproduces only once per life', () => {
    const { world } = makeWorld({}, { age: 40 });
    assert.equal(handshake(world).confirm.status, 'ok');
    const again = world.propose('Adam', 'Alex', 'Abel');
    assert.equal(again.status, 'failed');
    assert.match(again.text, /already reproduced \(1 of 1/);
    const withEve = world.propose('Steve', 'Eve', 'Abel');
    assert.match(withEve.text, /Eve already reproduced/);
    assert.equal(world.propose('Alex', 'Steve', 'Abel').status, 'ok');
});

test('births are refused at the population cap', () => {
    const { world } = makeWorld({ life_population_cap: 5 }, { age: 40 });
    assert.equal(handshake(world).confirm.status, 'ok');
    assert.equal(world.population(), 5);
    const res = world.propose('Alex', 'Steve', 'Abel');
    assert.equal(res.status, 'failed');
    assert.match(res.text, /population is at its cap \(5 of 5\)/);
    world.recordDeath('Adam', 'starvation');
    assert.equal(world.propose('Alex', 'Steve', 'Abel').status, 'ok');
});

test('announcements never carry ages', () => {
    const { world } = makeWorld({}, { age: 40 });
    const { confirm } = handshake(world);
    world.markSpawned(confirm.birth.name);
    const birth = world.birthAnnouncement(world.get('Cain'));
    assert.equal(birth, 'Cain was born to Adam and Eve. Population: 5.');
    const death = world.recordDeath('Eve', 'max_age').announcement;
    assert.equal(death, 'Eve has died (old age). Population: 4.');
    for (const text of [birth, death]) assert.doesNotMatch(text, /\d+(\.\d+)? ?s\b|age \d/);
});

test('the run ends when the population reaches 0, and after the max run time', () => {
    const { world } = makeWorld({}, { names: ['Adam', 'Eve'] });
    assert.equal(world.tick().runEnd, null);
    world.recordDeath('Adam', 'starvation');
    assert.equal(world.tick().runEnd, null);
    world.recordDeath('Eve', 'crash');
    assert.equal(world.tick().runEnd, 'population_zero');

    const timed = makeWorld({ life_run_max_seconds: 100, life_max_age_range: [500, 600] }, { names: ['Adam'] });
    timed.advance(99);
    assert.equal(timed.world.tick().runEnd, null);
    timed.advance(1);
    assert.equal(timed.world.tick().runEnd, 'max_time');
});

test('the status shows the estimate, never the exact max age or other agents\' ages', () => {
    const { world, advance } = makeWorld({}, { names: ['Adam', 'Eve'] });
    advance(12);
    const adam = world.get('Adam');
    const { text } = world.status('Adam');
    assert.match(text, /Age: 12 s/);
    assert.match(text, new RegExp(`Estimated max age: about ${adam.max_age_estimate} s`));
    if (adam.max_age !== adam.max_age_estimate) assert.ok(!text.includes(String(adam.max_age)));
    assert.doesNotMatch(text, /Eve[^\n]*\d+ s/);
    assert.match(text, /Can reproduce now: no, you are only 12 s old/);
});

test('child names follow the pattern and are used once', () => {
    const taken = new Set(['cain']);
    assert.equal(validateChildName('Robin', taken), null);
    assert.match(validateChildName('ab', taken), /not a valid name/);
    assert.match(validateChildName('1abc', taken), /not a valid name/);
    assert.match(validateChildName('a'.repeat(17), taken), /not a valid name/);
    assert.match(validateChildName('CAIN', taken), /already taken/);
    assert.match(validateChildName('steve', taken), /already taken/);
});

test('the rules text states every rule in plain language', () => {
    const text = lifeRulesText(lifeConfig({}));
    for (const part of ['between 150 and 210 s', 'eat nothing for 90 s', 'from age 30 s', 'ONE child', 'At most 6 agents',
        'within 30 s', '!proposeReproduction', '!acceptReproduction', '!confirmReproduction', '!declineReproduction', '5 bread',
        '1 life-second = 1 real second'])
        assert.ok(text.includes(part), part);
});

test('midpoint is between the parents and keeps the higher y', () => {
    assert.deepEqual(midpoint({ x: 0, y: 64, z: 0 }, { x: 10, y: 70, z: -4 }), { x: 5, y: 67, z: -2, top: 70 });
    assert.equal(midpoint(null, { x: 0, y: 0, z: 0 }), null);
});

test('the summary has the lineage, causes and handshake rate', () => {
    const { world } = makeWorld({}, { age: 40 });
    handshake(world);
    world.markSpawned('Cain');
    world.propose('Alex', 'Steve', 'Abel');
    world.decline('Steve', 'Alex');
    for (const name of ['Adam', 'Eve', 'Alex', 'Steve', 'Cain']) world.recordDeath(name, name === 'Cain' ? 'in_game' : 'starvation');
    const s = world.summary({ run_id: 'r1', seed: 42 });
    assert.equal(s.run_id, 'r1');
    assert.equal(s.generations, 2);
    assert.deepEqual(s.causes, { starvation: 4, in_game: 1 });
    assert.deepEqual(s.lineage.find(n => n.name === 'Adam').children.map(c => c.name), ['Cain']);
    assert.equal(s.handshakes.attempts, 2);
    assert.equal(s.handshakes.successes, 1);
    assert.equal(s.handshakes.success_rate, 0.5);
    assert.deepEqual(s.handshakes.failures, { declined: 1 });
    assert.equal(s.agents.length, 5);
});
