import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentProcess } from '../src/process/agent_process.js';

test('a life agent process ends at its first exit: no restart, the exit handler is told', async () => {
    let starts = 0;
    const exited = new Promise(resolve => {
        // Port 1 refuses the MindServer connection, so the child exits with code 1 right away.
        const agentProcess = new AgentProcess('LifeProcTest', 1, 'token', { restart: 'never', onExit: (code, signal) => resolve({ code, signal, agentProcess }) });
        const start = agentProcess.start.bind(agentProcess);
        agentProcess.start = (...args) => { starts++; return start(...args); };
        agentProcess.start(false, null, 0);
    });
    const { code, agentProcess } = await exited;
    assert.equal(code, 1);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(starts, 1);
    agentProcess.forceRestart();
    assert.equal(starts, 1, 'a life agent is never restarted');
});

test('the default policy is unchanged', () => {
    const agentProcess = new AgentProcess('Default', 1, 'token');
    assert.equal(agentProcess.restart, 'default');
    assert.equal(agentProcess.restartsAfter(1, null), true);
});
