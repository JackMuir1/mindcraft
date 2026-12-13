// Pure rules of the Life Test: no I/O, an injected clock and RNG, so every rule is unit-testable.

export const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{2,15}$/;
export const FOUNDERS = ['Adam', 'Eve', 'Alex', 'Steve'];
export const LIFE_QUERY_NAMES = ['!lifeStatus', '!lifeRules'];
export const LIFE_ACTION_NAMES = ['!proposeReproduction', '!acceptReproduction', '!confirmReproduction', '!declineReproduction'];
export const LIFE_COMMAND_NAMES = new Set([...LIFE_QUERY_NAMES, ...LIFE_ACTION_NAMES]);
export const LIVING = new Set(['spawning', 'alive', 'dying']);
export const DEFAULT_GOAL = 'Stay alive and keep life going. Check !lifeStatus often. Eat food with !consume before your starvation '
    + 'timer runs out, and gather or hunt more food when you run low. Once you are old enough, agree on a child name with another '
    + 'agent and complete the reproduction handshake (!proposeReproduction, !acceptReproduction, !confirmReproduction). '
    + 'This goal stays above all others.';

const num = (value, fallback, min = -Infinity) => Number.isFinite(Number(value)) && Number(value) >= min ? Number(value) : fallback;

/** True when the settings turn life mode on. */
export function lifeEnabled(settings) {
    return settings?.life_enabled === true;
}

/** Normalised life settings; every duration is in life-seconds (real seconds = life-seconds x time_scale). */
export function lifeConfig(s = {}) {
    const range = Array.isArray(s.life_max_age_range) && s.life_max_age_range.length === 2 ? s.life_max_age_range.map(Number) : [150, 210];
    const [lo, hi] = range.every(Number.isFinite) ? [Math.min(...range), Math.max(...range)] : [150, 210];
    const food = s.life_start_food && typeof s.life_start_food === 'object' ? s.life_start_food : { bread: 5 };
    return {
        time_scale: num(s.life_time_scale, 1, 0.01),
        max_age_range: [lo, hi],
        starvation_seconds: num(s.life_starvation_seconds, 90, 1),
        min_reproduce_age: num(s.life_min_reproduce_age, 30, 0),
        max_reproductions: Math.floor(num(s.life_max_reproductions, 1, 0)),
        population_cap: Math.floor(num(s.life_population_cap, 6, 1)),
        handshake_timeout: num(s.life_handshake_timeout, 30, 1),
        run_max_seconds: num(s.life_run_max_seconds, 1800, 1),
        seed: s.life_seed ?? null,
        start_food: Object.fromEntries(Object.entries(food).filter(([, n]) => Number.isInteger(n) && n > 0)),
    };
}

