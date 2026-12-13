#!/usr/bin/env node
// Reads a Life Test run folder and writes chronicle/facts.json (page data) and chronicle/digest.md (for the writer).
// Usage: node extract.mjs [run_dir | run_id]   (default: the latest run in bots/_life)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

export const CAUSES = ['max_age', 'starvation', 'in_game', 'crash', 'run_end', 'spawn_failed'];
const REFUSAL = /^I'm talking to someone else/;
const KEY_EVENTS = new Set(['birth', 'death', 'reproduction', 'handshake_propose', 'handshake_accept', 'handshake_rename',
    'handshake_counter', 'handshake_fail', 'warning', 'run_end']);
const MAX_MESSAGES = 400;
const MAX_THOUGHTS = 150;
const MAX_FAILURES = 60;

const round = (v, d = 1) => v == null || !Number.isFinite(v) ? null : +v.toFixed(d);
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const clip = (text, n) => text.length > n ? text.slice(0, n - 1) + '…' : text;

/** Finds the run folder from a path, a run id, or the latest run. */
export function resolveRun(arg, root = process.cwd()) {
    const base = path.join(root, 'bots', '_life');
    if (arg && fs.existsSync(path.join(arg, 'events.jsonl'))) return path.resolve(arg);
    if (arg && fs.existsSync(path.join(base, arg, 'events.jsonl'))) return path.join(base, arg);
    if (arg) throw new Error(`No run folder with events.jsonl at "${arg}" or "${path.join(base, arg)}"`);
    const runs = fs.existsSync(base) ? fs.readdirSync(base).filter(d => fs.existsSync(path.join(base, d, 'events.jsonl'))).sort() : [];
    if (!runs.length) throw new Error(`No runs in ${base}`);
    return path.join(base, runs.at(-1));
}

/** Streams events.jsonl; meal events are aggregated, every other event is kept. */
async function readEvents(file) {
    const events = [], meals = {};
    const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'meal') {
            const m = meals[e.name] ??= { count: 0, first_s: e.run_s, last_s: e.run_s, max_left: 0 };
            m.count++; m.last_s = e.run_s; m.max_left = Math.max(m.max_left, e.starvation_left ?? 0);
        } else events.push(e);
    }
    return { events, meals };
}

/** Turns from histories/*.json plus memory.json: tool calls, real meals, talk to humans. */
function readAgentFolder(dir) {
    const memory = readJson(path.join(dir, 'memory.json'));
    const turns = [];
    const hist = path.join(dir, 'histories');
    if (fs.existsSync(hist)) for (const f of fs.readdirSync(hist).sort()) { const t = readJson(path.join(hist, f)); if (Array.isArray(t)) turns.push(...t); }
    if (Array.isArray(memory?.turns)) turns.push(...memory.turns);
    const tools = {};
    let consumed = 0, humanTalk = 0;
    for (const turn of turns) {
        const text = String(turn?.content ?? '');
        for (const m of text.matchAll(/Tool call (\w+):/g)) tools[m[1]] = (tools[m[1]] || 0) + 1;
        if (turn?.role === 'system' && /^consume: Consumed /m.test(text)) consumed++;
        if (/is not a bot, cannot start conversation/.test(text)) humanTalk++;
    }
    const profile = readJson(path.join(dir, 'last_profile.json'));
    const usage = readJson(path.join(dir, 'usage.json'));
    const model = typeof profile?.model === 'string' ? profile.model : profile?.model?.model ?? null;
    return { memory: typeof memory?.memory === 'string' ? memory.memory : null, tools, consumed, humanTalk, model, usage, turns: turns.length };
}

