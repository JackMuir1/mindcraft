// Shared fixture for Life Test unit tests: a LifeWorld on a fake clock and seeded RNG.
import { LifeWorld, lifeConfig, createRng } from '../../src/life/rules.js';

export function makeWorld(overrides = {}, { names = ['Adam', 'Eve', 'Alex', 'Steve'], age = 0 } = {}) {
    const clock = { t: 1_000_000 };
    const events = [];
    const world = new LifeWorld({ config: lifeConfig(overrides), now: () => clock.t, rng: createRng(42), log: e => events.push(e) });
    for (const name of names) { world.addAgent({ name }); world.markSpawned(name); }
    const advance = seconds => { clock.t += seconds * 1000 * world.config.time_scale; };
    if (age) advance(age);
    return { world, clock, events, advance };
}

/** Runs propose, accept and confirm; returns every result. */
export function handshake(world, a = 'Adam', b = 'Eve', child = 'Cain') {
    const propose = world.propose(a, b, child);
    const accept = world.accept(b, a, child);
    const confirm = world.confirm(a, b, child);
    return { propose, accept, confirm };
}
