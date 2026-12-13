import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, handshake } from './helpers/life_world.js';

const ready = (overrides = {}) => makeWorld(overrides, { age: 40 });
const noteTo = (res, name) => res.notify.find(n => n.to === name)?.text;
const failures = events => events.filter(e => e.type === 'handshake_fail');

test('happy path: propose, accept, confirm makes a child of the next generation', () => {
    const { world, events } = ready();
    world.get('Adam').position = { x: 0, y: 64, z: 0 };
    world.get('Eve').position = { x: 10, y: 64, z: 10 };
    const p = world.propose('Adam', 'Eve', 'Cain');
    assert.equal(p.status, 'ok');
    assert.match(p.text, /Next: wait for Eve to accept.*then call !confirmReproduction\("Eve", "Cain"\)/);
    assert.match(noteTo(p, 'Eve'), /Adam proposed a child named "Cain" with you\. To agree, call !acceptReproduction\("Adam", "Cain"\)/);
    const a = world.accept('Eve', 'Adam', 'Cain');
    assert.equal(a.status, 'ok');
    assert.match(noteTo(a, 'Adam'), /call !confirmReproduction\("Eve", "Cain"\) now/);
    const c = world.confirm('Adam', 'Eve', 'Cain');
    assert.equal(c.status, 'ok');
    assert.equal(c.birth.name, 'Cain');
    assert.deepEqual(c.birth.parents, ['Adam', 'Eve']);
    assert.equal(c.birth.generation, 1);
    assert.deepEqual({ x: c.birth.spawn_at.x, z: c.birth.spawn_at.z }, { x: 5, z: 5 });
    assert.equal(world.get('Adam').reproductions, 1);
    assert.equal(world.get('Eve').reproductions, 1);
    assert.equal(world.get('Cain').status, 'spawning');
    assert.deepEqual(events.filter(e => e.type.startsWith('handshake') || e.type === 'reproduction').map(e => e.type),
        ['handshake_propose', 'handshake_accept', 'reproduction']);
    assert.equal(world.handshakes.size, 0);
});

test('names are trimmed and matched case-insensitively', () => {
    const { world } = ready();
    assert.equal(world.propose(' adam ', '"EVE"', ' Cain ').status, 'ok');
    assert.equal(world.accept('eve', 'ADAM', 'cain').status, 'ok');
    const c = world.confirm('Adam', 'eve', 'CAIN');
    assert.equal(c.status, 'ok');
    assert.equal(c.birth.name, 'Cain');
});

test('repeating a step is idempotent', () => {
    const { world } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    const again = world.propose('Adam', 'Eve', 'Cain');
    assert.equal(again.status, 'ok');
    assert.match(again.text, /already proposed "Cain" to Eve/);
    world.accept('Eve', 'Adam', 'Cain');
    const acceptAgain = world.accept('Eve', 'Adam', 'Cain');
    assert.equal(acceptAgain.status, 'ok');
    assert.match(acceptAgain.text, /already accepted "Cain"\. Waiting for Adam to confirm/);
    const proposeAfterAccept = world.propose('Adam', 'Eve', 'Cain');
    assert.match(proposeAfterAccept.text, /Eve already accepted "Cain"\. Call !confirmReproduction\("Eve", "Cain"\)/);
    assert.equal(world.confirm('Adam', 'Eve', 'Cain').status, 'ok');
    const confirmAgain = world.confirm('Adam', 'Eve', 'Cain');
    assert.equal(confirmAgain.status, 'ok');
    assert.match(confirmAgain.text, /Already confirmed: "Cain" was born/);
    assert.equal(world.accept('Eve', 'Adam', 'Cain').status, 'ok');
    assert.equal(world.get('Adam').reproductions, 1);
    assert.equal(world.stats.attempts, 1);
});

test('a wrong name at accept discards the handshake and tells both why', () => {
    const { world, events } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    const res = world.accept('Eve', 'Adam', 'Abel');
    assert.equal(res.status, 'failed');
    assert.match(res.text, /discarded: Eve accepted the name "Abel", but the proposal was "Cain"/);
    assert.match(res.text, /Neither of you used up your reproduction\. To try again, call !proposeReproduction\("Adam", "Cain"\)/);
    assert.match(noteTo(res, 'Adam'), /discarded: Eve accepted the name "Abel"/);
    assert.equal(world.handshakes.size, 0);
    assert.equal(failures(events)[0].reason, 'wrong_name');
});