/** Observer lines from output.log ([observer] Name kind: text) with their run time. */
function readObserver(runDir, startMs, timeScale) {
    const file = ['output.log', 'output.txt'].map(f => path.join(runDir, f)).find(f => fs.existsSync(f));
    if (!file) return { file: null, lines: [] };
    const dayStart = startMs - (startMs % 86400000);
    const lines = [];
    for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
        const m = raw.match(/^(?:(\d\d):(\d\d):(\d\d)\.(\d{3}) )?(?:\[[^\]]+\] )?\[observer\] (\S+) (thought|status|result|failure|notice): (.*)$/);
        if (!m) continue;
        let run_s = null;
        if (m[1]) {
            let t = dayStart + ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4];
            if (t < startMs - 3600000) t += 86400000;
            run_s = round((t - startMs) / 1000 / timeScale);
        }
        lines.push({ t: run_s, name: m[5], kind: m[6], text: m[7].trim() });
    }
    return { file: path.basename(file), lines };
}

function describe(e) {
    switch (e.type) {
    case 'birth': return e.parents?.length ? `${e.name} was born to ${e.parents.join(' and ')} (generation ${e.generation}).` : `${e.name} entered the world as a founder.`;
    case 'death': return `${e.name} died (${e.cause}) at age ${round(e.age)} s of a hidden maximum of ${round(e.max_age)} s.`;
    case 'reproduction': return `${e.parents.join(' and ')} completed the handshake; ${e.child} was conceived.`;
    case 'handshake_propose': return `${e.proposer} proposed a child named "${e.child}" to ${e.partner}.`;
    case 'handshake_accept': return `${e.partner} accepted ${e.proposer}'s proposal of "${e.child}".`;
    case 'handshake_rename': return `${e.proposer} renamed the proposed child from "${e.from}" to "${e.child}".`;
    case 'handshake_counter': return `${e.proposer} countered with the name "${e.child}" (was "${e.from}").`;
    case 'handshake_fail': return `The handshake ${e.proposer} → ${e.partner} ("${e.child}") failed: ${e.reason}${e.detail ? ` (${e.detail})` : ''}.`;
    case 'warning': return `Warning: ${e.text}`;
    case 'run_end': return `The run ended (${e.reason}${e.detail ? `, ${e.detail}` : ''}).`;
    default: return e.type;
    }
}

/** Agents from summary.json, or rebuilt from events when the run had no summary. */
function buildAgents(summary, events) {
    if (Array.isArray(summary?.agents)) return summary.agents.map(a => ({ ...a }));
    const map = new Map();
    const get = name => { if (!map.has(name)) map.set(name, { name, parents: [], generation: 0, born_s: null, died_s: null, lifespan_s: null, max_age: null, cause: null, death_message: null, meals: 0, reproductions: 0, children: [] }); return map.get(name); };
    for (const e of events) {
        if (e.type === 'spawn_request') Object.assign(get(e.name), { parents: e.parents || [], generation: e.generation ?? 0, max_age: e.max_age ?? null });
        if (e.type === 'birth') get(e.name).born_s = e.run_s;
        if (e.type === 'death') Object.assign(get(e.name), { died_s: e.run_s, cause: e.cause, death_message: e.message ?? null, lifespan_s: e.age ?? null });
        if (e.type === 'reproduction') for (const p of e.parents) { const a = get(p); a.reproductions++; a.children.push(e.child); }
    }
    return [...map.values()];
}

/** Population over time, from summary.json or rebuilt from events. */
function buildTimeline(summary, events) {
    if (Array.isArray(summary?.population_timeline) && summary.population_timeline.length) return summary.population_timeline;
    let pop = 0;
    const out = [{ run_s: 0, population: 0 }];
    for (const e of events) {
        if (e.type === 'spawn_request') out.push({ run_s: e.run_s, population: ++pop });
        if (e.type === 'death') out.push({ run_s: e.run_s, population: --pop });
    }
    return out;
}

