/**
 * API Server — HTTP endpoints for Mission Control and external integrations.
 *
 * Runs on a configurable port (env TINYCLAW_API_PORT, default 3777) and
 * provides REST + SSE access to agents, teams, settings, queue status,
 * events, logs, and chat histories.
 */

import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serve } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { Conversation } from '../lib/types';
import { log } from '../lib/logging';
import { addSSEClient, removeSSEClient } from './sse';
import { getSettings, SETTINGS_FILE } from '../lib/config';

import messagesRoutes from './routes/messages';
import agentsRoutes from './routes/agents';
import teamsRoutes from './routes/teams';
import settingsRoutes from './routes/settings';
import { createQueueRoutes } from './routes/queue';
import tasksRoutes from './routes/tasks';
import logsRoutes from './routes/logs';
import chatsRoutes from './routes/chats';

const API_PORT = parseInt(process.env.TINYCLAW_API_PORT || '3777', 10);

/** Ensure an API key exists in settings, generating one if absent. Returns the key. */
function ensureApiKey(): string {
    const settings = getSettings();
    if (settings.server?.api_key) {
        return settings.server.api_key;
    }
    const newKey = crypto.randomBytes(32).toString('hex');
    settings.server = { ...(settings.server || {}), api_key: newKey };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n');
    log('INFO', `[API] Generated new API key: ${newKey}`);
    console.log(`\n  API key: ${newKey}\n  Add this to your client settings as server.api_key\n`);
    return newKey;
}

// ── Rate limiting ──────────────────────────────────────────────────────────────
const WRITE_PATHS = new Set(['/api/message', '/api/responses']);
const RL_READ_LIMIT = 100;
const RL_WRITE_LIMIT = 10;
const RL_WINDOW_MS = 60_000;
const rlCounters = new Map<string, number[]>();

function pruneRlCounters(ip: string, now: number): number[] {
    const times = rlCounters.get(ip) || [];
    const cutoff = now - RL_WINDOW_MS;
    const fresh = times.filter(t => t > cutoff);
    rlCounters.set(ip, fresh);
    return fresh;
}

function checkRateLimit(ip: string, isWrite: boolean): boolean {
    const now = Date.now();
    const times = pruneRlCounters(ip, now);
    const limit = isWrite ? RL_WRITE_LIMIT : RL_READ_LIMIT;
    if (times.length >= limit) return false;
    times.push(now);
    rlCounters.set(ip, times);
    return true;
}

setInterval(() => {
    const now = Date.now();
    const cutoff = now - RL_WINDOW_MS;
    for (const [ip, times] of rlCounters.entries()) {
        const fresh = times.filter(t => t > cutoff);
        if (fresh.length === 0) rlCounters.delete(ip);
        else rlCounters.set(ip, fresh);
    }
}, 60_000);

/**
 * Create and start the API server.
 *
 * @param conversations  Live reference to the queue-processor conversation map
 *                       so the /api/queue/status endpoint can report active count.
 * @returns The http.Server instance (for graceful shutdown).
 */
export function startApiServer(
    conversations: Map<string, Conversation>
): http.Server {
    const app = new Hono();

    // CORS middleware
    const settings = getSettings();
    const corsOrigins = settings.server?.cors_origins ?? ['http://localhost:3000', 'http://localhost:3001'];
    app.use('/*', cors({ origin: corsOrigins }));

    // API key auth — ensure key exists, then guard all /api/* routes
    const apiKey = ensureApiKey();

    app.use('/api/*', async (c, next) => {
        // SSE endpoint accepts key via ?token= query param (EventSource can't set headers)
        if (c.req.path === '/api/events/stream') {
            const token = c.req.query('token');
            if (token) {
                const expected = Buffer.from(apiKey);
                const provided = Buffer.from(token);
                if (expected.length === provided.length && crypto.timingSafeEqual(expected, provided)) {
                    return next();
                }
                return c.json({ error: 'Unauthorized' }, 401);
            }
        }
        const authHeader = c.req.header('authorization') || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
        if (!token) {
            return c.json({ error: 'Unauthorized' }, 401);
        }
        const expected = Buffer.from(apiKey);
        const provided = Buffer.from(token);
        if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
            return c.json({ error: 'Unauthorized' }, 401);
        }
        return next();
    });

    // Rate limiting middleware
    app.use('/api/*', async (c, next) => {
        const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
            || (c.env as { incoming?: { socket?: { remoteAddress?: string } } }).incoming?.socket?.remoteAddress
            || 'unknown';
        const isWrite = WRITE_PATHS.has(c.req.path);
        if (!checkRateLimit(ip, isWrite)) {
            return c.json({ error: 'Too many requests' }, 429);
        }
        return next();
    });

    // Mount route modules
    app.route('/', messagesRoutes);
    app.route('/', agentsRoutes);
    app.route('/', teamsRoutes);
    app.route('/', settingsRoutes);
    app.route('/', createQueueRoutes(conversations));
    app.route('/', tasksRoutes);
    app.route('/', logsRoutes);
    app.route('/', chatsRoutes);

    // SSE endpoint — needs raw Node.js response for streaming
    app.get('/api/events/stream', (c) => {
        const origin = c.req.header('origin') || '';
        const allowedOrigin = corsOrigins.includes(origin) ? origin : corsOrigins[0] ?? '';
        const nodeRes = (c.env as { outgoing: http.ServerResponse }).outgoing;
        nodeRes.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': allowedOrigin,
        });
        nodeRes.write(`event: connected\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`);
        addSSEClient(nodeRes);
        nodeRes.on('close', () => removeSSEClient(nodeRes));
        return RESPONSE_ALREADY_SENT;
    });

    // 404 fallback
    app.notFound((c) => {
        return c.json({ error: 'Not found' }, 404);
    });

    // Error handler
    app.onError((err, c) => {
        log('ERROR', `[API] ${err.message}`);
        return c.json({ error: 'Internal server error' }, 500);
    });

    const server = serve({
        fetch: app.fetch,
        port: API_PORT,
    }, () => {
        log('INFO', `API server listening on http://localhost:${API_PORT}`);
    });

    return server as unknown as http.Server;
}
