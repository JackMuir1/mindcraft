// Copies everything this process writes to stdout/stderr (agents' piped output included) into a log file.
import * as realFs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const clock = date => date.toISOString().slice(11, 23);

/**
 * Starts the copy; each line in the file gets a UTC time stamp. Writes are synchronous so a hard exit loses nothing.
 * @returns {{file: string, close: () => void}}
 */
export function teeOutput(file, { streams = [process.stdout, process.stderr], fs = realFs, now = () => new Date() } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'a');
    const partial = new Map();
    let open = true;
    const record = (stream, chunk, encoding) => {
        if (!open) return;
        const text = (partial.get(stream) || '') + (Buffer.isBuffer(chunk) ? chunk.toString(typeof encoding === 'string' ? encoding : 'utf8') : String(chunk));
        const lines = text.split('\n');
        partial.set(stream, lines.pop());
        if (!lines.length) return;
        const stamp = clock(now());
        try { fs.writeSync(fd, lines.map(line => `${stamp} ${line.replace(ANSI, '').replace(/\r$/, '')}\n`).join('')); }
        catch { /* never break the console over the log */ }
    };
    const originals = streams.map(stream => {
        const write = stream.write;
        stream.write = function (chunk, encoding, callback) {
            record(stream, chunk, encoding);
            return write.call(this, chunk, encoding, callback);
        };
        return [stream, write];
    });
    return {
        file,
        close() {
            if (!open) return;
            for (const [stream, write] of originals) {
                stream.write = write;
                const rest = partial.get(stream);
                if (rest) try { fs.writeSync(fd, `${clock(now())} ${rest.replace(ANSI, '')}\n`); } catch { /* ignore */ }
            }
            open = false;
            try { fs.closeSync(fd); } catch { /* already closed */ }
        },
    };
}
