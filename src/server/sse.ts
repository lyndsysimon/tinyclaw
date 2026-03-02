import http from 'http';
import { onEvent } from '../lib/logging';

const SSE_MAX_TOTAL = 50;
const SSE_MAX_PER_IP = 5;

const sseClients = new Set<http.ServerResponse>();
const sseClientIps = new Map<http.ServerResponse, string>();
const sseIpCounts = new Map<string, number>();

/** Broadcast an SSE event to every connected client. */
export function broadcastSSE(event: string, data: unknown): void {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
        try { client.write(message); } catch { sseClients.delete(client); }
    }
}

/**
 * Add an SSE client. Returns false if connection limits are exceeded.
 */
export function addSSEClient(res: http.ServerResponse, ip = ''): boolean {
    if (sseClients.size >= SSE_MAX_TOTAL) {
        return false;
    }
    const ipCount = sseIpCounts.get(ip) || 0;
    if (ip && ipCount >= SSE_MAX_PER_IP) {
        return false;
    }
    sseClients.add(res);
    sseClientIps.set(res, ip);
    sseIpCounts.set(ip, ipCount + 1);
    return true;
}

export function removeSSEClient(res: http.ServerResponse): void {
    const ip = sseClientIps.get(res) || '';
    sseClients.delete(res);
    sseClientIps.delete(res);
    if (ip) {
        const count = (sseIpCounts.get(ip) || 1) - 1;
        if (count <= 0) sseIpCounts.delete(ip);
        else sseIpCounts.set(ip, count);
    }
}

// Wire emitEvent → SSE so every queue-processor event is also pushed to the web.
onEvent((type, data) => {
    broadcastSSE(type, { type, timestamp: Date.now(), ...data });
});
