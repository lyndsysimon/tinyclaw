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

const app = new Hono();

// GET /api/settings
app.get('/api/settings', (c) => {
    return c.json(filterSensitiveSettings(getSettings()));
});

// PUT /api/settings
app.put('/api/settings', async (c) => {
    const body = await c.req.json();
    const current = getSettings();
    const merged = { ...current, ...body } as Settings;
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2) + '\n');
    log('INFO', '[API] Settings updated');
    return c.json({ ok: true, settings: merged });
});

export default app;