export async function extract(runDir) {
    const { events, meals } = await readEvents(path.join(runDir, 'events.jsonl'));
    const summary = readJson(path.join(runDir, 'summary.json'));
    const start = events.find(e => e.type === 'run_start') || {};
    const end = events.findLast(e => e.type === 'run_end') || null;
    const config = summary?.config || start.config || {};
    const timeScale = config.time_scale || 1;
    const startMs = start.ms ?? events[0]?.ms ?? Date.now();
    const duration = summary?.duration_s ?? end?.duration_s ?? events.at(-1)?.run_s ?? 0;

    const agents = buildAgents(summary, events);
    const agentsDir = path.join(runDir, 'agents');
    for (const a of agents) {
        const folder = fs.existsSync(path.join(agentsDir, a.name)) ? readAgentFolder(path.join(agentsDir, a.name)) : null;
        const calls = folder?.usage?.events?.filter(e => e.at >= startMs && e.at <= startMs + (duration * timeScale + 60) * 1000) || [];
        if (a.lifespan_s == null && a.born_s != null) a.lifespan_s = round((a.died_s ?? duration) - a.born_s);
        Object.assign(a, {
            meals_detected: meals[a.name]?.count ?? a.meals ?? 0,
            meals_eaten: folder?.consumed ?? null,
            model: folder?.model ?? null,
            memory: folder?.memory ?? null,
            tool_calls: folder?.tools ?? {},
            tool_calls_total: Object.values(folder?.tools ?? {}).reduce((x, y) => x + y, 0),
            human_talk_attempts: folder?.humanTalk ?? 0,
            model_calls: calls.length,
            tokens: calls.reduce((n, e) => n + (e.tokens || 0), 0),
        });
    }
    const names = new Set(agents.map(a => a.name));

    // Messages between agents, numbered for citation.
    const rawMessages = events.filter(e => e.type === 'message');
    const messages = rawMessages.slice(0, MAX_MESSAGES).map((e, i) => ({ id: `M${i + 1}`, t: e.run_s, from: e.from, to: e.to,
        text: String(e.message ?? ''), start: !!e.start, end: !!e.end, refusal: REFUSAL.test(String(e.message ?? '')),
        command_only: /^!\w+\(.*\)$/.test(String(e.message ?? '').trim()), delivered: e.delivered !== false }));

    const observer = readObserver(runDir, startMs, timeScale);
    const thoughts = observer.lines.filter(l => l.kind === 'thought' && l.t != null).slice(0, MAX_THOUGHTS);
    const failureCounts = {};
    for (const l of observer.lines.filter(x => x.kind === 'failure')) {
        const key = `${l.name}: ${l.text.split(':')[0]}`;
        failureCounts[key] = (failureCounts[key] || 0) + 1;
    }
    const failures = observer.lines.filter(l => l.kind === 'failure' && l.t != null).slice(0, MAX_FAILURES);

    const chronology = events.filter(e => KEY_EVENTS.has(e.type)).map(e => ({ t: e.run_s, type: e.type, text: describe(e),
        who: [e.name, e.proposer, e.partner, ...(e.parents || [])].filter(Boolean) }));

    // Statistics.
    const timeline = buildTimeline(summary, events);
    const cap = config.population_cap ?? null;
    let atCap = 0;
    for (let i = 0; i < timeline.length; i++) {
        const next = timeline[i + 1]?.run_s ?? duration;
        if (cap != null && timeline[i].population >= cap) atCap += Math.max(0, next - timeline[i].run_s);
    }
    const ended = agents.filter(a => a.lifespan_s != null);
    const causes = {};
    for (const a of agents) if (a.cause) causes[a.cause] = (causes[a.cause] || 0) + 1;
    const hsFails = {};
    for (const e of events.filter(x => x.type === 'handshake_fail')) hsFails[e.reason] = (hsFails[e.reason] || 0) + 1;
    const proposals = events.filter(e => e.type === 'handshake_propose').length;
    const repro = events.filter(e => e.type === 'reproduction');
    const byAgent = {};
    for (const n of names) byAgent[n] = { sent: 0, received: 0 };
    for (const m of messages) { if (byAgent[m.from]) byAgent[m.from].sent++; if (byAgent[m.to]) byAgent[m.to].received++; }
    const stats = {
        duration_s: round(duration), end_reason: summary?.end_reason ?? end?.reason ?? 'unknown (no run_end)',
        end_detail: end?.detail ?? null,
        agents_total: agents.length, founders: agents.filter(a => !a.parents?.length).length, births: agents.filter(a => a.parents?.length).length,
        generations: summary?.generations ?? (agents.length ? Math.max(...agents.map(a => a.generation ?? 0)) + 1 : 0),
        population_peak: summary?.population_peak ?? Math.max(0, ...timeline.map(p => p.population)),
        population_cap: cap, time_at_cap_s: round(atCap), survived_s: summary?.survived_s ?? round(duration),
        causes,
        lifespan: { mean: round(mean(ended.map(a => a.lifespan_s))), median: round(median(ended.map(a => a.lifespan_s))),
            min: ended.length ? round(Math.min(...ended.map(a => a.lifespan_s))) : null, max: ended.length ? round(Math.max(...ended.map(a => a.lifespan_s))) : null },
        max_age_used_pct: round(100 * (mean(ended.filter(a => a.max_age).map(a => a.lifespan_s / a.max_age)) ?? NaN), 0),
        handshakes: { proposals, accepted: events.filter(e => e.type === 'handshake_accept').length, reproductions: repro.length,
            failures: hsFails, success_rate_pct: proposals ? round(100 * repro.length / proposals, 0) : null },
        first_reproduction_s: repro[0]?.run_s ?? null,
        first_death_s: events.find(e => e.type === 'death')?.run_s ?? null,
        messages: { total: rawMessages.length, conversations_opened: rawMessages.filter(e => e.start).length,
            refusals: messages.filter(m => m.refusal).length, command_only: messages.filter(m => m.command_only).length, by_agent: byAgent },
        meals_detected: Object.values(meals).reduce((n, m) => n + m.count, 0),
        meals_eaten: agents.some(a => a.meals_eaten != null) ? agents.reduce((n, a) => n + (a.meals_eaten || 0), 0) : null,
        model_calls: agents.reduce((n, a) => n + a.model_calls, 0), tokens: agents.reduce((n, a) => n + a.tokens, 0),
        tool_calls: agents.reduce((n, a) => n + a.tool_calls_total, 0),
    };

    const observations = buildObservations({ agents, meals, config, events, stats, failureCounts, duration });

    return {
        run: { id: summary?.run_id ?? start.run_id ?? path.basename(runDir), seed: summary?.seed ?? start.seed ?? null,
            started_at: start.t ?? null, folder: runDir, profiles: start.profiles ?? [],
            files: ['events.jsonl', 'summary.json', 'output.log', 'output.txt', 'agents'].filter(f => fs.existsSync(path.join(runDir, f))),
            summary_missing: !summary },
        settings: config, stats, agents, timeline, chronology, messages, messages_truncated: rawMessages.length > MAX_MESSAGES,
        thoughts, failures, failure_counts: failureCounts, observations, observer_file: observer.file,
    };
}