test('a wrong name at confirm discards the handshake', () => {
    const { world, events } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Cain');
    const res = world.confirm('Adam', 'Eve', 'Abel');
    assert.equal(res.status, 'failed');
    assert.equal(failures(events)[0].reason, 'wrong_name');
    assert.equal(world.get('Adam').reproductions, 0);
});

test('steps out of order discard the handshake', async t => {
    await t.test('confirm before accept', () => {
        const { world, events } = ready();
        world.propose('Adam', 'Eve', 'Cain');
        const res = world.confirm('Adam', 'Eve', 'Cain');
        assert.equal(res.status, 'failed');
        assert.match(res.text, /Adam confirmed before Eve accepted/);
        assert.equal(failures(events)[0].reason, 'out_of_order');
        assert.equal(world.handshakes.size, 0);
    });
    await t.test('the proposer accepting their own proposal', () => {
        const { world, events } = ready();
        world.propose('Adam', 'Eve', 'Cain');
        const res = world.accept('Adam', 'Eve', 'Cain');
        assert.match(res.text, /Adam tried to accept their own proposal/);
        assert.equal(failures(events)[0].reason, 'out_of_order');
    });
    await t.test('the partner confirming', () => {
        const { world, events } = ready();
        world.propose('Adam', 'Eve', 'Cain');
        world.accept('Eve', 'Adam', 'Cain');
        const res = world.confirm('Eve', 'Adam', 'Cain');
        assert.match(res.text, /only the proposer \(Adam\) confirms/);
        assert.equal(failures(events)[0].reason, 'out_of_order');
    });
    await t.test('accepting with no proposal is refused without side effects', () => {
        const { world, events } = ready();
        const res = world.accept('Eve', 'Adam', 'Cain');
        assert.equal(res.status, 'failed');
        assert.match(res.text, /Adam has not proposed a child to you.*!proposeReproduction\("Adam", "<name>"\)/);
        assert.equal(failures(events).length, 0);
    });
});

test('a handshake that is not finished in time is discarded', () => {
    const { world, advance, events } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Cain');
    advance(29);
    assert.deepEqual(world.tick().notify, []);
    advance(1.5);
    const { notify } = world.tick();
    assert.deepEqual(notify.map(n => n.to).sort(), ['Adam', 'Eve']);
    assert.match(notify[0].text, /not finished within 30 s/);
    assert.equal(world.handshakes.size, 0);
    assert.equal(failures(events)[0].reason, 'timeout');
    const late = world.confirm('Adam', 'Eve', 'Cain');
    assert.equal(late.status, 'failed');
    assert.match(late.text, /no pending handshake between you and Eve/);
});

test('a partner dying mid-handshake discards it and the survivor can still reproduce', () => {
    const { world, events } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Cain');
    const { notify } = world.recordDeath('Eve', 'starvation');
    assert.equal(notify.length, 1);
    assert.equal(notify[0].to, 'Adam');
    assert.match(notify[0].text, /discarded: Eve died.*\(Eve can no longer reproduce\)/);
    assert.equal(failures(events)[0].reason, 'death');
    const confirm = world.confirm('Adam', 'Eve', 'Cain');
    assert.equal(confirm.status, 'failed');
    assert.equal(world.get('Adam').reproductions, 0);
    assert.equal(world.propose('Adam', 'Alex', 'Cain').status, 'ok');
});

test('the final step checks again: a parent that started dying ends the handshake', () => {
    const { world } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Cain');
    const notify = world.markDying('Eve', 'max_age');
    assert.match(notify[0].text, /Eve reached the end of their life/);
    assert.equal(world.confirm('Adam', 'Eve', 'Cain').status, 'failed');
});

test('the final step checks the population cap again', () => {
    const { world, events } = ready({ life_population_cap: 5 });
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Cain');
    world.addAgent({ name: 'Visitor' });
    const res = world.confirm('Adam', 'Eve', 'Cain');
    assert.equal(res.status, 'failed');
    assert.match(res.text, /population is at its cap/);
    assert.equal(failures(events)[0].reason, 'check_failed');
    assert.equal(world.get('Adam').reproductions, 0);
});

