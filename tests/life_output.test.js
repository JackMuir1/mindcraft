import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { teeOutput } from '../src/life/output_log.js';
import { prefixLines } from '../src/process/agent_process.js';

test('teeOutput copies whole lines with a time stamp and no colours, and passes every write through', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'life-out-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const seen = [];
    const stream = { write: chunk => { seen.push(String(chunk)); return true; } };
    const log = teeOutput(path.join(dir, 'run', 'output.log'), { streams: [stream], now: () => new Date(Date.UTC(2026, 11, 12, 10, 0, 0)) });
    stream.write('\x1b[32mAdam sending message to Eve: hi\x1b[0m\n[Eve] half');
    stream.write(' a line\n');
    log.close();
    stream.write('after close\n');
    assert.deepEqual(seen, ['\x1b[32mAdam sending message to Eve: hi\x1b[0m\n[Eve] half', ' a line\n', 'after close\n']);
    assert.equal(readFileSync(path.join(dir, 'run', 'output.log'), 'utf8'),
        '10:00:00.000 Adam sending message to Eve: hi\n10:00:00.000 [Eve] half a line\n');
});

test('prefixLines forwards a child stream line by line with the agent name', async () => {
    const source = new PassThrough();
    const out = [];
    prefixLines(source, { write: text => out.push(text) }, '[Adam] ');
    source.write('Adam logged in!\nhalf');
    source.end(' line');
    await new Promise(resolve => source.on('end', resolve));
    assert.equal(out.join(''), '[Adam] Adam logged in!\n[Adam] half line\n');
});
