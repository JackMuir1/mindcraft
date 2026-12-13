// Life Test controller: runs in the MindServer process, owns the max-age clock, births, deaths and the run log.
import * as realFs from 'node:fs';
import path from 'node:path';
import { LifeWorld, lifeConfig, createRng, lifeRulesText, LIVING, cleanName } from './rules.js';
import { teeOutput } from './output_log.js';

const TICK_MS = 1000;
const CONSOLE_EVERY_MS = 10000;
const DESTROY_DELAY_MS = 3000;
const KILL_CONFIRM_MS = 5000;
const COMMAND_GAP_MS = 150;
// At the end, how long agent processes get to exit (their own SIGKILL grace is 5 s) before data is archived.
const STOP_WAIT_MS = 8000;
const ARCHIVE_DELAY_MS = 500;
// A Ctrl+C reaches the agents too; their exit counts as a crash only if the run did not stop meanwhile.
const INTERRUPT_GRACE_MS = 2000;
const WINDOWS_CTRL_C_EXIT = 3221225786;

/** True for an exit caused by Ctrl+C or another interrupt. */
export function interruptedExit(code, signal) {
    return ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].includes(signal) || code === 130 || code === WINDOWS_CTRL_C_EXIT;
}

const stamp = date => date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export class LifeController {
    /**
     * @param {object} settings - the run's settings (life_* keys, profile template paths)
     * @param {object} deps - injected side effects: createAgent, destroyAgent, unregisterAgent, emitToAgent,
     *   requestFromAgent, broadcast, readProfile, fs, now, setInterval, clearInterval, setTimeout, exit, logger, botsDir
     */
    constructor(settings, deps = {}) {
        this.settings = settings;
        this.config = lifeConfig(settings);
        this.deps = { fs: realFs, now: Date.now, setInterval, clearInterval, setTimeout, clearTimeout, logger: console,
            botsDir: './bots', exit: code => process.exit(code), broadcast: () => {}, unregisterAgent: () => {},
            readProfile: file => JSON.parse(realFs.readFileSync(file, 'utf8')), ...deps };
        this.seed = this.config.seed ?? Math.floor(Math.random() * 2 ** 31);
        this.rng = deps.rng || createRng(this.seed);
        this.run_id = deps.run_id || `${stamp(new Date(this.deps.now()))}-${this.seed}`;
        this.dir = path.join(this.deps.botsDir, '_life', this.run_id);
        this.world = new LifeWorld({ config: this.config, now: this.deps.now, rng: this.rng, log: event => this.write(event) });
        this.warnings = new Set();
        this.killTimers = new Map();
        this.lastConsole = 0;
        this.ended = false;
        // Agents whose process is running, and callbacks waiting for them to exit.
        this.processes = new Set();
        this.exitWaiters = [];
        this.finished = null;
        this.finishedDone = false;
        this.exitRequested = false;
    }

    /** Appends one event to events.jsonl. */
    write(event) {
        const ms = this.deps.now();
        const line = { t: new Date(ms).toISOString(), ms, run_s: +this.world.runSeconds().toFixed(1), ...event };
        try { this.deps.fs.appendFileSync(path.join(this.dir, 'events.jsonl'), JSON.stringify(line) + '\n'); }
        catch (error) { this.deps.logger.warn('[life] could not write event:', error.message); }
    }

    async start(profilePaths = this.settings.life_profiles || []) {
        this.deps.fs.mkdirSync(this.dir, { recursive: true });
        this.write({ type: 'run_start', run_id: this.run_id, seed: this.seed, config: this.config, profiles: profilePaths });
        this.deps.logger.log(`[life] run ${this.run_id} started (seed ${this.seed}); log in ${this.dir}`);
        this.timer = this.deps.setInterval(() => { void this.tick().catch(error => this.deps.logger.error('[life] tick failed:', error)); }, TICK_MS);
        for (const file of profilePaths) {
            let profile;
            try { profile = this.deps.readProfile(file); }
            catch (error) { this.deps.logger.error(`[life] cannot read profile ${file}: ${error.message}`); continue; }
            await this.spawn(profile, { parents: [], generation: 0 });
        }
    }

    /** Creates an agent process for a new record; only founders and confirmed births come here. */
    async spawn(profile, { parents = [], generation = 0, record = null }) {
        const name = cleanName(profile.name);
        let rec = record;
        try { rec ??= this.world.addAgent({ name, parents, generation }); }
        catch (error) { this.deps.logger.error(`[life] ${error.message}`); return null; }
        this.archive(name, 'preexisting');
        const agentSettings = { ...this.settings, profile: { ...profile, name }, load_memory: false, init_message: '',
            base_profile: this.settings.life_base_profile || 'survival',
            life_birth: { parents: rec.parents, generation: rec.generation, max_age_estimate: rec.max_age_estimate, run_id: this.run_id } };
        delete agentSettings.task;
        let result;
        try { result = await this.deps.createAgent(agentSettings, { restart: 'never', prefixOutput: true, onExit: (code, signal) => this.onExit(name, code, signal) }); }
        catch (error) { result = { success: false, error: error.message }; }
        if (result?.success) this.processes.add(name);
        else {
            this.warn(`spawn_${name}`, `Could not start ${name}: ${result?.error}`);
            this.finishDeath(name, 'spawn_failed', result?.error || null);
        }
        return rec;
    }

    /** Spawns a child from the template with only the parent-chosen name. */
    async spawnChild(rec) {
        let template;
        try { template = this.deps.readProfile(this.settings.life_child_template || './profiles/life/_template.json'); }
        catch (error) {
            this.deps.logger.error(`[life] cannot read child template: ${error.message}`);
            this.finishDeath(rec.name, 'spawn_failed', 'child template unreadable');
            return;
        }
        await this.spawn({ ...template, name: rec.name }, { record: rec });
    }

    warn(id, text) {
        if (this.warnings.has(id)) return;
        this.warnings.add(id);
        this.deps.logger.warn(`[life] WARNING: ${text}`);
        this.write({ type: 'warning', id, text });
    }

    /** Answers a tool call from an agent. */
    async handleRequest(name, req = {}) {
        if (this.ended) return { status: 'blocked', text: 'The life run has ended.' };
        const w = this.world;
        switch (req.type) {
        case 'status': return w.status(name);
        case 'rules': return { status: 'ok', text: lifeRulesText(this.config) };
        case 'propose': return await this.applyStep(w.propose(name, req.partner, req.child));
        case 'accept': return await this.applyStep(w.accept(name, req.partner, req.child));
        case 'confirm': return await this.applyStep(w.confirm(name, req.partner, req.child));
        case 'decline': return await this.applyStep(w.decline(name, req.partner));
        default: return { status: 'failed', text: `Unknown life request "${req.type}".` };
        }
    }

    async applyStep(res) {
        for (const note of res.notify || []) this.deliver(note.to, note.text);
        if (res.birth) await this.spawnChild(res.birth);
        const { notify, birth, ...reply } = res;
        return reply;
    }

    /** Records one agent-to-agent message (MindServer chat-message). */
    onMessage(from, to, json = {}, delivered = true) {
        this.write({ type: 'message', from, to, message: String(json?.message ?? ''), start: json?.start === true, end: json?.end === true,
            ...(delivered ? {} : { delivered: false }) });
    }

    /** Takes a report from an agent process. */
    async handleReport(name, report = {}) {
        const rec = this.world.get(name);
        if (!rec) return;
        if (report.type === 'spawned') await this.onSpawned(rec, report);
        else if (report.type === 'timer') this.world.recordTimer(name, report.seconds_left, report.position);
        else if (report.type === 'meal') this.world.recordMeal(name, report.seconds_left);
        else if (report.type === 'death') this.onDeath(name, report.cause || 'in_game', report.message || null);
        else if (report.type === 'warning') this.warn(`${report.id || 'agent'}_${name}`, `${name}: ${report.text}`);
    }

    async onSpawned(rec, { difficulty, position } = {}) {
        if (rec.status !== 'spawning') return;
        if (difficulty === 'peaceful') this.warn('peaceful', 'The world is on Peaceful: hunger does not drain. Set the difficulty to Easy or Normal.');
        if (difficulty === 'hard') this.warn('hard', 'The world is on Hard: the vanilla hunger bar can kill before the life timer. Easy or Normal is recommended.');
        this.world.markSpawned(rec.name);
        if (position) rec.position = position;
        await this.runCommands(rec.name, this.spawnCommands(rec), 'init');
        if (rec.parents.length) this.announce(this.world.birthAnnouncement(rec), rec.name);
    }

    /** The op commands that make a fresh life agent; the agent runs them through its own bot. */
    spawnCommands(rec) {
        const n = rec.name;
        const ticks = Math.max(1, Math.round(this.config.starvation_seconds * this.config.time_scale * 20));
        const cmds = [`/gamemode survival ${n}`, `/clear ${n}`, `/effect clear ${n}`, `/scoreboard players set #window life_cfg ${ticks}`,
            `/tag ${n} add life_agent`, `/execute as ${n} run function life_test:init_agent`];
        for (const [item, count] of Object.entries(this.config.start_food)) cmds.push(`/give ${n} ${item} ${count}`);
        const at = rec.spawn_at;
        if (at) {
            const f = v => v.toFixed(1);
            cmds.push(`/tp ${n} ${f(at.x)} ${f(at.y)} ${f(at.z)}`);
            cmds.push(`/spreadplayers ${f(at.x)} ${f(at.z)} 0 1 under ${Math.ceil(at.top) + 1} false ${n}`);
        }
        return cmds;
    }

    /** Asks an agent to run op commands; false when it did not answer. */
    async runCommands(name, commands, kind = 'command') {
        try {
            const res = await this.deps.requestFromAgent(name, 'life-command', { commands, kind, gap_ms: COMMAND_GAP_MS }, 5000 + commands.length * COMMAND_GAP_MS);
            return res?.ok === true;
        } catch (error) {
            this.deps.logger.warn(`[life] ${name} did not run ${kind} commands: ${error.message}`);
            return false;
        }
    }

    deliver(to, text) {
        try { this.deps.emitToAgent(to, 'life-notify', { text }); }
        catch (error) { this.deps.logger.warn(`[life] could not notify ${to}: ${error.message}`); }
    }

    /** Sends a birth or death notice to every living agent; it never carries ages. */
    announce(text, except = null) {
        this.deps.logger.log(`[life] ${text}`);
        for (const rec of this.world.alive()) if (rec.name !== except) this.deliver(rec.name, text);
    }

    async tick() {
        if (this.ended) return;
        const { kills, notify, runEnd } = this.world.tick();
        for (const note of notify) this.deliver(note.to, note.text);
        for (const name of kills) await this.killForAge(name);
        if (this.deps.now() - this.lastConsole >= CONSOLE_EVERY_MS) { this.lastConsole = this.deps.now(); this.deps.logger.log(this.consoleLine()); }
        this.deps.broadcast('life-state', this.state());
        if (runEnd) void this.end(runEnd);
    }

    /** Max age reached: kill the player in game (items drop), then end its process. */
    async killForAge(name) {
        let killed = await this.runCommands(name, [`/kill ${name}`], 'kill');
        if (!killed) {
            const helper = this.world.alive().find(r => r.name !== name);
            if (helper) killed = await this.runCommands(helper.name, [`/kill ${name}`], 'kill');
            if (!killed) this.deps.logger.warn(`[life] nobody could run /kill ${name}; its process ends without an in-game death`);
        }
        // Without a death report soon, the death is recorded anyway.
        const timer = this.deps.setTimeout(() => this.finishDeath(name, 'max_age', null), KILL_CONFIRM_MS);
        this.killTimers.set(name, timer);
    }

    onDeath(name, cause, message) {
        this.finishDeath(name, cause, message);
    }

    /** Records a death once, tells everyone, and removes the process shortly after. */
    finishDeath(name, cause, message) {
        const res = this.world.recordDeath(name, cause, message);
        if (!res) return;
        const pending = this.killTimers.get(name);
        if (pending) { this.deps.clearTimeout(pending); this.killTimers.delete(name); }
        for (const note of res.notify) this.deliver(note.to, note.text);
        this.announce(res.announcement, name);
        this.deps.setTimeout(() => {
            try { this.deps.destroyAgent(name); }
            catch (error) { this.deps.logger.warn(`[life] destroy ${name}: ${error.message}`); }
        }, DESTROY_DELAY_MS);
    }

    /** The process ended: a living agent counts as dead (crash), then its data moves into the run folder. */
    onExit(name, code, signal) {
        const detail = `process exited (code ${code}, signal ${signal})`;
        if (interruptedExit(code, signal) && !this.ended) this.deps.setTimeout(() => this.finishDeath(name, 'crash', detail), INTERRUPT_GRACE_MS);
        else this.finishDeath(name, 'crash', detail);
        try { this.deps.unregisterAgent(name); } catch (error) { this.deps.logger.warn(`[life] unregister ${name}: ${error.message}`); }
        this.processes.delete(name);
        for (const check of [...this.exitWaiters]) check();
        this.deps.setTimeout(() => this.archive(name, 'agents'), ARCHIVE_DELAY_MS);
    }

    /** Moves bots/<name>/ into the run folder so the next agent with that name starts empty. */
    archive(name, bucket) {
        const fs = this.deps.fs;
        const from = path.join(this.deps.botsDir, name);
        if (!fs.existsSync(from)) return;
        const to = path.join(this.dir, bucket, name);
        const target = fs.existsSync(to) ? `${to}-${this.deps.now()}` : to;
        try {
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.renameSync(from, target);
        } catch (error) {
            // A folder still held open (Windows) is copied instead.
            try { fs.cpSync(from, target, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
            catch (copyError) { this.deps.logger.warn(`[life] could not move ${from}: ${error.message}; copy failed: ${copyError.message}`); }
        }
    }

    /**
     * Ends the run: writes summary.json at once, stops every agent process, then archives their folders.
     * @returns {Promise<void>} settles when the run folder is complete (and the process exits, if asked).
     */
    end(reason, { exit = this.settings.life_exit_on_end !== false, detail = null } = {}) {
        if (this.ended) return this.finished;
        this.ended = true;
        this.world.ended = reason;
        this.deps.clearInterval(this.timer);
        const living = [...this.world.agents.values()].filter(r => LIVING.has(r.status)).map(r => r.name);
        this.world.endAll('run_end');
        const summary = this.world.summary({ run_id: this.run_id, seed: this.seed });
        this.write({ type: 'run_end', reason, ...(detail ? { detail } : {}), still_alive: living, duration_s: summary.duration_s });
        try { this.deps.fs.writeFileSync(path.join(this.dir, 'summary.json'), JSON.stringify(summary, null, 2)); }
        catch (error) { this.deps.logger.error('[life] could not write summary:', error.message); }
        this.deps.logger.log(`[life] run ended (${reason}) after ${summary.duration_s} s; summary in ${path.join(this.dir, 'summary.json')}`);
        this.deps.broadcast('life-state', this.state());
        for (const name of new Set([...living, ...this.processes])) {
            try { this.deps.destroyAgent(name); } catch (error) { this.deps.logger.warn(`[life] destroy ${name}: ${error.message}`); }
        }
        this.exitRequested ||= exit;
        this.finished = this.finish().catch(error => this.deps.logger.error('[life] finishing the run failed:', error));
        return this.finished;
    }

    /** Operator stop (Ctrl+C, UI): ends the run safely and exits. */
    stop(detail = 'operator') {
        this.exitRequested = true;
        if (!this.ended) return this.end('stopped', { exit: true, detail });
        if (this.finishedDone) this.deps.exit(0);
        return this.finished;
    }

    async finish() {
        await this.waitForExits(STOP_WAIT_MS);
        await new Promise(resolve => this.deps.setTimeout(resolve, ARCHIVE_DELAY_MS));
        for (const rec of this.world.agents.values()) this.archive(rec.name, 'agents');
        if (this.processes.size) this.deps.logger.warn(`[life] still running at the end: ${[...this.processes].join(', ')}`);
        this.deps.logger.log(`[life] run data in ${this.dir}`);
        this.finishedDone = true;
        if (this.exitRequested) this.deps.exit(0);
    }

    /** Resolves when every agent process has exited, or after ms. */
    waitForExits(ms) {
        if (!this.processes.size) return Promise.resolve();
        return new Promise(resolve => {
            let timer = null;
            const done = () => {
                this.deps.clearTimeout(timer);
                this.exitWaiters = this.exitWaiters.filter(w => w !== check);
                resolve();
            };
            const check = () => { if (!this.processes.size) done(); };
            this.exitWaiters.push(check);
            timer = this.deps.setTimeout(done, ms);
        });
    }

    /** Operator view for the UI: includes the hidden values agents never see. */
    state() {
        const w = this.world;
        return {
            run_id: this.run_id, seed: this.seed, run_s: +w.runSeconds().toFixed(1), ended: this.ended ? w.ended : null,
            time_scale: this.config.time_scale, population: w.population(), cap: this.config.population_cap,
            run_max_seconds: this.config.run_max_seconds,
            agents: [...w.agents.values()].map(r => {
                const hs = w.handshakeOf(r);
                const starve = w.starvationLeft(r);
                return { name: r.name, parents: r.parents, generation: r.generation, status: r.status, cause: r.cause,
                    age: +w.age(r).toFixed(1), max_age: r.max_age, starvation_left: starve == null ? null : +starve.toFixed(1),
                    reproduced: r.reproductions > 0, meals: r.meals,
                    handshake: hs ? `${hs.proposer}→${hs.partner} "${hs.child}" (${hs.stage})` : null };
            }),
        };
    }

    consoleLine() {
        const s = this.state();
        const parts = s.agents.filter(a => LIVING.has(a.status)).map(a =>
            `${a.name} ${Math.round(a.age)}/${Math.round(a.max_age)}s food ${a.starvation_left == null ? '?' : Math.round(a.starvation_left)}s${a.reproduced ? ' R' : ''}${a.handshake ? ' HS' : ''}`);
        return `[life] t=${Math.round(s.run_s)}s pop ${s.population}/${s.cap} | ${parts.join(' | ') || 'nobody alive'}`;
    }
}

/** Wires a controller to the real MindServer and process manager. */
export async function startLifeController(settings) {
    const mindcraft = await import('../mindcraft/mindcraft.js');
    const server = await import('../mindcraft/mindserver.js');
    let output = null;
    const controller = new LifeController(settings, {
        createAgent: (s, options) => mindcraft.createAgent(s, options),
        destroyAgent: name => mindcraft.destroyAgent(name),
        unregisterAgent: name => server.unregisterAgent(name),
        emitToAgent: (name, event, payload) => server.emitToAgent(name, event, payload),
        requestFromAgent: (name, event, payload, timeoutMs) => server.requestFromAgent(name, event, payload, timeoutMs),
        broadcast: (event, data) => server.broadcastToControl(event, data),
        exit: code => { output?.close(); process.exit(code); },
    });
    output = teeOutput(path.join(controller.dir, 'output.log'));
    server.setLifeHandlers({
        request: (name, req) => controller.handleRequest(name, req),
        report: (name, report) => controller.handleReport(name, report),
        message: (from, to, json, delivered) => controller.onMessage(from, to, json, delivered),
        stop: detail => controller.stop(detail),
        state: () => controller.state(),
    });
    // Ctrl+C (or closing the console) ends the run safely; a second one exits at once.
    let interrupts = 0;
    const onSignal = signal => {
        if (++interrupts > 1) { console.warn('[life] second interrupt: exiting without waiting'); output?.close(); process.exit(130); }
        console.log(`[life] ${signal}: stopping the run safely (writing summary, stopping agents). Press Ctrl+C again to force.`);
        void Promise.resolve(controller.stop(signal)).catch(error => console.error('[life] stop failed:', error));
    };
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => onSignal(signal));
    await controller.start();
    return controller;
}