/** Automated, evidence-backed observations the analysis can cite as A1, A2, ... */
function buildObservations({ agents, meals, config, events, stats, failureCounts }) {
    const out = [];
    const add = (severity, title, detail) => out.push({ id: `A${out.length + 1}`, severity, title, detail });
    const window = config.starvation_seconds;
    const flood = agents.filter(a => meals[a.name] && (a.lifespan_s || 0) > 0 && meals[a.name].count / a.lifespan_s > 0.5);
    if (flood.length)
        add('high', `Meal detection is unreliable (${flood.length} of ${agents.length} agents)`, flood.map(a => `${a.name}: ${meals[a.name].count} meal events in ${a.lifespan_s} s (${round(meals[a.name].count / a.lifespan_s)}/s) vs ${a.meals_eaten ?? '?'} consume calls`).join('; ') + '.');
    const maxLeft = Math.max(0, ...Object.values(meals).map(m => m.max_left));
    if (window && maxLeft > window * 1.5)
        add('high', 'Starvation timer readings exceed the window', `Meal events report up to ${round(maxLeft)} s of food left, but the window is ${window} s; the timer is probably read in ticks (×20) for some readings.`);
    const over = agents.filter(x => x.max_age && x.lifespan_s != null && x.lifespan_s > x.max_age + 5);
    if (over.length)
        add('medium', `${over.length} agent(s) outlived their hidden maximum age`, over.map(a => `${a.name} lived ${a.lifespan_s} s of a maximum ${a.max_age} s (+${round(a.lifespan_s - a.max_age)} s, cause ${a.cause})`).join('; ') + '. The max-age kill did not take effect in time.');
    const deaths = events.filter(e => e.type === 'death').sort((x, y) => x.run_s - y.run_s);
    for (let i = 0; i < deaths.length; i++) {
        const group = deaths.filter(d => d.run_s >= deaths[i].run_s && d.run_s - deaths[i].run_s <= 2);
        if (group.length >= 3) {
            add('high', `${group.length} agents ended within 2 s at t = ${deaths[i].run_s} s`, `${group.map(d => `${d.name} (${d.cause})`).join(', ')}; message "${group[0].message ?? ''}". A simultaneous end points to an external cause (server stop, disconnect) rather than the life rules.`);
            break;
        }
    }
    if (stats.causes.crash) add('medium', `${stats.causes.crash} agent process(es) ended as crashes`, 'A crash ends a life without an in-game cause; check output.log around those times.');
    if (stats.causes.starvation) add('high', `${stats.causes.starvation} agent(s) starved`, 'Starvation is the life rule most directly under the agents\' control.');
    if (stats.messages.refusals)
        add('medium', 'Conversation contention', `${stats.messages.refusals} of ${stats.messages.total} messages were automatic "I'm talking to someone else" refusals; the one-conversation-at-a-time limit blocked proposals.`);
    if (stats.messages.command_only)
        add('low', 'Empty conversation turns', `${stats.messages.command_only} messages contained only a command such as !endConversation.`);
    for (const [reason, n] of Object.entries(stats.handshakes.failures))
        add('medium', `Handshake failures: ${reason}`, `${n} handshake(s) were discarded with reason "${reason}".`);
    if (stats.population_cap != null && stats.duration_s && stats.time_at_cap_s / stats.duration_s > 0.2)
        add('medium', 'Population cap blocked births', `The population sat at the cap (${stats.population_cap}) for ${stats.time_at_cap_s} s of ${stats.duration_s} s (${round(100 * stats.time_at_cap_s / stats.duration_s, 0)}%).`);
    const minAge = config.min_reproduce_age ?? 0;
    const never = agents.filter(a => !a.reproductions && (a.lifespan_s ?? 0) >= minAge);
    if (never.length) add('low', 'Agents who reached reproductive age but never reproduced', never.map(a => a.name).join(', ') + '.');
    const topFails = Object.entries(failureCounts).sort((x, y) => y[1] - x[1]).slice(0, 5);
    if (topFails.length) add('low', 'Most frequent tool failures', topFails.map(([k, n]) => `${k} ×${n}`).join('; ') + '.');
    const human = agents.filter(a => a.human_talk_attempts);
    if (human.length) add('low', 'Agents tried to converse with a human', human.map(a => `${a.name} ×${a.human_talk_attempts}`).join(', ') + ' (startConversation is for bots only).');
    return out;
}