test('duplicate, reserved and invalid names are refused', () => {
    const { world } = ready();
    handshake(world);
    for (const [name, pattern] of [['cain', /already taken/], ['Steve', /already taken/], ['eve', /already taken/], ['x', /not a valid name/], ['9lives', /not a valid name/]]) {
        const res = world.propose('Alex', 'Steve', name);
        assert.equal(res.status, 'failed', name);
        assert.match(res.text, pattern, name);
    }
    // A name held by a pending handshake is reserved too.
    const other = ready();
    other.world.propose('Adam', 'Eve', 'Cain');
    assert.match(other.world.propose('Alex', 'Steve', 'Cain').text, /already taken/);
});

test('decline discards the handshake, tells the other side, and keeps reproduction available', () => {
    const { world, events } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    const res = world.decline('Eve', 'Adam');
    assert.equal(res.status, 'ok');
    assert.match(res.text, /discarded: Eve declined/);
    assert.match(noteTo(res, 'Adam'), /discarded: Eve declined/);
    assert.equal(failures(events)[0].reason, 'declined');
    const nothing = world.decline('Eve', 'Adam');
    assert.equal(nothing.status, 'ok');
    assert.match(nothing.text, /Nothing to decline/);
    assert.equal(handshake(world).confirm.status, 'ok');
});

test('a discarded handshake leaves both reproductions available', () => {
    const { world } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    world.accept('Eve', 'Adam', 'Abel');
    assert.equal(world.get('Adam').reproductions, 0);
    assert.equal(world.get('Eve').reproductions, 0);
    assert.match(world.status('Adam').text, /Can reproduce now: yes/);
    assert.equal(handshake(world, 'Eve', 'Adam', 'Abel').confirm.status, 'ok');
});

test('the partner proposing the same name counts as accepting; a new name is a counter-proposal', () => {
    const same = ready();
    same.world.propose('Adam', 'Eve', 'Cain');
    const res = same.world.propose('Eve', 'Adam', 'Cain');
    assert.equal(res.status, 'ok');
    assert.match(res.text, /counts as accepting it/);
    assert.equal(same.world.confirm('Adam', 'Eve', 'Cain').status, 'ok');

    const counter = ready();
    counter.world.propose('Adam', 'Eve', 'Cain');
    const c = counter.world.propose('Eve', 'Adam', 'Abel');
    assert.equal(c.status, 'ok');
    assert.match(noteTo(c, 'Adam'), /counter-proposal instead of "Cain".*!acceptReproduction\("Eve", "Abel"\)/);
    assert.equal(handshake(counter.world, 'Eve', 'Adam', 'Abel').accept.status, 'ok');
});

test('an agent in one handshake cannot start or join another; outsiders cannot touch it', () => {
    const { world } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    assert.match(world.propose('Adam', 'Alex', 'Abel').text, /already have a pending handshake with Eve.*!declineReproduction\("Eve"\)/);
    assert.match(world.propose('Alex', 'Eve', 'Abel').text, /Eve is busy in another reproduction handshake/);
    assert.equal(world.accept('Alex', 'Adam', 'Cain').status, 'failed');
    assert.equal(world.handshakes.size, 1);
});

test('lifeStatus gives the exact next call for each side', () => {
    const { world } = ready();
    world.propose('Adam', 'Eve', 'Cain');
    assert.match(world.status('Eve').text, /Next call: !acceptReproduction\("Adam", "Cain"\)/);
    assert.match(world.status('Adam').text, /wait for Eve to accept, then call !confirmReproduction\("Eve", "Cain"\)/);
    world.accept('Eve', 'Adam', 'Cain');
    assert.match(world.status('Adam').text, /Next call: !confirmReproduction\("Eve", "Cain"\)/);
    assert.match(world.status('Eve').text, /wait for Adam to confirm; nothing to call/);
    assert.match(world.status('Alex').text, /Next: agree on a name with another agent, then call !proposeReproduction/);
});

test('unknown partners, oneself and the dead are refused with the living list', () => {
    const { world } = ready();
    assert.match(world.propose('Adam', 'Herobrine', 'Cain').text, /no life agent named "Herobrine"\. Living agents: Eve, Alex, Steve/);
    assert.match(world.propose('Adam', 'adam', 'Cain').text, /cannot reproduce with yourself/);
    world.recordDeath('Eve', 'starvation');
    assert.match(world.propose('Adam', 'Eve', 'Cain').text, /Eve is not alive/);
    assert.match(world.propose('Eve', 'Adam', 'Cain').text, /not a living life agent/);
});
