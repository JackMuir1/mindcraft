import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { createModel } from '../src/models/_model_map.js';
import { NoLlm } from '../src/models/no_llm.js';
import { supportsNativeTools } from '../src/models/_tool_request.js';
import { DecisionService } from '../src/agent/decisions.js';
import { setSettings } from '../src/agent/settings.js';
import { checkCommand } from '../.claude/hooks/guard_main_run.mjs';

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-no-llm-'));
const realFetch = globalThis.fetch;
test.before(() => { process.chdir(temporary); });
test.after(() => { process.chdir(root); globalThis.fetch = realFetch; setSettings({}); rmSync(temporary, { recursive: true, force: true }); });

test('createModel returns the offline stub for any provider, without needing a key', async () => {
    setSettings({ smoke_no_llm: true });
    let fetches = 0;
    globalThis.fetch = () => { fetches++; return Promise.reject(new Error('network is off')); };
    for (const api of ['openai', 'anthropic', 'google', 'ollama', 'andy']) {
        const model = createModel({ api, model: 'x' });
        assert.ok(model instanceof NoLlm, api);
        assert.ok(supportsNativeTools(model));
        assert.equal(await model.sendRequest([], 'sys'), '');
        const [text, calls] = await model.sendToolRequest([], 'sys', []);
        assert.equal(text, '');
        assert.deepEqual(calls, []);
        await assert.rejects(model.embed('x'));
    }
    assert.equal(fetches, 0);
});

test('a Prompter built under smoke_no_llm stubs every model and skips embeddings', () => {
    setSettings({ smoke_no_llm: true, base_profile: 'assistant', num_examples: 0, blocked_actions: [], use_xml_prompts: false });
    const agent = { name: 'TestBot', history: { memory: '' }, blocked_actions: [], self_prompter: { isStopped: () => true } };
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'gpt-6-luna', cooldown: 0, use_function_calling: true, brain_model: 'claude-x' });
    for (const role of ['chat', 'brain', 'task', 'rp']) assert.ok(prompter[`${role}_model`] instanceof NoLlm, role);
    assert.equal(prompter.embedding_model, null);
});

test('the decision classifier is disabled under smoke_no_llm', async () => {
    setSettings({ smoke_no_llm: true });
    let calls = 0;
    const service = new DecisionService({}, { enabled: true, provider: 'typesafe', api_key: 'fixture' }, { fetcher: () => { calls++; return Promise.reject(new Error('no')); } });
    assert.equal(service.enabled, false);
    assert.equal(await service.triage('Player', 'hi'), null);
    assert.equal(calls, 0);
});

test('without smoke_no_llm, createModel still builds the real provider', () => {
    setSettings({});
    assert.ok(!(createModel({ api: 'ollama', model: 'x' }) instanceof NoLlm));
});

test('the hook accepts the no-LLM flag as a bounded run but not its negation', () => {
    assert.equal(checkCommand('node main.js --smoke_no_llm'), null);
    assert.equal(checkCommand('node main.js --life --smoke_no_llm --smoke_seconds 20'), null);
    assert.ok(checkCommand('node main.js --smoke_no_llm=false'));
});
