import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { logoutAgent, startAgentWatchdog } from '../mindcraft/mindserver.js';

const init_agent_path = fileURLToPath(new URL('./init_agent.js', import.meta.url));
// How long a process asked to stop has to exit before it is killed. A hung one may never handle the SIGINT.
const STOP_GRACE_MS = 5000;

/** Forwards a child stream to the parent's, with each line prefixed by the agent name. */
export function prefixLines(source, target, prefix) {
    let partial = '';
    source.setEncoding?.('utf8');
    source.on('data', chunk => {
        const lines = (partial + chunk).split('\n');
        partial = lines.pop();
        if (lines.length) target.write(lines.map(line => `${prefix}${line}\n`).join(''));
    });
    source.on('end', () => { if (partial) target.write(`${prefix}${partial}\n`); partial = ''; });
}

export class AgentProcess {
    constructor(name, port, process_token, { restart = 'default', onExit = null, prefixOutput = false } = {}) {
        this.name = name;
        this.port = port;
        this.process_token = process_token;
        this.stop_grace_ms = STOP_GRACE_MS;
        this.restartRequested = false;
        // 'never': a life agent; its first exit is its end (no restart, no run-ending exit code).
        this.restart = restart === 'never' ? 'never' : 'default';
        this.onExit = onExit;
        // Pipe the child's output through this process, each line prefixed [name] (life mode's output.log).
        this.prefixOutput = prefixOutput;
    }

    start(load_memory=false, init_message=null, count_id=0) {
        this.count_id = count_id;
        this.running = true;
        this.stopping = false;
        this.restartRequested = false;

        let args = [init_agent_path, this.name];
        args.push('-n', this.name);
        args.push('-c', count_id);
        if (load_memory)
            args.push('-l', load_memory);
        if (init_message)
            args.push('-m', init_message);
        args.push('-p', this.port);

        const agentEnv = { ...process.env, MINDCRAFT_AGENT_TOKEN: this.process_token };
        delete agentEnv.MINDCRAFT_CONTROL_TOKEN;
        const agentProcess = spawn(process.execPath, args, {
            stdio: this.prefixOutput ? ['inherit', 'pipe', 'pipe'] : 'inherit',
            env: agentEnv,
        });
        if (this.prefixOutput) {
            prefixLines(agentProcess.stdout, process.stdout, `[${this.name}] `);
            prefixLines(agentProcess.stderr, process.stderr, `[${this.name}] `);
        }

        let last_restart = Date.now();
        agentProcess.on('exit', (code, signal) => {
            console.log(`Agent process exited with code ${code} and signal ${signal}`);
            this.running = false;
            logoutAgent(this.name);

            if (this.restart === 'never') {
                this.restartRequested = false;
                try { this.onExit?.(code, signal); }
                catch (error) { console.error(`Exit handler for ${this.name} failed:`, error); }
                return;
            }
            if (this.restartRequested) {
                this.restartRequested = false;
                console.log(`Stopped agent ${this.name}. Now restarting.`);
                this.start(true, 'Agent process restarted.', count_id);
                return;
            }
            if (code > 1) {
                console.log(`Ending task`);
                process.exit(code);
            }

            if (this.restartsAfter(code, signal)) {
                // agent must run for at least 10 seconds before restarting
                if (Date.now() - last_restart < 10000) {
                    console.error(`Agent process exited too quickly and will not be restarted.`);
                    return;
                }
                console.log('Restarting agent...');
                this.start(true, 'Agent process restarted.', count_id, this.port);
                last_restart = Date.now();
            }
        });

        agentProcess.on('error', (err) => {
            console.error('Agent process error:', err);
        });

        this.process = agentProcess;
        // A process that hangs before it connects to the MindServer is killed like one that hangs later.
        startAgentWatchdog(this.name, { agentProcess: this });
    }

    // Whether an agent whose process exited is started again: after a crash or a kill, but not after a
    // clean exit, an interrupt, or a stop that was asked for, however the process ended.
    restartsAfter(code, signal) {
        return code !== 0 && signal !== 'SIGINT' && !this.stopping;
    }

    stop() {
        this.restartRequested = false;
        this._stopCurrent();
    }

    _stopCurrent() {
        if (!this.running || this.stopping) return;
        // A stop asked for is not undone: the process is neither restarted nor taken for hung (the
        // MindServer's watchdog) while it shuts down.
        this.stopping = true;
        const child = this.process;
        child.kill('SIGINT');
        const killTimer = setTimeout(() => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            console.warn(`Agent ${this.name} did not stop in time. Killing its process.`);
            child.kill('SIGKILL');
        }, this.stop_grace_ms);
        killTimer.unref();
        child.once('exit', () => clearTimeout(killTimer));
    }

    forceRestart() {
        if (this.restart === 'never') {
            console.warn(`Agent ${this.name} is never restarted (life mode).`);
            return;
        }
        // Not process.killed: it is set once a signal is sent, and a process asked to stop may still be running.
        if (this.running && this.process) {
            console.log(`Agent process for ${this.name} is still running. Attempting to force restart.`);

            this.restartRequested = true;
            this._stopCurrent();
        } else {
             this.start(true, 'Agent process restarted.', this.count_id);
        }
    }
}
