import fs from 'fs';
import { LOG_FILE } from './config';

/** Strip newlines and ANSI escape sequences from user-supplied content before logging. */
function sanitizeLogMessage(message: string): string {
    // eslint-disable-next-line no-control-regex
    return message.replace(/\x1b\[[0-9;]*m/g, '').replace(/[\r\n]/g, ' ');
}

export function log(level: string, message: string): void {
    const timestamp = new Date().toISOString();
    const safe = sanitizeLogMessage(message);
    const logMessage = `[${timestamp}] [${level}] ${safe}\n`;
    console.log(logMessage.trim());
    fs.appendFileSync(LOG_FILE, logMessage);
}

/**
 * Pluggable event listeners.  The API server registers a listener so that
 * every event emitted by the queue processor is also broadcast over SSE.
 * The plugin system also registers a listener for plugin event handlers.
 */
type EventListener = (type: string, data: Record<string, unknown>) => void;
const eventListeners: EventListener[] = [];

/** Register a listener that is called on every emitEvent. */
export function onEvent(listener: EventListener): void {
    eventListeners.push(listener);
}

/**
 * Emit a structured event — dispatched to in-memory listeners (e.g. SSE broadcast, plugins).
 */
export function emitEvent(type: string, data: Record<string, unknown>): void {
    for (const listener of eventListeners) {
        try { listener(type, data); } catch { /* never break the queue processor */ }
    }
}
