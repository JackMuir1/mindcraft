#!/usr/bin/env node
// Checks chronicle/narrative.json against facts.json, then fills template.html and writes <run>/chronicle.html.
// Usage: node build.mjs [run_dir | run_id]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveRun } from './extract.mjs';

const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'template.html');
export const KINDS = ['birth', 'death', 'alliance', 'rivalry', 'rejection', 'failure', 'first', 'turning_point'];
export const IMPACTS = ['high', 'medium', 'low'];
const MAX_TEXT = 2500;

/** Every problem in the narrative, as "path: message" lines; empty when it is valid. */
export function validateNarrative(n, facts) {
    const errors = [];
    const messages = new Set((facts.messages || []).map(m => m.id));
    const observations = new Set((facts.observations || []).map(o => o.id));
    const agents = new Set((facts.agents || []).map(a => a.name));
    const err = (where, what) => errors.push(`${where}: ${what}`);
    const text = (v, where, required = true) => {
        if (v == null || v === '') { if (required) err(where, 'is required (a non-empty string)'); return; }
        if (typeof v !== 'string') return err(where, 'must be a string');
        if (/<\/?[a-z][^>]*>/i.test(v)) err(where, 'must be plain text, not HTML');
        if (v.length > MAX_TEXT) err(where, `is ${v.length} characters; keep it under ${MAX_TEXT}`);
    };
    const paras = (v, where, min = 1) => {
        if (!Array.isArray(v) || v.length < min) return err(where, `must be an array of at least ${min} paragraph string(s)`);
        v.forEach((p, i) => text(p, `${where}[${i}]`));
    };
    const msg = (id, where) => { if (id != null && !messages.has(id)) err(where, `"${id}" is not a message id (use M1-M${messages.size})`); };
    const time = (v, where, required) => { if (v == null) { if (required) err(where, 'is required (seconds)'); } else if (!Number.isFinite(v)) err(where, 'must be a number of seconds'); };
    if (!n || typeof n !== 'object') return ['narrative: must be a JSON object'];
    text(n.title, 'title');
    text(n.subtitle, 'subtitle', false);
    if (n.epigraph != null) msg(n.epigraph?.message, 'epigraph.message');
    paras(n.preface, 'preface');
    if (!Array.isArray(n.chapters) || n.chapters.length < 2) err('chapters', 'must be an array of at least 2 chapters');
    (n.chapters || []).forEach((c, i) => {
        const w = `chapters[${i}]`;
        text(c?.title, `${w}.title`);
        paras(c?.paragraphs, `${w}.paragraphs`, 2);
        time(c?.from_s, `${w}.from_s`, false); time(c?.to_s, `${w}.to_s`, false);
        text(c?.margin, `${w}.margin`, false);
        if (c?.sources != null && !Array.isArray(c.sources)) err(`${w}.sources`, 'must be an array of message ids');
        (c?.sources || []).forEach((id, j) => msg(id, `${w}.sources[${j}]`));
    });
    if (!Array.isArray(n.notable_moments) || n.notable_moments.length < 3) err('notable_moments', 'must be an array of at least 3 moments');
    (n.notable_moments || []).forEach((m, i) => {
        const w = `notable_moments[${i}]`;
        time(m?.t, `${w}.t`, true); text(m?.title, `${w}.title`); text(m?.text, `${w}.text`);
        if (!KINDS.includes(m?.kind)) err(`${w}.kind`, `must be one of ${KINDS.join(', ')}`);
        msg(m?.source, `${w}.source`);
    });
    if (n.figures != null && !Array.isArray(n.figures)) err('figures', 'must be an array');
    (n.figures || []).forEach((f, i) => {
        const w = `figures[${i}]`;
        if (!agents.has(f?.name)) err(`${w}.name`, `"${f?.name}" is not an agent of this run (${[...agents].join(', ')})`);
        text(f?.epithet, `${w}.epithet`, false); text(f?.portrait, `${w}.portrait`);
    });
    if (!n.analysis || typeof n.analysis !== 'object') err('analysis', 'is required');
    else {
        text(n.analysis.overview, 'analysis.overview');
        if (!Array.isArray(n.analysis.findings) || n.analysis.findings.length < 2) err('analysis.findings', 'must be an array of at least 2 findings');
        (n.analysis.findings || []).forEach((f, i) => {
            const w = `analysis.findings[${i}]`;
            text(f?.title, `${w}.title`); text(f?.evidence, `${w}.evidence`); text(f?.recommendation, `${w}.recommendation`);
            if (!IMPACTS.includes(f?.impact)) err(`${w}.impact`, `must be one of ${IMPACTS.join(', ')}`);
            (f?.observations || []).forEach((id, j) => { if (!observations.has(id)) err(`${w}.observations[${j}]`, `"${id}" is not an observation id`); });
        });
    }
    if (n.epilogue != null) paras(n.epilogue, 'epilogue');
    return errors;
}

/** The finished page: the template with the title and the data put in. Nothing else is generated. */
export function render(template, facts, narrative, generatedAt = new Date().toISOString()) {
    const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    // Keeps the JSON inert inside <script>: no "</script>" or "<!--".
    const json = JSON.stringify({ facts, narrative, generated_at: generatedAt }).replace(/</g, '\\u003c');
    if (!template.includes('__CHRONICLE_DATA__') || !template.includes('__CHRONICLE_TITLE__')) throw new Error('template.html is missing its placeholders');
    return template.replace('__CHRONICLE_TITLE__', () => escapeHtml(`${narrative.title} · Life Test ${facts.run.id}`)).replace('__CHRONICLE_DATA__', () => json);
}

function main() {
    const runDir = resolveRun(process.argv[2]);
    const dir = path.join(runDir, 'chronicle');
    const read = (file, hint) => {
        const p = path.join(dir, file);
        if (!fs.existsSync(p)) { console.error(`Missing ${p}. ${hint}`); process.exit(1); }
        try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
        catch (error) { console.error(`${p} is not valid JSON: ${error.message}`); process.exit(1); }
    };
    const facts = read('facts.json', 'Run extract.mjs first.');
    const narrative = read('narrative.json', 'Write it from digest.md first (see SKILL.md).');
    const errors = validateNarrative(narrative, facts);
    if (errors.length) {
        console.error(`narrative.json has ${errors.length} problem(s); fix them and run build.mjs again:`);
        for (const e of errors) console.error(`  - ${e}`);
        process.exit(1);
    }
    const out = path.join(runDir, 'chronicle.html');
    fs.writeFileSync(out, render(fs.readFileSync(TEMPLATE, 'utf8'), facts, narrative));
    console.log(`Wrote ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
