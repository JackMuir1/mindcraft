import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Observer, observerLevel, tellrawCommands, formatCall } from '../src/agent/observer.js';
import { ToolNarrator } from '../src/agent/narration.js';
import { setSettings } from '../src/agent/settings.js';
import manager from '../src/agent/conversation.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';

// Parses the text component of a /tellraw command back into plain text.
const shown = command => { const json = JSON.parse(command.replace(/^\/tellraw \S+ /, '')); return json.text + json.extra.map(e => e.text).join(''); };

function fakeObserver(level) {
    const chat = [], logs = [], ui = [];
    const agent = { name: 'Adam', bot: { chat: c => chat.push(c) } };
    const observer = new Observer(agent, { level, log: line => logs.push(line), output: (name, text) => ui.push([name, text]) });
    agent.observer = observer;
    return { agent, observer, chat, logs, ui };
}

test('observer_chat auto is full in life mode and off otherwise; profiles override', () => {
    assert.equal(observerLevel({}, { life_enabled: true }), 'full');
    assert.equal(observerLevel({}, {}), 'off');
    assert.equal(observerLevel({}, { observer_chat: 'speech' }), 'speech');
    assert.equal(observerLevel({ observer_chat: 'reasoning' }, { life_enabled: true, observer_chat: 'off' }), 'reasoning');
    assert.equal(observerLevel({ observer_chat: 'loud' }, {}), 'off');
});

test('tellraw commands stay within the 256 character command limit and keep the whole text when it fits', () => {
    const text = 'We need a free population slot before a child can be born. Are you willing to proceed with Nova once one opens? '.repeat(3);
    const commands = tellrawCommands('Adam', 'thought', text, { pieces: 10 });
    assert.ok(commands.length > 1);
    for (const command of commands) assert.ok(command.length <= 256, `${command.length}: ${command}`);
    const joined = commands.map(c => shown(c).replace('[Adam] ', '')).join(' ');
    assert.equal(joined.replace(/\s+/g, ' '), text.trim());
});

test('tellraw truncates past the piece limit and escapes quotes', () => {
    const commands = tellrawCommands('Eve', 'tool', 'say("a \\"quoted\\" word") '.repeat(40), { pieces: 2 });
    assert.equal(commands.length, 2);
    assert.ok(shown(commands[1]).endsWith('…'));
    assert.ok(shown(commands[0]).startsWith('[Eve] » say("a \\"quoted\\"'));
});

test('levels decide what is shown: full adds tool calls, failures and life results; startConversation is left to speech', () => {
    const full = fakeObserver('full');
    full.observer.toolCall({ name: 'proposeReproduction', arguments: { partner: 'Eve', child: 'Nova' } });
    full.observer.toolCall({ name: 'startConversation', arguments: { player_name: 'Eve', message: 'hi' } });
    full.observer.toolResult({ name: 'proposeReproduction' }, { status: 'ok', text: 'Eve was asked.' });
    full.observer.toolResult({ name: 'collectBlocks' }, { status: 'ok', text: 'Collected.' });
    full.observer.toolResult({ name: 'consume' }, { status: 'failed', text: 'You have no bread.' });
    full.observer.status("I'm working on the next step.");
    assert.deepEqual(full.chat.map(shown), ['[Adam] » proposeReproduction("Eve", "Nova")', '[Adam] « proposeReproduction: Eve was asked.', '[Adam] « consume: You have no bread.']);
    assert.deepEqual(full.ui[0], ['Adam', '(tool) proposeReproduction("Eve", "Nova")']);

    const reasoning = fakeObserver('reasoning');
    reasoning.observer.toolCall({ name: 'consume', arguments: {} });
    reasoning.observer.thought('I should eat before I talk to Eve.');
    reasoning.observer.status("I'm having something to eat.");
    assert.deepEqual(reasoning.chat.map(shown), ['[Adam] I should eat before I talk to Eve.', "[Adam] I'm having something to eat."]);

    const off = fakeObserver('off');
    off.observer.thought('x'); off.observer.toolCall({ name: 'consume', arguments: {} });
    assert.deepEqual(off.chat, []);
    assert.equal(formatCall({ name: 'stats', arguments: {} }), 'stats()');
});

