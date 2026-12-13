// A web page in the user's browser must not reach the local MindServer, either directly (cross-site
// WebSocket) or through DNS rebinding. Agent processes and the same-origin UI must still connect.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { io } from 'socket.io-client';
import { createMindServer } from '../src/mindcraft/mindserver.js';
import { isAllowedMindServerRequest } from '../src/mindcraft/security.js';

test('requests without an Origin from a loopback Host are allowed', () => {
    assert.equal(isAllowedMindServerRequest({ host: '127.0.0.1:8080' }, '127.0.0.1', []), true);
    assert.equal(isAllowedMindServerRequest({ host: 'localhost:8080' }, '127.0.0.1', []), true);
    assert.equal(isAllowedMindServerRequest({ host: '[::1]:8080' }, '127.0.0.1', []), true);
});

test('same-origin browser requests are allowed', () => {
    assert.equal(isAllowedMindServerRequest({ host: 'localhost:8080', origin: 'http://localhost:8080' }, '127.0.0.1', []), true);
});

test('cross-site and opaque origins are refused', () => {
    assert.equal(isAllowedMindServerRequest({ host: '127.0.0.1:8080', origin: 'https://evil.example' }, '127.0.0.1', []), false);
    assert.equal(isAllowedMindServerRequest({ host: '127.0.0.1:8080', origin: 'http://localhost:9999' }, '127.0.0.1', []), false);
    assert.equal(isAllowedMindServerRequest({ host: '127.0.0.1:8080', origin: 'null' }, '127.0.0.1', []), false);
});

test('DNS-rebinding Host headers are refused on a loopback bind', () => {
    assert.equal(isAllowedMindServerRequest({ host: 'evil.example:8080', origin: 'http://evil.example:8080' }, '127.0.0.1', []), false);
    assert.equal(isAllowedMindServerRequest({ host: 'evil.example:8080' }, '127.0.0.1', []), false);
    assert.equal(isAllowedMindServerRequest({}, '127.0.0.1', []), false);
});

test('MINDCRAFT_ALLOWED_HOSTS admits a named reverse-proxy host', () => {
    const headers = { host: 'mc.home.lan', origin: 'https://mc.home.lan' };
    assert.equal(isAllowedMindServerRequest(headers, '127.0.0.1', []), false);
    assert.equal(isAllowedMindServerRequest(headers, '127.0.0.1', ['mc.home.lan']), true);
});

let server;
let port;

before(async () => {
    delete process.env.MINDCRAFT_CONTROL_TOKEN;
    delete process.env.MINDCRAFT_BIND_HOST;
    delete process.env.MINDCRAFT_ALLOWED_HOSTS;
    server = createMindServer(false, 0);
    await once(server, 'listening');
    port = server.address().port;
});

after(() => server?.close());

function get(path, headers) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path, headers }, res => {
            res.resume();
            resolve(res.statusCode);
        }).on('error', reject);
    });
}

function connect(options) {
    const client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false, ...options });
    return new Promise(resolve => {
        client.once('connect', () => { client.close(); resolve(true); });
        client.once('connect_error', () => { client.close(); resolve(false); });
    });
}

test('the live server accepts an agent-style client', async () => {
    assert.equal(await connect({}), true);
});

test('the live server accepts the same-origin UI', async () => {
    assert.equal(await connect({ extraHeaders: { origin: `http://127.0.0.1:${port}` } }), true);
});

test('the live server refuses a cross-site WebSocket', async () => {
    assert.equal(await connect({ extraHeaders: { origin: 'https://evil.example' } }), false);
});

test('the live server refuses DNS-rebound HTTP and Socket.IO requests', async () => {
    assert.equal(await get('/', { host: 'evil.example:' + port }), 403);
    assert.equal(await get('/socket.io/?EIO=4&transport=polling', { host: 'evil.example:' + port }), 403);
    assert.equal(await get('/', { host: '127.0.0.1:' + port }), 200);
});