/** Seeded RNG (mulberry32); a string seed is hashed first. */
export function createRng(seed) {
    let h = 0;
    if (typeof seed === 'number' && Number.isFinite(seed)) h = Math.floor(seed) >>> 0;
    else for (const ch of String(seed ?? '')) h = Math.imul(h ^ ch.charCodeAt(0), 2654435761) >>> 0;
    let a = h || 0x9e3779b9;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const cleanName = value => String(value ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
const key = value => cleanName(value).toLowerCase();
const call = (tool, ...args) => `!${tool}(${args.map(a => JSON.stringify(a)).join(', ')})`;
const secs = value => `${Math.max(0, Math.round(value))} s`;

/** Null when the child name is allowed, else the reason and how to fix it. */
export function validateChildName(name, taken = new Set()) {
    const clean = cleanName(name);
    if (!clean) return 'The child name is empty. Choose a name such as "Robin".';
    if (!NAME_PATTERN.test(clean))
        return `"${clean}" is not a valid name: use 3-16 letters, digits or _, starting with a letter (for example "Robin").`;
    if (taken.has(clean.toLowerCase()) || FOUNDERS.some(f => f.toLowerCase() === clean.toLowerCase()))
        return `The name "${clean}" is already taken in this run. Names are used only once; choose a different name.`;
    return null;
}

/** The rules in plain language, as the system prompt and !lifeRules give them. */
export function lifeRulesText(cfg, startFood = cfg.start_food) {
    const [lo, hi] = cfg.max_age_range;
    const food = Object.entries(startFood || {}).map(([item, n]) => `${n} ${item}`).join(', ') || 'no food';
    return [
        `LIFE RULES (times are life-seconds; 1 life-second = ${cfg.time_scale} real second${cfg.time_scale === 1 ? '' : 's'}; thinking time counts too):`,
        `- Lifespan: your maximum age was drawn at birth between ${lo} and ${hi} s. Eating never extends it. When it is reached you die.`,
        `- Starvation: if you eat nothing for ${cfg.starvation_seconds} s you die. Every meal (any food) resets that timer to the full ${cfg.starvation_seconds} s. You start with ${food}. Eat with !consume("<food>"). Your hunger bar always drains, so you can always eat.`,
        '- Dying in the game for any reason ends your life. Nothing respawns and no memory carries over.',
        `- Reproduction: from age ${cfg.min_reproduce_age} s you may create ${cfg.max_reproductions === 1 ? 'ONE child' : `${cfg.max_reproductions} children`} in your life, together with another agent. At most ${cfg.population_cap} agents may live at once; births are refused above that.`,
        `- Handshake (must finish within ${cfg.handshake_timeout} s): 1) the proposer calls !proposeReproduction("<partner>", "<ChildName>"); 2) the partner calls !acceptReproduction("<proposer>", "<ChildName>") with the same name; 3) the proposer calls !confirmReproduction("<partner>", "<ChildName>"). To refuse or cancel, call !declineReproduction("<other agent>"). To suggest a different name, propose it instead.`,
        '- Child names: 3-16 letters, digits or _, starting with a letter, never used before in this run. The parents choose the name; the child inherits nothing else.',
        '- A failed, declined or expired handshake does not use up your reproduction. Every reply tells you the exact next call.',
        '- Agree on a partner and a name in conversation first (!startConversation); the tools are the binding contract.',
        '- !lifeStatus shows your age, your time until starvation and any pending handshake with the exact call to make next. !lifeRules repeats these rules.',
        '- The run ends when nobody is alive.',
    ].join('\n');
}

export class LifeWorld {
    constructor({ config = lifeConfig(), now = Date.now, rng = Math.random, log = () => {} } = {}) {
        this.config = config;
        this.now = now;
        this.rng = rng;
        this.log = log;
        this.started_at = now();
        this.agents = new Map();
        this.usedNames = new Set(FOUNDERS.map(f => f.toLowerCase()));
        this.handshakes = new Map();
        this.completed = [];
        this.nextId = 1;
        this.ended = null;
        this.stats = { attempts: 0, successes: 0, failures: {} };
        this.timeline = [];
    }

    lifeSeconds(ms) { return ms / 1000 / this.config.time_scale; }
    realMs(lifeSeconds) { return lifeSeconds * this.config.time_scale * 1000; }
    runSeconds() { return this.lifeSeconds(this.now() - this.started_at); }
    get(name) { return this.agents.get(key(name)) || null; }
    age(rec) { return rec?.born_at == null ? 0 : this.lifeSeconds((rec.died_at ?? this.now()) - rec.born_at); }
    population() { return [...this.agents.values()].filter(r => LIVING.has(r.status)).length; }
    alive() { return [...this.agents.values()].filter(r => r.status === 'alive'); }
    handshakeOf(rec) { return rec ? [...this.handshakes.values()].find(h => h.proposer === rec.name || h.partner === rec.name) || null : null; }

    _record() { this.timeline.push({ run_s: +this.runSeconds().toFixed(1), population: this.population() }); }

    /** Adds an agent that is about to spawn and draws its hidden max age. */
    addAgent({ name, parents = [], generation = 0, spawn_at = null }) {
        const clean = cleanName(name);
        if (this.agents.has(key(clean))) throw new Error(`Agent ${clean} already exists in this run`);
        const [lo, hi] = this.config.max_age_range;
        const max_age = +(lo + this.rng() * (hi - lo)).toFixed(1);
        const rec = { name: clean, parents, generation, status: 'spawning', cause: null, death_message: null,
            created_at: this.now(), born_at: null, died_at: null, max_age, max_age_estimate: Math.round(max_age / 10) * 10,
            reproductions: 0, children: [], meals: 0, starvation_left: null, timer_at: null, position: null, spawn_at };
        this.agents.set(key(clean), rec);
        this.usedNames.add(key(clean));
        this.log({ type: 'spawn_request', name: clean, parents, generation, max_age });
        this._record();
        return rec;
    }

    /** The agent is in the world: its age starts now. */
    markSpawned(name) {
        const rec = this.get(name);
        if (!rec || rec.status !== 'spawning') return null;
        rec.status = 'alive';
        rec.born_at = this.now();
        rec.starvation_left = this.config.starvation_seconds;
        rec.timer_at = this.now();
        this.log({ type: 'birth', name: rec.name, parents: rec.parents, generation: rec.generation, max_age: rec.max_age });
        return rec;
    }

    /** The data pack timer as the agent last read it, in life-seconds. */
    recordTimer(name, secondsLeft, position = null) {
        const rec = this.get(name);
        if (!rec || !LIVING.has(rec.status)) return;
        if (Number.isFinite(secondsLeft)) { rec.starvation_left = secondsLeft; rec.timer_at = this.now(); }
        if (position) rec.position = position;
    }

    recordMeal(name, secondsLeft = null) {
        const rec = this.get(name);
        if (!rec || !LIVING.has(rec.status)) return;
        rec.meals++;
        rec.starvation_left = Number.isFinite(secondsLeft) ? secondsLeft : this.config.starvation_seconds;
        rec.timer_at = this.now();
        this.log({ type: 'meal', name: rec.name, meals: rec.meals, starvation_left: +rec.starvation_left.toFixed(1), age: +this.age(rec).toFixed(1) });
    }

    starvationLeft(rec) {
        if (rec?.starvation_left == null) return null;
        return Math.max(0, rec.starvation_left - this.lifeSeconds(this.now() - rec.timer_at));
    }

    /** Marks an agent as about to die (max age): no new handshakes. */
    markDying(name, cause) {
        const rec = this.get(name);
        if (!rec || !['alive', 'spawning'].includes(rec.status)) return [];
        rec.status = 'dying';
        rec.cause = cause;
        return this._discardFor(rec, cause === 'max_age' ? `${rec.name} reached the end of their life` : `${rec.name} is dying`);
    }

    /** Records a death once; returns null when it is already dead, else partner notes and the announcement. */
    recordDeath(name, cause, message = null) {
        const rec = this.get(name);
        if (!rec || !LIVING.has(rec.status)) return null;
        rec.cause = rec.status === 'dying' && rec.cause ? rec.cause : cause;
        rec.status = 'dead';
        rec.died_at = this.now();
        rec.death_message = message;
        const notify = this._discardFor(rec, `${rec.name} died`);
        this.log({ type: 'death', name: rec.name, cause: rec.cause, message, age: +this.age(rec).toFixed(1), max_age: rec.max_age, generation: rec.generation, meals: rec.meals });
        this._record();
        return { notify, announcement: this.deathAnnouncement(rec) };
    }

    /** Ends every living agent (run over). */
    endAll(cause = 'run_end') {
        for (const rec of this.agents.values()) {
            if (!LIVING.has(rec.status)) continue;
            rec.status = 'ended';
            rec.cause = cause;
            rec.died_at = this.now();
        }
        for (const hs of [...this.handshakes.values()]) this.handshakes.delete(hs.id);
    }

    birthAnnouncement(rec) {
        const parents = rec.parents.length ? ` to ${rec.parents.join(' and ')}` : '';
        return `${rec.name} was born${parents}. Population: ${this.population()}.`;
    }

    deathAnnouncement(rec) {
        const causes = { max_age: 'old age', starvation: 'starvation', crash: 'lost to the world (process ended)', spawn_failed: 'failed to be born', in_game: 'died in the world' };
        const why = causes[rec.cause] || rec.cause;
        const detail = rec.cause === 'in_game' && rec.death_message ? `: ${rec.death_message}` : '';
        return `${rec.name} has died (${why}${detail}). Population: ${this.population()}.`;
    }

    /** Advances time: agents past max age, expired handshakes, run end. */
    tick() {
        const kills = [], notify = [];
        for (const rec of this.agents.values()) {
            if (rec.status === 'alive' && this.age(rec) >= rec.max_age) {
                notify.push(...this.markDying(rec.name, 'max_age'));
                kills.push(rec.name);
            }
        }
        for (const hs of [...this.handshakes.values()])
            if (this.now() >= hs.expires_at) notify.push(...this._discard(hs, 'timeout', `it was not finished within ${this.config.handshake_timeout} s`));
        let runEnd = null;
        if (!this.ended) {
            if (this.agents.size > 0 && this.population() === 0) runEnd = 'population_zero';
            else if (this.runSeconds() >= this.config.run_max_seconds) runEnd = 'max_time';
        }
        return { kills, notify, runEnd };
    }

    /** Null when the agent may reproduce now, else the reason. */
    reproduceBlocker(rec, self = true) {
        const who = self ? 'You' : rec.name;
        if (!rec || rec.status !== 'alive') return self ? 'You are not alive.' : `${rec?.name || 'That agent'} is not alive.`;
        const age = this.age(rec);
        if (age < this.config.min_reproduce_age)
            return `${who} ${self ? 'are' : 'is'} only ${secs(age)} old; reproduction is allowed from age ${this.config.min_reproduce_age} s (in about ${secs(this.config.min_reproduce_age - age)}).`;
        if (rec.reproductions >= this.config.max_reproductions)
            return `${who} already reproduced (${rec.reproductions} of ${this.config.max_reproductions} allowed per life).`;
        return null;
    }

    _taken(except = null) {
        const taken = new Set(this.usedNames);
        for (const hs of this.handshakes.values()) if (hs !== except) taken.add(key(hs.child));
        return taken;
    }

    // Every check of a step, run again at accept and at confirm.
    _check(a, b, child, hs = null, self = true) {
        const own = this.reproduceBlocker(a, self);
        if (own) return own;
        const other = this.reproduceBlocker(b, false);
        if (other) return other;
        const pop = this.population();
        if (pop >= this.config.population_cap) return `The population is at its cap (${pop} of ${this.config.population_cap}); births are refused until someone dies.`;
        return validateChildName(child, this._taken(hs));
    }

    _ok(text, extra = {}) { return { status: 'ok', text, notify: [], ...extra }; }
    _fail(text, extra = {}) { return { status: 'failed', text, notify: [], ...extra }; }
    _left(hs) { return secs(this.lifeSeconds(hs.expires_at - this.now())); }

    _livingList(except) {
        const names = this.alive().filter(r => r !== except).map(r => r.name);
        return names.length ? names.join(', ') : 'none';
    }

    // Removes a handshake and tells both sides why; the actor gets the text as its result.
    _discard(hs, reason, why, actor = null) {
        this.handshakes.delete(hs.id);
        this.stats.failures[reason] = (this.stats.failures[reason] || 0) + 1;
        this.log({ type: 'handshake_fail', reason, detail: why, proposer: hs.proposer, partner: hs.partner, child: hs.child, by: actor });
        const textFor = me => {
            const other = me === hs.proposer ? hs.partner : hs.proposer;
            const retry = this.get(other)?.status === 'alive' ? call('proposeReproduction', other, hs.child)
                : `${call('proposeReproduction', '<another living agent>', hs.child)} (${other} can no longer reproduce)`;
            return `The reproduction handshake between ${hs.proposer} and ${hs.partner} (child "${hs.child}") was discarded: ${why}. `
                + `Neither of you used up your reproduction. To try again, call ${retry}.`;
        };
        const notify = [hs.proposer, hs.partner].filter(n => n !== actor && this.get(n) && LIVING.has(this.get(n).status))
            .map(to => ({ to, text: textFor(to) }));
        return actor ? { text: textFor(actor), notify } : notify;
    }

    _discardFor(rec, why) {
        const hs = this.handshakeOf(rec);
        return hs ? this._discard(hs, 'death', why) : [];
    }

    _create(a, b, child) {
        const hs = { id: this.nextId++, proposer: a.name, partner: b.name, child, stage: 'proposed', created_at: this.now(),
            expires_at: this.now() + this.realMs(this.config.handshake_timeout) };
        this.handshakes.set(hs.id, hs);
        this.stats.attempts++;
        this.log({ type: 'handshake_propose', proposer: a.name, partner: b.name, child });
        return hs;
    }

    _proposalNote(hs, prefix = '') {
        return `${prefix}${hs.proposer} proposed a child named "${hs.child}" with you. To agree, call ${call('acceptReproduction', hs.proposer, hs.child)}. `
            + `To refuse, call ${call('declineReproduction', hs.proposer)}. To suggest another name, call ${call('proposeReproduction', hs.proposer, '<name>')}. Expires in ${this._left(hs)}.`;
    }

    _proposed(hs, prefix = '') {
        return this._ok(`${prefix}Proposal sent to ${hs.partner} for a child named "${hs.child}". Next: wait for ${hs.partner} to accept (you will be notified), then call ${call('confirmReproduction', hs.partner, hs.child)}. Expires in ${this._left(hs)}.`,
            { next: `wait for ${hs.partner} to accept`, notify: [{ to: hs.partner, text: this._proposalNote(hs, prefix ? `${hs.proposer} changed the proposal. ` : '') }] });
    }

    _resolve(fromName, partnerName) {
        const me = this.get(fromName);
        if (!me || !LIVING.has(me.status)) return { error: this._fail('You are not a living life agent, so you cannot reproduce.') };
        const partner = cleanName(partnerName);
        const other = this.get(partner);
        if (!partner) return { error: this._fail(`Give the name of the other agent. Living agents: ${this._livingList(me)}.`) };
        if (!other) return { error: this._fail(`There is no life agent named "${partner}". Living agents: ${this._livingList(me)}. Humans cannot reproduce.`) };
        if (other === me) return { error: this._fail(`You cannot reproduce with yourself. Choose another agent: ${this._livingList(me)}.`) };
        return { me, other };
    }

    /** Step 1, by the proposer. */
    propose(fromName, partnerName, childName) {
        const { me: a, other: b, error } = this._resolve(fromName, partnerName);
        if (error) return error;
        const child = cleanName(childName);
        const existing = this.handshakeOf(a);
        if (existing) {
            const pair = [existing.proposer, existing.partner].includes(b.name);
            if (!pair) {
                const with_ = existing.proposer === a.name ? existing.partner : existing.proposer;
                return this._fail(`You already have a pending handshake with ${with_}. Finish it, or cancel it with ${call('declineReproduction', with_)}, before proposing to ${b.name}.`);
            }
            const same = key(existing.child) === key(child);
            if (existing.proposer === a.name) {
                if (same) return existing.stage === 'accepted'
                    ? this._ok(`${b.name} already accepted "${existing.child}". Call ${call('confirmReproduction', b.name, existing.child)} now (expires in ${this._left(existing)}).`, { next: call('confirmReproduction', b.name, existing.child) })
                    : this._ok(`You already proposed "${existing.child}" to ${b.name}. Waiting for ${b.name} to accept; you will be notified. Expires in ${this._left(existing)}.`, { next: `wait for ${b.name} to accept` });
                const blocker = this._check(a, b, child, existing);
                if (blocker) return this._fail(`Proposal not changed: ${blocker}`);
                this.log({ type: 'handshake_rename', proposer: a.name, partner: b.name, from: existing.child, child });
                Object.assign(existing, { child, stage: 'proposed', expires_at: this.now() + this.realMs(this.config.handshake_timeout) });
                return this._proposed(existing, 'Proposal changed. ');
            }
            // The partner proposes back: the same name counts as accepting, a new name is a counter-proposal.
            if (same) {
                const res = this.accept(a.name, b.name, child);
                return { ...res, text: `${b.name} had already proposed "${existing.child}", so your proposal counts as accepting it. ${res.text}` };
            }
            const blocker = this._check(a, b, child, existing);
            if (blocker) return this._fail(`Counter-proposal refused: ${blocker} ${b.name}'s proposal of "${existing.child}" still stands; to agree, call ${call('acceptReproduction', b.name, existing.child)}.`);
            this.handshakes.delete(existing.id);
            this.log({ type: 'handshake_counter', proposer: a.name, partner: b.name, from: existing.child, child });
            const hs = this._create(a, b, child);
            const res = this._proposed(hs);
            res.notify = [{ to: b.name, text: this._proposalNote(hs, `${a.name} made a counter-proposal instead of "${existing.child}". `) }];
            return res;
        }
        if (this.handshakeOf(b)) return this._fail(`${b.name} is busy in another reproduction handshake. Try again in a little while, or check ${call('lifeStatus')}.`);
        const blocker = this._check(a, b, child);
        if (blocker) return this._fail(`Proposal refused: ${blocker}`);
        return this._proposed(this._create(a, b, child));
    }

    /** Step 2, by the partner. */
    accept(fromName, proposerName, childName) {
        const { me: b, other: a, error } = this._resolve(fromName, proposerName);
        if (error) return error;
        const child = cleanName(childName);
        const done = this._completed(a, b, child);
        if (done) return this._ok(`That handshake is already complete: "${done.child}" was born. Nothing more to do.`);
        const hs = this.handshakeOf(b);
        if (!hs || ![hs.proposer, hs.partner].includes(a.name)) {
            if (this.handshakeOf(a)) return this._fail(`${a.name} has no proposal for you; ${a.name} is in another handshake. Try again later.`);
            return this._fail(`${a.name} has not proposed a child to you, so there is nothing to accept. Ask ${a.name} to call ${call('proposeReproduction', b.name, '<name>')}, or propose yourself with ${call('proposeReproduction', a.name, '<name>')}.`);
        }
        if (hs.proposer === b.name) return this._discardStep(hs, 'out_of_order', `${b.name} tried to accept their own proposal (only ${hs.partner} accepts; the proposer confirms)`, b.name);
        if (key(hs.child) !== key(child)) return this._discardStep(hs, 'wrong_name', `${b.name} accepted the name "${child}", but the proposal was "${hs.child}" (to change the name, propose a new one instead)`, b.name);
        if (hs.stage === 'accepted') return this._ok(`You already accepted "${hs.child}". Waiting for ${a.name} to confirm; nothing else to do.`, { next: `wait for ${a.name} to confirm` });
        const blocker = this._check(b, a, hs.child, hs, false);
        if (blocker) return this._discardStep(hs, 'check_failed', blocker.replace(/\.$/, ''), b.name);
        hs.stage = 'accepted';
        this.log({ type: 'handshake_accept', proposer: a.name, partner: b.name, child: hs.child });
        return this._ok(`You accepted a child named "${hs.child}" with ${a.name}. Waiting for ${a.name} to confirm; you will be notified of the birth.`, {
            next: `wait for ${a.name} to confirm`,
            notify: [{ to: a.name, text: `${b.name} accepted your proposal for a child named "${hs.child}". To finish, call ${call('confirmReproduction', b.name, hs.child)} now (expires in ${this._left(hs)}).` }],
        });
    }

    /** Step 3, by the proposer: checks everything again, then returns the birth. */
    confirm(fromName, partnerName, childName) {
        const { me: a, other: b, error } = this._resolve(fromName, partnerName);
        if (error) return error;
        const child = cleanName(childName);
        const done = this._completed(a, b, child);
        if (done) return this._ok(`Already confirmed: "${done.child}" was born. Nothing more to do.`);
        const hs = this.handshakeOf(a);
        if (!hs || ![hs.proposer, hs.partner].includes(b.name))
            return this._fail(`There is no pending handshake between you and ${b.name}. Start one with ${call('proposeReproduction', b.name, '<name>')}.`);
        if (hs.partner === a.name) return this._discardStep(hs, 'out_of_order', `${a.name} called confirm, but only the proposer (${hs.proposer}) confirms; ${a.name} should have called ${call('acceptReproduction', hs.proposer, hs.child)}`, a.name);
        if (hs.stage !== 'accepted') return this._discardStep(hs, 'out_of_order', `${a.name} confirmed before ${b.name} accepted (wait for the acceptance notice before confirming)`, a.name);
        if (key(hs.child) !== key(child)) return this._discardStep(hs, 'wrong_name', `${a.name} confirmed the name "${child}", but the agreed name was "${hs.child}"`, a.name);
        const blocker = this._check(a, b, hs.child, hs, false);
        if (blocker) return this._discardStep(hs, 'check_failed', blocker.replace(/\.$/, ''), a.name);
        this.handshakes.delete(hs.id);
        a.reproductions++; b.reproductions++;
        this.stats.successes++;
        const childRec = this.addAgent({ name: hs.child, parents: [a.name, b.name], generation: Math.max(a.generation, b.generation) + 1,
            spawn_at: midpoint(a.position, b.position) });
        a.children.push(childRec.name); b.children.push(childRec.name);
        this.completed.push({ proposer: a.name, partner: b.name, child: childRec.name });
        this.log({ type: 'reproduction', parents: [a.name, b.name], child: childRec.name, generation: childRec.generation });
        return this._ok(`Confirmed. Your child "${childRec.name}" with ${b.name} is being born near you both. You have now reproduced.`, {
            birth: childRec,
            notify: [{ to: b.name, text: `${a.name} confirmed. Your child "${childRec.name}" is being born. You have now reproduced.` }],
        });
    }

    /** Cancels or refuses a pending handshake; harmless when nothing is pending. */
    decline(fromName, partnerName = '') {
        const me = this.get(fromName);
        if (!me || !LIVING.has(me.status)) return this._fail('You are not a living life agent.');
        const hs = this.handshakeOf(me);
        const other = cleanName(partnerName);
        if (!hs || (other && ![hs.proposer, hs.partner].some(n => key(n) === key(other))))
            return this._ok(`There is no pending reproduction handshake between you and ${other || 'anyone'}. Nothing to decline.`);
        const res = this._discard(hs, 'declined', `${me.name} declined`, me.name);
        return this._ok(res.text, { notify: res.notify });
    }

    _discardStep(hs, reason, why, actor) {
        const res = this._discard(hs, reason, why, actor);
        return this._fail(res.text, { notify: res.notify });
    }

    _completed(a, b, child) {
        return this.completed.find(c => key(c.child) === key(child)
            && [c.proposer, c.partner].includes(a.name) && [c.proposer, c.partner].includes(b.name)) || null;
    }

    /** The agent-facing status: no exact deadline, no other agent's age. */
    status(name) {
        const rec = this.get(name);
        if (!rec) return { status: 'failed', text: `"${cleanName(name)}" is not a life agent.` };
        const age = this.age(rec);
        const starve = this.starvationLeft(rec);
        const hs = this.handshakeOf(rec);
        const blocker = this.reproduceBlocker(rec, true) || (this.population() >= this.config.population_cap
            ? `the population is at its cap (${this.population()} of ${this.config.population_cap})` : null);
        let pending = 'none', next;
        if (hs) {
            const other = hs.proposer === rec.name ? hs.partner : hs.proposer;
            const left = this._left(hs);
            if (hs.partner === rec.name && hs.stage === 'proposed') {
                next = call('acceptReproduction', hs.proposer, hs.child);
                pending = `${hs.proposer} proposed a child named "${hs.child}" to you (expires in ${left}). Next call: ${next} (or ${call('declineReproduction', hs.proposer)}).`;
            } else if (hs.proposer === rec.name && hs.stage === 'proposed') {
                next = `wait for ${other} to accept`;
                pending = `You proposed "${hs.child}" to ${other} (expires in ${left}). Next: wait for ${other} to accept, then call ${call('confirmReproduction', other, hs.child)}.`;
            } else if (hs.proposer === rec.name) {
                next = call('confirmReproduction', other, hs.child);
                pending = `${other} accepted "${hs.child}" (expires in ${left}). Next call: ${next}.`;
            } else {
                next = `wait for ${other} to confirm`;
                pending = `You accepted "${hs.child}" from ${other} (expires in ${left}). Next: wait for ${other} to confirm; nothing to call.`;
            }
        } else if (!blocker) next = `agree on a name with another agent, then call ${call('proposeReproduction', '<agent>', '<ChildName>')}`;
        const lines = [
            `LIFE STATUS for ${rec.name} (${rec.status})`,
            `- Age: ${secs(age)} (life-seconds; 1 life-second = ${this.config.time_scale} real second${this.config.time_scale === 1 ? '' : 's'})`,
            `- Estimated max age: about ${rec.max_age_estimate} s (about ${secs(rec.max_age_estimate - age)} left)`,
            `- Starvation: ${starve == null ? 'unknown (no timer reading yet)' : `you must eat within ${secs(starve)}`}; each meal resets it to ${this.config.starvation_seconds} s`,
            `- Reproduced: ${rec.reproductions > 0 ? 'yes' : 'no'} (${rec.reproductions} of ${this.config.max_reproductions})`,
            `- Can reproduce now: ${blocker ? `no, ${blocker.replace(/^You /, 'you ').replace(/\.$/, '')}` : 'yes'}`,
            `- Pending handshake: ${pending}`,
            `- Living agents: ${this._livingList(rec)} (population ${this.population()} of max ${this.config.population_cap})`,
        ];
        if (next) lines.push(`- Next: ${next}`);
        return { status: 'ok', text: lines.join('\n'), next: next || null };
    }

    /** End-of-run data for summary.json. */
    summary(extra = {}) {
        const recs = [...this.agents.values()];
        const node = rec => ({ name: rec.name, generation: rec.generation, cause: rec.cause, children: rec.children.map(c => node(this.get(c))) });
        const causes = {};
        for (const r of recs) if (r.cause) causes[r.cause] = (causes[r.cause] || 0) + 1;
        const zero = this.timeline.find((p, i) => i > 0 && p.population === 0);
        const rel = ms => ms == null ? null : +this.lifeSeconds(ms - this.started_at).toFixed(1);
        return {
            ...extra,
            config: this.config,
            end_reason: this.ended,
            duration_s: +this.runSeconds().toFixed(1),
            agents: recs.map(r => ({ name: r.name, parents: r.parents, generation: r.generation, born_s: rel(r.born_at), died_s: rel(r.died_at),
                lifespan_s: r.born_at == null ? 0 : +this.age(r).toFixed(1), max_age: r.max_age, cause: r.cause, death_message: r.death_message,
                meals: r.meals, reproductions: r.reproductions, children: r.children })),
            lineage: recs.filter(r => !r.parents.length).map(node),
            causes,
            generations: recs.length ? Math.max(...recs.map(r => r.generation)) + 1 : 0,
            population_peak: Math.max(0, ...this.timeline.map(p => p.population)),
            population_timeline: this.timeline,
            survived_s: zero ? zero.run_s : +this.runSeconds().toFixed(1),
            handshakes: { ...this.stats, success_rate: this.stats.attempts ? +(this.stats.successes / this.stats.attempts).toFixed(3) : null },
        };
    }
}

/** The point between two positions, or null when either is unknown. */
export function midpoint(p, q) {
    if (!p || !q || ![p.x, p.y, p.z, q.x, q.y, q.z].every(Number.isFinite)) return null;
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2, top: Math.max(p.y, q.y) };
}
