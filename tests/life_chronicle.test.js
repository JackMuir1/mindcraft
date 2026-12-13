import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extract, digest, resolveRun } from '../.claude/skills/life-chronicle/scripts/extract.mjs';
import { validateNarrative, render } from '../.claude/skills/life-chronicle/scripts/build.mjs';

const TEMPLATE = readFileSync(new URL('../.claude/skills/life-chronicle/template.html', import.meta.url), 'utf8');

// A small run folder with no summary.json (an abrupt end), a meal flood and a hostile message.
function fixture(t) {
    const root = mkdtempSync(path.join(tmpdir(), 'chronicle-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'bots', '_life', '20261212-100000-7');
    mkdirSync(path.join(dir, 'agents', 'Adam', 'histories'), { recursive: true });
    const t0 = Date.UTC(2026, 11, 12, 10);
    const ev = (run_s, type, extra) => JSON.stringify({ t: new Date(t0 + run_s * 1000).toISOString(), ms: t0 + run_s * 1000, run_s, type, ...extra });
    const lines = [
        ev(0, 'run_start', { run_id: '20261212-100000-7', seed: 7, config: { time_scale: 1, starvation_seconds: 90, population_cap: 3, min_reproduce_age: 30, max_age_range: [150, 210] }, profiles: ['a.json'] }),
        ev(0, 'spawn_request', { name: 'Adam', parents: [], generation: 0, max_age: 160 }),
        ev(0, 'spawn_request', { name: 'Eve', parents: [], generation: 0, max_age: 200 }),
        ev(10, 'birth', { name: 'Adam', parents: [], generation: 0 }),
        ev(10, 'birth', { name: 'Eve', parents: [], generation: 0 }),
        ev(20, 'message', { from: 'Adam', to: 'Eve', message: 'Shall we name our child Mira?', start: true, end: false }),
        ev(21, 'message', { from: 'Eve', to: 'Adam', message: "I'm talking to someone else, try again later. !endConversation(\"Adam\")", start: false, end: true }),
        ev(22, 'message', { from: 'Eve', to: 'Adam', message: 'Yes </script><b>Mira</b>', start: true, end: false }),
        ...Array.from({ length: 200 }, (_, i) => ev(30 + i * 0.1, 'meal', { name: 'Adam', meals: i + 1, starvation_left: 1700 })),
        ev(40, 'handshake_propose', { proposer: 'Eve', partner: 'Adam', child: 'Mira' }),
        ev(42, 'reproduction', { parents: ['Eve', 'Adam'], child: 'Mira', generation: 1 }),
        ev(42, 'spawn_request', { name: 'Mira', parents: ['Eve', 'Adam'], generation: 1, max_age: 170 }),
        ev(50, 'birth', { name: 'Mira', parents: ['Eve', 'Adam'], generation: 1 }),
        ev(60, 'death', { name: 'Adam', cause: 'starvation', age: 50, max_age: 160 }),
        ev(60.5, 'death', { name: 'Eve', cause: 'crash', age: 50.5, max_age: 200 }),
        ev(61, 'death', { name: 'Mira', cause: 'crash', age: 11, max_age: 170 }),
    ];
    writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n') + '\n');
    writeFileSync(path.join(dir, 'agents', 'Adam', 'memory.json'), JSON.stringify({ memory: 'Adam wanted a child named Mira.', turns: [
        { role: 'assistant', content: 'Tool call consume: {"item_name":"bread"}' }, { role: 'system', content: 'consume: Consumed bread.\n' }] }));
    writeFileSync(path.join(dir, 'agents', 'Adam', 'histories', 'h.json'), JSON.stringify([{ role: 'assistant', content: 'Tool call lifeStatus: {}' }]));
    writeFileSync(path.join(dir, 'agents', 'Adam', 'last_profile.json'), JSON.stringify({ name: 'Adam', model: { model: 'gpt-6-luna' } }));
    return { root, dir };
}

const narrative = () => ({
    title: 'The Short Reign', preface: ['A brief world.'],
    chapters: [{ title: 'Courtship', from_s: 0, to_s: 40, paragraphs: ['Adam asked.', 'Eve agreed.'], sources: ['M1'] },
        { title: 'The End', paragraphs: ['All ended.', 'Quickly.'] }],
    notable_moments: [{ t: 20, kind: 'first', title: 'First word', text: 'Adam spoke.', source: 'M1' },
        { t: 42, kind: 'birth', title: 'Mira', text: 'Conceived.' }, { t: 60, kind: 'death', title: 'Adam starves', text: 'Hunger.' }],
    figures: [{ name: 'Adam', epithet: 'the Hungry', portrait: 'He asked first.' }],
    analysis: { overview: 'Hunger and crashes.', findings: [
        { title: 'Starvation', impact: 'high', evidence: 'Adam starved.', recommendation: 'Eat sooner.', observations: ['A1'] },
        { title: 'Crashes', impact: 'medium', evidence: 'Two crashes.', recommendation: 'Check logs.' }] },
});

test('extract rebuilds a run without summary.json and flags the measurement problems', async t => {
    const { root, dir } = fixture(t);
    assert.equal(resolveRun(undefined, root), dir);
    const facts = await extract(dir);
    assert.equal(facts.run.summary_missing, true);
    assert.deepEqual(facts.agents.map(a => [a.name, a.cause, a.generation]), [['Adam', 'starvation', 0], ['Eve', 'crash', 0], ['Mira', 'crash', 1]]);
    const adam = facts.agents[0];
    assert.equal(adam.meals_detected, 200);
    assert.equal(adam.meals_eaten, 1);
    assert.deepEqual(adam.tool_calls, { lifeStatus: 1, consume: 1 });
    assert.equal(adam.model, 'gpt-6-luna');
    assert.deepEqual(facts.messages.map(m => m.id), ['M1', 'M2', 'M3']);
    assert.equal(facts.messages[1].refusal, true);
    assert.equal(facts.stats.handshakes.success_rate_pct, 100);
    assert.equal(facts.stats.population_peak, 3);
    const titles = facts.observations.map(o => o.title).join(' | ');
    for (const expected of ['Meal detection is unreliable', 'Starvation timer readings exceed', '3 agents ended within 2 s', 'starved', 'Conversation contention'])
        assert.ok(titles.includes(expected), `missing "${expected}" in ${titles}`);
    const text = digest(facts);
    assert.match(text, /M1 +Adam → Eve: "Shall we name our child Mira\?"/);
    assert.ok(text.split('\n').length < 100, 'meal events are counted, not listed');
});

test('validateNarrative accepts a complete narrative and names every problem in a bad one', async t => {
    const facts = await extract(fixture(t).dir);
    assert.deepEqual(validateNarrative(narrative(), facts), []);
    const bad = narrative();
    bad.chapters[0].sources = ['M99'];
    bad.chapters[1].paragraphs = ['<p>html</p>', 'ok'];
    bad.notable_moments[0].kind = 'party';
    bad.figures[0].name = 'Zed';
    bad.analysis.findings[0].observations = ['A99'];
    bad.analysis.findings[1].impact = 'huge';
    const errors = validateNarrative(bad, facts).join('\n');
    for (const where of ['chapters[0].sources[0]', 'chapters[1].paragraphs[0]', 'notable_moments[0].kind', 'figures[0].name', 'analysis.findings[0].observations[0]', 'analysis.findings[1].impact'])
        assert.ok(errors.includes(where), `no error for ${where}:\n${errors}`);
    assert.ok(validateNarrative({}, facts).length >= 4);
});

test('render only fills the template: the title is escaped and the data block cannot close its script tag', async t => {
    const facts = await extract(fixture(t).dir);
    const n = { ...narrative(), title: 'Fire & <Ash>' };
    const html = render(TEMPLATE, facts, n, '2026-12-12T00:00:00Z');
    assert.ok(!html.includes('__CHRONICLE_DATA__') && !html.includes('__CHRONICLE_TITLE__'));
    assert.match(html, /<title>Fire &amp; &lt;Ash&gt; · Life Test 20261212-100000-7<\/title>/);
    assert.equal(html.split('</script>').length, TEMPLATE.split('</script>').length, 'no extra </script> from the data');
    const block = html.match(/<script id="chronicle-data" type="application\/json">([\s\S]*?)<\/script>/)[1];
    const data = JSON.parse(block);
    assert.equal(data.facts.messages[2].text, 'Yes </script><b>Mira</b>');
    assert.equal(data.narrative.title, 'Fire & <Ash>');
});
