// Observer chat: shows the researcher what agents say to each other, think and do. It only changes the display.
import settings from './settings.js';
import { lifeEnabled, LIFE_ACTION_NAMES } from '../life/rules.js';

export const OBSERVER_LEVELS = ['off', 'speech', 'reasoning', 'full'];
const RANK = Object.fromEntries(OBSERVER_LEVELS.map((level, i) => [level, i]));
// A chat command packet holds at most 256 characters, and mineflayer never splits a command.
const MAX_COMMAND = 256;
const MAX_PIECES = 3;
const LIFE_RESULTS = new Set(LIFE_ACTION_NAMES.map(n => n.slice(1)));
// Calls whose content is already shown another way.
const HIDDEN_CALLS = new Set(['startConversation']);

const STYLE = {
    thought: { prefix: '', color: 'gray', italic: true },
    status: { prefix: '', color: 'dark_gray', italic: true },
    tool: { prefix: '» ', color: 'dark_aqua' },
    result: { prefix: '« ', color: 'gray' },
    failure: { prefix: '« ', color: 'red' },
    notice: { prefix: '[Life] ', color: 'gold' },
};

/** The observer level for a profile: auto is full in life mode and off otherwise. */
export function observerLevel(profile = {}, s = settings) {
    const value = profile?.observer_chat ?? s?.observer_chat ?? 'auto';
    if (value === 'auto') return lifeEnabled(s) ? 'full' : 'off';
    if (value === true) return 'full';
    if (value === false || value == null) return 'off';
    if (!(value in RANK)) {
        console.warn(`observer_chat must be one of auto, ${OBSERVER_LEVELS.join(', ')}; got ${JSON.stringify(value)}. Using off.`);
        return 'off';
    }
    return value;
}

const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim();

/** A tool call as name("a", 2). */
export function formatCall(call) {
    const args = call?.arguments && typeof call.arguments === 'object' ? Object.values(call.arguments) : [];
    return `${call?.name ?? 'tool'}(${args.map(a => JSON.stringify(a)).join(', ')})`;
}

/** The /tellraw commands that show one line, each within the command length limit. */
export function tellrawCommands(name, kind, text, { target = '@a', max = MAX_COMMAND, pieces = MAX_PIECES } = {}) {
    const style = STYLE[kind] || STYLE.status;
    const build = body => `/tellraw ${target} ` + JSON.stringify({ text: `[${name}] `, color: 'dark_aqua',
        extra: [{ text: body, color: style.color, ...(style.italic ? { italic: true } : {}) }] });
    const fits = body => build(body).length <= max;
    // Largest prefix of rest (plus suffix) whose command fits.
    const longest = (rest, suffix) => {
        let lo = 0, hi = rest.length;
        while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(rest.slice(0, mid) + suffix)) lo = mid; else hi = mid - 1; }
        return lo;
    };
    const commands = [];
    let rest = style.prefix + oneLine(text);
    while (rest && commands.length < pieces) {
        if (fits(rest)) { commands.push(build(rest)); break; }
        const last = commands.length === pieces - 1;
        let n = longest(rest, last ? '…' : '');
        if (n === 0) break;
        const space = rest.lastIndexOf(' ', n);
        if (!last && space > n * 0.6) n = space;
        commands.push(build(rest.slice(0, n).trimEnd() + (last ? '…' : '')));
        rest = rest.slice(n).trimStart();
    }
    return commands;
}

export class Observer {
    /**
     * @param {object} agent - the Agent (name, bot)
     * @param {object} [options] - level, output(name, text) for the MindServer UI, log for the console
     */
    constructor(agent, { level = observerLevel(agent?.prompter?.profile), output = null, log = console.log } = {}) {
        this.agent = agent;
        this.level = level;
        this.output = output;
        this.log = log;
    }

    at(level) { return RANK[this.level] >= RANK[level]; }
    get on() { return this.level !== 'off'; }
    get speech() { return this.at('speech'); }

    /** Shows a line in game (gray /tellraw), in the UI and in the console log. */
    show(kind, text) {
        const line = oneLine(text);
        if (!line || !this.on) return false;
        const name = this.agent?.name ?? 'agent';
        if (kind !== 'tool') this.log(`[observer] ${name} ${kind}: ${line}`);
        try { this.output?.(name, `(${kind}) ${line}`); } catch (error) { console.warn('Observer output failed:', error.message); }
        const bot = this.agent?.bot;
        if (bot?.chat && settings.chat_ingame !== false) {
            const targets = settings.only_chat_with?.length ? settings.only_chat_with : ['@a'];
            try {
                for (const target of targets) for (const command of tellrawCommands(name, kind, line, { target })) bot.chat(command);
            } catch (error) { console.warn('Observer chat failed:', error.message); }
        }
        return true;
    }

    /** The model's text next to its tool calls. */
    thought(text) { return this.at('reasoning') && this.show('thought', text); }

    /** A generated progress line; at full level the tool lines already say it. */
    status(text) { return this.level === 'reasoning' && this.show('status', text); }

    toolCall(call) { return this.at('full') && !HIDDEN_CALLS.has(call?.name) && this.show('tool', formatCall(call)); }

    /** Failures, and the outcome of the life handshake tools. */
    toolResult(call, result = {}) {
        if (!this.at('full')) return false;
        const text = `${call?.name ?? 'tool'}: ${result.text ?? result.status}`;
        if (['failed', 'blocked'].includes(result.status)) return this.show('failure', text);
        if (LIFE_RESULTS.has(call?.name)) return this.show('result', text);
        return false;
    }

    /** A notice from the life controller. */
    notice(text) { return this.at('full') && this.show('notice', text); }
}
