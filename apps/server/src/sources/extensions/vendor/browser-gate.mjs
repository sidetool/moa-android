// MOA browser proxy implementation; GPL-3.0-or-later. See ../NOTICE.md.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { connect, isIP } from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { SocksClient } from 'socks';
import { isPublicSourceAddress } from './source-http.mjs';
import { parseOutboundProxy } from '../proxy.js';
/** CONNECT transports opaque browser TLS bytes: no origin TLS termination or Node impersonation. */
async function tunnel(address, port, proxy, signal) {
    const parsed = parseOutboundProxy(proxy);
    if (parsed?.startsWith('socks5:')) {
        const url = new URL(parsed);
        const socket = connect({ host: url.hostname, port: Number(url.port || 1080), signal });
        try {
            await once(socket, 'connect', { signal });
            await SocksClient.createConnection({
                command: 'connect',
                proxy: { host: url.hostname, port: Number(url.port || 1080), type: 5 },
                destination: { host: address, port },
                existing_socket: socket,
                timeout: 15000,
            });
            signal.throwIfAborted();
            return socket;
        }
        catch (error) {
            socket.destroy();
            throw error;
        }
    }
    if (parsed) {
        const url = new URL(parsed);
        return new Promise((resolve, reject) => {
            const authority = `${isIP(address) === 6 ? '[' + address + ']' : address}:${port}`;
            const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)({
                hostname: url.hostname,
                port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
                method: 'CONNECT',
                path: authority,
                headers: { host: authority },
                agent: false,
                signal,
            });
            request.once('error', reject);
            request.once('connect', (response, socket, head) => {
                if (response.statusCode !== 200 || signal.aborted) {
                    socket.destroy();
                    reject(new Error('source_connection_failed'));
                    return;
                }
                if (head.length)
                    socket.unshift(head);
                resolve(socket);
            });
            request.end();
        });
    }
    const socket = connect({ host: address, port, signal });
    try {
        await once(socket, 'connect', { signal });
        return socket;
    }
    catch (error) {
        socket.destroy();
        throw error;
    }
}
export async function openSourceBrowserProxy(scope, signal) {
    const limits = { bytes: 32 * 1024 * 1024, requests: 512 };
    const username = randomBytes(16).toString('hex'), password = randomBytes(24).toString('hex');
    const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    const sockets = new Set();
    let total = 0, connections = 0, failure, connected = false;
    const fail = (error) => {
        if (failure === 'source_body_limit')
            return;
        failure = /^source_[a-z_]+$/.test(error.message) ? error.message : 'source_connection_failed';
    };
    const track = (socket) => {
        sockets.add(socket);
        socket.on('error', () => undefined);
        socket.once('close', () => sockets.delete(socket));
        socket.on('data', (chunk) => {
            total += chunk.length;
            if (total > limits.bytes) {
                failure = 'source_body_limit';
                for (const open of sockets)
                    open.destroy();
            }
        });
        return socket;
    };
    const target = async (raw) => {
        signal.throwIfAborted();
        const url = new URL(raw);

        if (url.username ||
            url.password ||
            url.hash ||
            url.protocol !== 'https:')
            throw new Error('source_url_denied');
        const host = url.hostname.replace(/^\[|\]$/g, '');
        const addresses = isIP(host)
            ? [{ address: host, family: isIP(host) }]
            : await lookup(host, { all: true, verbatim: true });
        signal.throwIfAborted();
        if (!addresses.length || addresses.some((row) => !isPublicSourceAddress(row.address)))
            throw new Error('source_address_denied');
        return {
            url,
            address: addresses.find(a => a.family === 4) ?? addresses[0],
            proxy: scope.outboundProxy,
        };
    };
    const server = createServer((_request, response) => response.writeHead(403).end());
    server.on('connection', (socket) => {
        if (sockets.size >= 64 || signal.aborted) {
            socket.destroy();
            return;
        }
        track(socket);
    });
    server.on('connect', (request, client, head) => {
        if (request.headers['proxy-authorization'] !== authorization) {
            client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="' + username + '"\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        void (async () => {
            try {
                if (++connections > limits.requests || !request.url || /[/@?#]/.test(request.url))
                    throw new Error('source_url_denied');
                const { url, address, proxy } = await target('https://' + request.url);
                const remote = await tunnel(address.address, Number(url.port || 443), proxy, signal);
                if (client.destroyed || signal.aborted) {
                    remote.destroy();
                    return;
                }
                track(remote);
                connected = true;
                client.once('close', () => remote.destroy());
                remote.once('close', () => client.destroy());
                client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                if (head.length)
                    remote.write(head);
                client.pipe(remote);
                remote.pipe(client);
            }
            catch (error) {
                fail(error);
                client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
            }
        })();
    });
    const close = () => {
        for (const socket of sockets)
            socket.destroy();
        server.close();
    };
    signal.addEventListener('abort', close, { once: true });
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening', { signal });
    }
    catch (error) {
        close();
        signal.removeEventListener('abort', close);
        throw error;
    }
    return {
        proxy: {
            server: `http://127.0.0.1:${server.address().port}`,
            username,
            password,
            bypass: '<-loopback>',
        },
        get failure() {
            return failure;
        },
        get connected() {
            return connected;
        },
        close() {
            signal.removeEventListener('abort', close);
            close();
        },
    };
}
