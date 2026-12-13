// A tiny interpreter for the commands datapacks/life_test uses, with vanilla scoreboard semantics:
// `scoreboard players operation` creates missing target and source scores as 0; `execute if score` never creates one.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const RETURN = Symbol('return');

export class PackSim {
    constructor(packDir) {
        const dir = path.join(packDir, 'data', 'life_test', 'function');
        this.functions = Object.fromEntries(readdirSync(dir).map(f => [`life_test:${f.replace(/\.mcfunction$/, '')}`,
            readFileSync(path.join(dir, f), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))]));
        this.objectives = new Set();
        this.scores = new Map();
        this.players = new Map();
        this.log = [];
    }

    join(name, { food = 20 } = {}) {
        this.players.set(name, { name, tags: new Set(), effects: new Map(), food, dead: false });
        return this.players.get(name);
    }

    score(holder, objective) { return this.scores.get(`${holder}|${objective}`); }
    has(holder, objective) { return this.scores.has(`${holder}|${objective}`); }
    _set(holder, objective, value) {
        if (!this.objectives.has(objective)) throw new Error(`Unknown objective ${objective}`);
        this.scores.set(`${holder}|${objective}`, value | 0);
    }
    _getOrCreate(holder, objective) {
        if (!this.has(holder, objective)) this._set(holder, objective, 0);
        return this.score(holder, objective);
    }

    /** One game tick: the tick tag runs life_test:tick. */
    tick() { this.call('life_test:tick', null); }
    load() { this.call('life_test:load', null); }

    call(id, self) {
        const lines = this.functions[id];
        if (!lines) throw new Error(`Unknown function ${id}`);
        for (const line of lines) if (this.run(line, self) === RETURN) break;
    }

    _holder(token, self) { return token === '@s' ? self : token; }
    _range(text) {
        const [lo, hi] = text.includes('..') ? text.split('..') : [text, text];
        return [lo === '' ? -Infinity : Number(lo), hi === '' ? Infinity : Number(hi)];
    }
    _matches(holder, objective, range) {
        if (!this.has(holder, objective)) return false;
        const [lo, hi] = this._range(range);
        const v = this.score(holder, objective);
        return v >= lo && v <= hi;
    }
    _selectAgents(selector) {
        if (selector !== '@a[tag=life_agent]') throw new Error(`Unsupported selector ${selector}`);
        return [...this.players.values()].filter(p => p.tags.has('life_agent'));
    }

    /** Runs one command line as `self` (a player name or null); returns RETURN to end the function. */
    run(line, self) {
        const t = line.split(/\s+/);
        if (t[0] === 'execute') return this._execute(t.slice(1), self);
        if (t[0] === 'return') {
            if (t[1] === 'run') this.run(t.slice(2).join(' '), self);
            return RETURN;
        }
        if (t[0] === 'function') { this.call(t[1], self); return; }
        if (t[0] === 'scoreboard') return this._scoreboard(t.slice(1), self);
        const player = this.players.get(self);
        if (t[0] === 'effect' && t[1] === 'give') { player.effects.set(t[3], { duration: t[4], amplifier: Number(t[5]) }); this.log.push(`${self}: ${line}`); return; }
        if (t[0] === 'damage') {
            this.log.push(`${self}: ${line}`);
            if (t[3] === 'minecraft:starve' && Number(t[2]) >= 20 && !player.dead) {
                player.dead = true;
                if (this.objectives.has('life_deaths')) this._set(self, 'life_deaths', this._getOrCreate(self, 'life_deaths') + 1);
            }
            return;
        }
        if (t[0] === 'tag') { const p = this.players.get(this._holder(t[1], self)); t[2] === 'add' ? p.tags.add(t[3]) : p.tags.delete(t[3]); return; }
        if (t[0] === 'advancement') return;
        throw new Error(`Unsupported command: ${line}`);
    }

    _scoreboard(t, self) {
        if (t[0] === 'objectives') {
            if (t[1] === 'add') this.objectives.add(t[2]);
            return;
        }
        const [, sub, rawHolder, objective, arg, rawSource, sourceObjective] = ['players', ...t.slice(1)];
        const holder = this._holder(rawHolder, self);
        if (sub === 'set') return void this._set(holder, objective, Number(arg));
        if (sub === 'add') return void this._set(holder, objective, this._getOrCreate(holder, objective) + Number(arg));
        if (sub === 'remove') return void this._set(holder, objective, this._getOrCreate(holder, objective) - Number(arg));
        if (sub === 'reset') return void this.scores.delete(`${holder}|${objective}`);
        if (sub === 'operation') {
            const source = this._holder(rawSource, self);
            const a = this._getOrCreate(holder, objective), b = this._getOrCreate(source, sourceObjective);
            const ops = { '=': () => b, '+=': () => a + b, '-=': () => a - b, '*=': () => a * b, '/=': () => b === 0 ? a : Math.floor(a / b), '%=': () => a % b };
            return void this._set(holder, objective, ops[arg]());
        }
        throw new Error(`Unsupported scoreboard command: ${t.join(' ')}`);
    }

    _execute(t, self) {
        let i = 0;
        while (i < t.length) {
            const word = t[i];
            if (word === 'run') return this.run(t.slice(i + 1).join(' '), self);
            if (word === 'as') {
                const rest = t.slice(i + 2);
                for (const p of this._selectAgents(t[i + 1])) this._execute(rest, p.name);
                return;
            }
            if (word === 'if' || word === 'unless') {
                const want = word === 'if';
                let ok;
                if (t[i + 1] === 'score') { ok = this._matches(this._holder(t[i + 2], self), t[i + 3], t[i + 5]); i += 6; }
                else if (t[i + 1] === 'entity') { ok = t[i + 2] === '@s[tag=life_agent]' && this.players.get(self)?.tags.has('life_agent'); i += 3; }
                else if (t[i + 1] === 'predicate') { ok = t[i + 2] === 'life_test:has_hunger' && this.players.get(self).effects.has('minecraft:hunger'); i += 3; }
                else throw new Error(`Unsupported condition: ${t.join(' ')}`);
                if (ok !== want) return;
                continue;
            }
            if (word === 'store') {
                // execute store result score <holder> <objective> run data get entity @s foodLevel
                const holder = this._holder(t[i + 3], self), objective = t[i + 4];
                const cmd = t.slice(i + 6).join(' ');
                if (cmd !== 'data get entity @s foodLevel') throw new Error(`Unsupported store: ${cmd}`);
                this._set(holder, objective, this.players.get(self).food);
                return;
            }
            throw new Error(`Unsupported execute part "${word}" in: ${t.join(' ')}`);
        }
    }
}
