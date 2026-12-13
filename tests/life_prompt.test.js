import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-life-prompt-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });

function prompter(life, profile = {}) {
    setSettings({ base_profile: 'survival', num_examples: 0, blocked_actions: [], use_xml_prompts: false, life_enabled: life,
        life_birth: { parents: [], generation: 0, max_age_estimate: 180 } });
    const agent = { name: 'Adam', history: { memory: '' }, blocked_actions: [], self_prompter: { isStopped: () => true },
        life: { statusText: async () => { await Promise.resolve(); return 'LIFE STATUS for Adam'; } } };
    return new Prompter(agent, { name: 'Adam', model: 'ollama/test', cooldown: 0, use_function_calling: false, ...profile });
}

test('life mode uses the life system prompt with the objective, rules and birth', async () => {
    const p = prompter(true);
    assert.match(p.profile.conversing, /\$LIFE_INTRO/);
    assert.ok(p.stateBlocksIn(p.profile.conversing).includes('$LIFE_STATE'));
    const system = await p.renderSystemPrompt(p.profile.conversing, []);
    assert.match(system, /You were just born: your age is 0 s/);
    assert.match(system, /This goal stays above all others/);
    assert.match(system, /LIFE RULES/);
    assert.match(system, /human operator/);
    assert.doesNotMatch(system, /\$LIFE_|LIFE STATUS for Adam/, 'the per-turn block is sent after the conversation, not in the system prompt');
    assert.equal(await p.replaceStrings('$LIFE_STATE', []), 'LIFE STATUS for Adam');
});

test('life mode off keeps the normal system prompt', () => {
    const p = prompter(false);
    assert.doesNotMatch(p.profile.conversing, /\$LIFE_/);
    assert.ok(!p.stateBlocksIn(p.profile.conversing).includes('$LIFE_STATE'));
});

test('a profile with its own conversing prompt keeps it in life mode', () => {
    assert.equal(prompter(true, { conversing: 'custom $NAME' }).profile.conversing, 'custom $NAME');
});
