import fs from 'fs';
import { Hono } from 'hono';
import { Settings } from '../../lib/types';
import { SETTINGS_FILE, getSettings } from '../../lib/config';
import { log } from '../../lib/logging';

/** Read, mutate, and persist settings.json atomically. */
export function mutateSettings(fn: (settings: Settings) => void): Settings {
    const settings = getSettings();
    fn(settings);
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n');
    return settings;
}

/** Strip sensitive credentials before returning settings over the API. */
function filterSensitiveSettings(settings: Settings): Settings {
    const filtered = JSON.parse(JSON.stringify(settings)) as Settings;
    if (filtered.channels?.discord) delete (filtered.channels.discord as Record<string, unknown>).bot_token;
    if (filtered.channels?.telegram) delete (filtered.channels.telegram as Record<string, unknown>).bot_token;
    if (filtered.server) delete (filtered.server as Record<string, unknown>).api_key;
    return filtered;
}

const ALLOWED_SETTINGS_KEYS: (keyof Settings)[] = ['workspace', 'channels', 'models', 'agents', 'teams', 'monitoring'];

const app = new Hono();

// GET /api/settings
app.get('/api/settings', (c) => {
    return c.json(filterSensitiveSettings(getSettings()));
});

// PUT /api/settings
app.put('/api/settings', async (c) => {
    const body = await c.req.json() as Record<string, unknown>;
    const unknownKeys = Object.keys(body).filter(k => !ALLOWED_SETTINGS_KEYS.includes(k as keyof Settings));
    if (unknownKeys.length > 0) {
        return c.json({ error: `Unknown settings keys: ${unknownKeys.join(', ')}` }, 400);
    }
    const current = getSettings();
    const merged: Settings = { ...current };
    for (const key of ALLOWED_SETTINGS_KEYS) {
        if (key in body) (merged as Record<string, unknown>)[key] = body[key];
    }
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2) + '\n');
    log('INFO', '[API] Settings updated');
    return c.json({ ok: true, settings: filterSensitiveSettings(merged) });
});

export default app;
