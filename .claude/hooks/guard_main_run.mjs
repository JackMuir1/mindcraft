// PreToolUse hook: block launching the agents (main.js / npm start) unless the run is bounded by --smoke.
import { fileURLToPath } from 'node:url';

const LAUNCH = /(^|[\s;&|(`'"])(node(\.exe)?\s+([^\s;&|]+\s+)*?(\.[\\/])?main\.js|npm(\.cmd)?\s+(run\s+)?start)(\s|$|;|&|\||`|'|"|\))/;
const SMOKE = /(^|\s)--smoke(_no_llm)?(\s|$)/;
const SMOKE_OFF = /--(no-smoke|smoke=(false|0)|smoke_no_llm=(false|0))/;

/** Returns a block reason for an unbounded launch, or null when the command is allowed. */
export function checkCommand(command) {
    if (typeof command !== 'string' || !LAUNCH.test(command) || /(^|\s)(--help|-h|--check)(\s|$)/.test(command)) return null;
    // Each shell segment that launches must itself carry --smoke.
    const unbounded = command.split(/&&|\|\||;|\|/).some(part => LAUNCH.test(part) && !(SMOKE.test(part) && !SMOKE_OFF.test(part)));
    if (!unbounded) return null;
    return 'Blocked: agents cost money. Run `node main.js --smoke` (add `--smoke_seconds N`, max 60) so they exit after login. See CLAUDE.md "USER DEFINED RULES".';
}

async function main() {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    let command;
    try { command = JSON.parse(input)?.tool_input?.command; } catch { return; }
    const reason = checkCommand(command);
    if (reason) { process.stderr.write(reason + '\n'); process.exit(2); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
