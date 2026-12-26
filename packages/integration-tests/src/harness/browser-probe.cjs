// Electron main script: open one page as a browser would, run a script in it, and
// write what the script returns. Driven by browser.ts through EZP_PROBE_* variables.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');

const { EZP_PROBE_URL: url, EZP_PROBE_SCRIPT: scriptFile, EZP_PROBE_OUT: outFile } = process.env;
const waitFor = process.env.EZP_PROBE_WAIT_FOR;
const shotFile = process.env.EZP_PROBE_SHOT;
const WAIT_MS = 45_000;
const SETTLE_MS = 2_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
    const result = { zone: undefined, found: false, value: undefined, error: undefined };
    try {
        const win = new BrowserWindow({ width: 1600, height: 1000, show: false, webPreferences: { offscreen: true } });
        await win.loadURL(url);
        const run = (js) => win.webContents.executeJavaScript(js, true);
        result.zone = await run('Intl.DateTimeFormat().resolvedOptions().timeZone');
        const deadline = Date.now() + WAIT_MS;
        while (waitFor && Date.now() < deadline) {
            if (await run(`!!document.querySelector(${JSON.stringify(waitFor)})`)) {
                result.found = true;
                break;
            }
            await sleep(250);
        }
        await sleep(SETTLE_MS);
        result.value = await run(fs.readFileSync(scriptFile, 'utf8'));
        if (shotFile) fs.writeFileSync(shotFile, (await win.webContents.capturePage()).toPNG());
    } catch (e) {
        result.error = String(e && e.stack ? e.stack : e);
    }
    fs.writeFileSync(outFile, JSON.stringify(result));
    app.quit();
});