function narratorSetup(level, profile = {}) {
    setSettings({});
    let time = 0;
    const said = [];
    const fake = fakeObserver(level);
    const agent = { ...fake.agent, bot: Object.assign(new EventEmitter(), { chat: fake.agent.bot.chat }), observer: fake.observer,
        prompter: { profile: { tool_narration: 'periodic', tool_narration_every: 1, ...profile } },
        routeResponse: (source, text) => { said.push([source, text]); return Promise.resolve(); } };
    fake.observer.agent = agent;
    const narrator = new ToolNarrator(agent, 'Eve', { now: () => time, interval: 0 });
    return { narrator, said, chat: fake.chat, advance: ms => { time += ms; } };
}

test('under observer chat, filler narration is display-only and never sent to the other bot', async () => {
    const { narrator, said, chat } = narratorSetup('reasoning', { tool_narration_every: 3 });
    const call = { name: 'searchSkills', arguments: {} };
    for (let i = 0; i < 3; i++) { await narrator.assistant('', { hasCalls: true }); await narrator.beforeTool(call); await narrator.afterTool({ status: 'ok', text: 'ok' }, call); }
    assert.deepEqual(said, []);
    assert.deepEqual(chat.map(shown), ["[Adam] I'm working out the next step."]);
    narrator.close();
});

test('under observer chat, model text that is not spoken is shown as a thought, unfiltered; replies and questions are still spoken', async () => {
    const { narrator, said, chat } = narratorSetup('reasoning', { tool_narration_every: 5 });
    await narrator.assistant('I will call collectBlocks for oak_log first.', { hasCalls: true });
    await narrator.assistant('Will you name the child Nova?', { hasCalls: true, question: true });
    await narrator.assistant('Done.');
    assert.deepEqual(chat.map(shown), ['[Adam] I will call collectBlocks for oak_log first.']);
    assert.deepEqual(said.map(s => s[1]), ['Will you name the child Nova?', 'Done.']);
    narrator.close();
});

test('without an observer the narrator behaves as before', async () => {
    setSettings({});
    const said = [];
    const agent = { bot: new EventEmitter(), prompter: { profile: { tool_narration: 'all' } },
        routeResponse: (source, text) => { said.push(text); return Promise.resolve(); } };
    const narrator = new ToolNarrator(agent, 'Player', { now: () => 0, interval: 0 });
    await narrator.assistant('I am gathering wood.', { hasCalls: true });
    assert.deepEqual(said, ['I am gathering wood.']);
    narrator.close();
});

test('the opening message of a bot conversation is mirrored to chat under observer chat', async t => {
    setSettings({ chat_bot_messages: false });
    const emitted = [], opened = [];
    const previous = serverProxy.socket;
    serverProxy.socket = { emit: (...args) => emitted.push(args) };
    t.after(() => { serverProxy.socket = previous; manager._stopMonitor(); manager.convos = {}; manager.activeConversation = null; });
    const agent = { name: 'Adam', observer: { speech: true }, self_prompter: { isActive: () => false }, isIdle: () => true,
        openChat: message => { opened.push(message); return Promise.resolve(); } };
    manager.initAgent(agent);
    manager.updateAgents([{ name: 'Adam', in_game: true }, { name: 'Eve', in_game: true }]);
    manager.convos = {};
    await manager.startConversation('Eve', 'We need a free population slot before a child can be born.');
    assert.deepEqual(opened, ['(To Eve) We need a free population slot before a child can be born.']);
    assert.equal(emitted[0][0], 'chat-message');

    agent.observer = { speech: false };
    manager.convos = {};
    await manager.startConversation('Eve', 'hidden');
    assert.equal(opened.length, 1);
});
