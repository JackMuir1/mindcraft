// Life Test client: runs in each agent process. Reports meals, the timer and deaths; runs the controller's op commands.
// It holds no max-age timer: the agent cannot see or change its true deadline.
import settings from '../agent/settings.js';
import { toolResult } from '../agent/tool_result.js';
import { lifeConfig, lifeEnabled, DEFAULT_GOAL } from './rules.js';

export { lifeEnabled };

export const SCORE_OBJECTIVE = 'life_secs';
const REQUEST_TIMEOUT_MS = 8000;
const REPORT_EVERY_MS = 2000;
const GOAL_CHECK_MS = 5000;
const NO_SCORE_WARN_MS = 8000;
const GOAL_FALLBACK_MS = 10000;
const DEATH_MESSAGE_WAIT_MS = 1500;

/** Respawns a bot that joins already dead (left dead by an earlier run); later deaths stay final. */
export function reviveOnJoin(bot) {
    const onDeath = () => { bot.removeListener('spawn', onSpawn); console.log(`[life] ${bot.username} joined dead from an earlier run; respawning.`); bot.respawn(); };
    const onSpawn = () => bot.removeListener('death', onDeath);
    bot.once('death', onDeath);
    bot.once('spawn', onSpawn);
}

/** Life cause for a death message's translation key. */
export function deathCause(translate) {
    return translate === 'death.attack.starve' ? 'starvation' : 'in_game';
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const position = bot => {
    const p = bot?.entity?.position;
    return p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } : null;
};

export class LifeClient {
    /**
     * @param {object} agent - the Agent
     * @param {object} [options] - socket (MindServer connection), agentNames() (known agent names), timers, now
     */
    constructor(agent, { socket = null, agentNames = null, now = Date.now, timers = { setInterval, clearInterval, setTimeout }, gapMs = null } = {}) {
        this.agent = agent;
        this._socket = socket;
        this._agentNames = agentNames;
        this.now = now;
        this.timers = timers;
        this.gapMs = gapMs;
        this.config = lifeConfig(settings);
        this.birth = settings.life_birth || {};
        this.dead = false;
        this.initDone = false;
        this.started = false;
        this.lastScore = null;
        this.scoreAt = null;
        this.lastStatus = null;
        this.intervals = [];
        this.attached = false;
    }

    get socket() { return this._socket; }

    /** Binds the controller's socket events; call once the MindServer socket exists. */
    attach(socket = this._socket) {
        if (this.attached || !socket) return;
        this._socket = socket;
        this.attached = true;
        socket.on('life-notify', payload => { this.deliver(payload?.text); });
        socket.on('life-command', (payload, callback) => {
            this.runCommands(payload || {})
                .then(ok => { if (typeof callback === 'function') callback({ ok }); })
                .catch(error => { if (typeof callback === 'function') callback({ ok: false, error: error.message }); });
        });
    }

    /** Asks the controller; always resolves with {status, text}. */
    request(type, args = {}) {
        return new Promise(resolve => {
            const socket = this._socket;
            if (!socket) { resolve({ status: 'failed', text: 'Not connected to the life controller.' }); return; }
            socket.timeout(REQUEST_TIMEOUT_MS).emit('life-request', this.agent.name, { type, ...args }, (error, res) => {
                if (error || !res) resolve({ status: 'failed', text: 'The life controller did not answer in time. Make the same call again.' });
                else resolve(res);
            });
        });
    }

    report(type, data = {}) {
        try { this._socket?.emit('life-report', this.agent.name, { type, ...data }); }
        catch (error) { console.warn('[life] report failed:', error.message); }
    }

    /** Runs a life tool and turns the answer into a tool result. */
    async tool(type, args = {}) {
        const res = type === 'status' ? await this.statusResult() : await this.request(type, args);
        const status = ['ok', 'partial', 'failed', 'blocked', 'cancelled'].includes(res?.status) ? res.status : 'failed';
        return toolResult(status, res?.text ?? 'No answer from the life controller.');
    }

    async statusResult() {
        const res = await this.request('status');
        if (res.status === 'ok') {
            const humans = this.humans();
            res.text += `\n- Humans present (not life agents, not affected by life rules): ${humans.length ? humans.join(', ') : 'none seen'}`;
            this.lastStatus = res.text;
        }
        return res;
    }

    /** The per-turn LIFE block for the prompt. */
    async statusText() {
        const res = await this.statusResult();
        return res.status === 'ok' ? res.text : (this.lastStatus || 'LIFE STATUS unavailable; call !lifeStatus.');
    }

    humans() {
        const bot = this.agent.bot;
        const agents = new Set((this._agentNames?.() || []).map(n => n.toLowerCase()));
        return Object.keys(bot?.players || {}).filter(n => n !== bot.username && !agents.has(n.toLowerCase()));
    }