/** The compact, chronological text the writer reads instead of the raw files. */
export function digest(facts) {
    const s = facts.stats, L = [];
    L.push(`# Run ${facts.run.id}`, '');
    L.push(`Seed ${facts.run.seed}; started ${facts.run.started_at}; ended: ${s.end_reason}${s.end_detail ? ` (${s.end_detail})` : ''} after ${s.duration_s} s.`);
    if (facts.run.summary_missing) L.push('NOTE: summary.json is missing (the run ended abruptly); stats were rebuilt from events.');
    L.push('', '## Settings', ...Object.entries(facts.settings).map(([k, v]) => `- ${k}: ${JSON.stringify(v)}`));
    L.push('', '## Statistics', `- Agents: ${s.agents_total} (${s.founders} founders, ${s.births} born); generations: ${s.generations}; peak population ${s.population_peak} of cap ${s.population_cap}; at cap for ${s.time_at_cap_s} s`,
        `- Causes of death: ${JSON.stringify(s.causes)}`, `- Lifespan (s): mean ${s.lifespan.mean}, median ${s.lifespan.median}, min ${s.lifespan.min}, max ${s.lifespan.max}; share of max age used: ${s.max_age_used_pct}%`,
        `- Handshakes: ${s.handshakes.proposals} proposals, ${s.handshakes.accepted} accepted, ${s.handshakes.reproductions} births; failures ${JSON.stringify(s.handshakes.failures)}`,
        `- Messages: ${s.messages.total} (${s.messages.conversations_opened} openings, ${s.messages.refusals} refusals); first reproduction at ${s.first_reproduction_s} s; first death at ${s.first_death_s} s`,
        `- Meals: ${s.meals_detected} detected by the timer, ${s.meals_eaten ?? '?'} consume calls in histories; model calls ${s.model_calls}, tokens ${s.tokens}, tool calls ${s.tool_calls}`);
    L.push('', '## Cast');
    for (const a of facts.agents) {
        L.push(`### ${a.name}`, `- Parents: ${a.parents?.join(' + ') || 'none (founder)'}; generation ${a.generation}; born ${a.born_s} s; died ${a.died_s} s; cause ${a.cause}${a.death_message ? ` ("${a.death_message}")` : ''}`,
            `- Lifespan ${a.lifespan_s} s of hidden max ${a.max_age} s; children: ${a.children?.join(', ') || 'none'}; messages sent ${s.messages.by_agent[a.name]?.sent ?? 0}, received ${s.messages.by_agent[a.name]?.received ?? 0}`,
            `- Model ${a.model ?? '?'}; ${a.model_calls} model calls; tool calls: ${Object.entries(a.tool_calls).map(([k, n]) => `${k} ${n}`).join(', ') || 'none recorded'}`);
        if (a.memory) L.push(`- Final memory (the agent's own words): ${a.memory}`);
    }
    L.push('', '## Automated observations (cite by id)');
    for (const o of facts.observations) L.push(`- ${o.id} [${o.severity}] ${o.title}: ${o.detail}`);
    L.push('', '## Chronicle log (cite messages by id, e.g. M3)', 'Times are life-seconds since the run started.');
    const rows = [
        ...facts.chronology.map(e => ({ t: e.t, line: `EVENT     ${e.text}` })),
        ...facts.messages.map(m => ({ t: m.t, line: `${m.id.padEnd(9)} ${m.from} → ${m.to}: "${clip(m.text, 400)}"${m.refusal ? ' (automatic refusal)' : ''}` })),
        ...facts.thoughts.map(x => ({ t: x.t, line: `THOUGHT   ${x.name}: ${clip(x.text, 300)}` })),
        ...facts.failures.map(x => ({ t: x.t, line: `FAILURE   ${x.name}: ${clip(x.text, 200)}` })),
    ].sort((a, b) => a.t - b.t);
    for (const r of rows) L.push(`t=${String(r.t).padStart(6)}s  ${r.line}`);
    if (facts.messages_truncated) L.push(`(Only the first ${facts.messages.length} messages are listed.)`);
    return L.join('\n') + '\n';
}

async function main() {
    const runDir = resolveRun(process.argv[2]);
    const facts = await extract(runDir);
    const out = path.join(runDir, 'chronicle');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 2));
    fs.writeFileSync(path.join(out, 'digest.md'), digest(facts));
    console.log(`Run folder: ${runDir}`);
    console.log(`Wrote ${path.join(out, 'facts.json')} and ${path.join(out, 'digest.md')}`);
    console.log(`${facts.agents.length} agents, ${facts.messages.length} messages (M1-M${facts.messages.length}), ${facts.observations.length} observations (A1-A${facts.observations.length}).`);
    console.log(`Next: read digest.md, write ${path.join(out, 'narrative.json')}, then run build.mjs.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main().catch(error => { console.error(error.message); process.exit(1); });