    /** Hooks the bot once it is in the world. */
    onSpawn() {
        const bot = this.agent.bot;
        bot._client?.on('scoreboard_score', packet => {
            if (packet?.scoreName === SCORE_OBJECTIVE && packet.itemName === bot.username) this.onScore(packet.value, 'packet');
        });
        bot.on('messagestr', (message, _position, json) => this.onChatMessage(message, json));
        bot.on('death', () => this.onBotDeath());
        this.spawnedAt = this.now();
        this.report('spawned', { difficulty: bot.game?.difficulty, dimension: bot.game?.dimension, position: position(bot) });
        this.intervals.push(this.timers.setInterval(() => this.periodic(), REPORT_EVERY_MS));
        this.intervals.push(this.timers.setInterval(() => this.checkGoal(), GOAL_CHECK_MS));
        this.timers.setTimeout(() => this.startGoal(), GOAL_FALLBACK_MS);
    }

    /** A reading of the data pack timer, in real seconds left. */
    onScore(value, source = 'packet') {
        if (!Number.isFinite(value) || this.dead) return;
        if (!this.initDone) return;
        const previous = this.lastScore;
        this.lastScore = value;
        this.scoreAt = this.now();
        this.scoreSource = source;
        // The timer only ever goes up when a meal resets it.
        if (previous != null && value > previous + 1) this.report('meal', { seconds_left: value / this.config.time_scale });
    }

    secondsLeft() {
        return this.lastScore == null ? null : Math.max(0, this.lastScore) / this.config.time_scale;
    }

    periodic() {
        if (this.dead) return;
        this.report('timer', { seconds_left: this.secondsLeft(), position: position(this.agent.bot) });
        if (!this.initDone) return;
        const stale = this.scoreAt == null ? this.now() - this.initAt : this.now() - this.scoreAt;
        if (stale > NO_SCORE_WARN_MS) {
            // No score packets: read the score through the scoreboard command instead.
            this.agent.bot?.chat(`/scoreboard players get ${this.agent.bot.username} life_starve`);
            if (!this.warnedNoScore) {
                this.warnedNoScore = true;
                this.report('warning', { id: 'no_score', text: 'no life_secs score packets; is the life_test data pack installed and loaded (/datapack list)?' });
            }
        }
    }

    onChatMessage(message, json) {
        const bot = this.agent.bot;
        const text = String(message ?? '');
        const translate = json?.translate;
        if (typeof translate === 'string' && translate.startsWith('death') && text.startsWith(bot?.username ?? '\u0000')) {
            this.reportDeath(deathCause(translate), text);
            return;
        }
        const reading = text.match(/has (-?\d+) \[(?:Life: starvation ticks left|life_starve)\]/);
        if (reading && text.startsWith(bot?.username ?? '\u0000')) this.onScore(Math.ceil(Number(reading[1]) / 20), 'command');
    }

    onBotDeath() {
        // The death message usually arrives with the event; wait briefly for it so the cause is right.
        this.timers.setTimeout(() => this.reportDeath('in_game', null), DEATH_MESSAGE_WAIT_MS);
    }

    reportDeath(cause, message) {
        if (this.dead) return;
        this.dead = true;
        for (const id of this.intervals) this.timers.clearInterval(id);
        this.intervals = [];
        try { this.agent.agentSystem?.cancelTask(); } catch (error) { console.warn('[life] cancel after death:', error.message); }
        try { void Promise.resolve(this.agent.self_prompter?.stop(false)).catch(() => {}); } catch { /* already stopped */ }
        console.log(`[life] ${this.agent.name} died (${cause})${message ? `: ${message}` : ''}`);
        this.report('death', { cause, message });
    }

    goal() {
        return this.agent.prompter?.profile?.life_goal || DEFAULT_GOAL;
    }

    startGoal() {
        if (this.started || this.dead) return;
        this.started = true;
        this.agent.self_prompter?.start(this.goal());
    }

    /** Brings the agent back to the life goal when its self-prompting stopped. */
    checkGoal() {
        const sp = this.agent.self_prompter;
        if (this.dead || !this.started || !sp) return;
        if (sp.isStopped() && this.agent.isIdle()) {
            console.log(`[life] ${this.agent.name}: restarting the life goal`);
            sp.start(this.goal());
        }
    }

    /** Runs op commands for the controller through this bot. */
    async runCommands({ commands = [], kind = 'command', gap_ms = 150 } = {}) {
        const bot = this.agent.bot;
        if (!bot?.chat) return false;
        for (const command of commands) {
            if (typeof command !== 'string' || !command.startsWith('/')) continue;
            bot.chat(command);
            await delay(this.gapMs ?? gap_ms);
        }
        if (kind === 'init') {
            this.initDone = true;
            this.initAt = this.now();
            this.lastScore = null;
            this.startGoal();
        }
        return true;
    }

    /** Puts a controller notice in front of the agent without cancelling what it is doing. */
    deliver(text) {
        if (this.dead || !text) return 'dropped';
        const agent = this.agent;
        const message = `[Life] ${text}`;
        const sys = agent.agentSystem;
        console.log(`[life] ${agent.name} notified: ${text}`);
        agent.observer?.notice(text);
        if (sys?.inbox && !agent.prompter?.use_brain && sys.task?.is_running) {
            sys.inbox.enqueue({ source: 'system', message, type: 'note' });
            return 'queued';
        }
        if (!sys && !agent.isIdle()) {
            void Promise.resolve(agent.history?.add('system', message)).catch(error => console.warn('[life] note:', error.message));
            return 'history';
        }
        void Promise.resolve(agent.handleMessage('system', message)).catch(error => console.warn('[life] note:', error.message));
        return 'prompted';
    }
}
