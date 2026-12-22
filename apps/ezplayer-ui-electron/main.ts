import { setMatrixWindowsEnabled } from './mainsrc/matrixWindows.js';
// earlycli must stay the first import: it applies --user-data-dir before
// showfolder/webport/ipcautoupdate construct their electron-stores.
import { cliUsage, getCliArgs, getResetArgs, getUnknownVerb, isHeadless, isToolVerb } from './mainsrc/earlycli.js';
import { app, crashReporter, BrowserWindow, Menu, dialog, session } from 'electron';
import { totalmem } from 'node:os';
import { hasMinimumRam, insufficientRamMessage } from './mainsrc/minimumRam.js';
import { Worker } from 'node:worker_threads';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import { trustSystemCAs } from './mainsrc/trustSystemCAs.js';

// Trust the OS cert store for Node-side TLS; must run before any outbound HTTPS.
trustSystemCAs();
import {
    flushDiagReports,
    isExpectedProcessExit,
    noteQuitting,
    noteSessionEnding,
    reportDiagEvent,
    startOutboxRetry,
} from './mainsrc/diagnostics.js';
import { applyGpuStartupPolicy, maybeFallbackToSoftwareGpu, noteChildProcessGone } from './mainsrc/gpuFallback.js';
import { describeExitCode } from './mainsrc/rendererCrashPolicy.js';
import { installDiagLogRing, primeDiagEnv } from './mainsrc/diagEnv.js';
installDiagLogRing();
import {
    beginSession,
    previousRunLogTail,
    captureRendererConsole,
    guardStdio,
    installAppLog,
    markSessionEnding,
} from './mainsrc/applog.js';
import { crashDumpsSince, pruneCrashDumps } from './mainsrc/diagbundle.js';
import { faultPageUrl, faultPreloadPath, injectMainFaults } from './mainsrc/faultinject-main.js';
import { watchRenderer } from './mainsrc/rendererwatch.js';
// Text-only verbs are short-lived and may run beside a player; keep them out of its log.
if (isToolVerb()) guardStdio();
else installAppLog();
import { registerFileListHandlers } from './mainsrc/ipcmain.js';
import {
    isScheduleActive,
    loadShowFolder,
    registerContentHandlers,
    stopPlayerPlayback,
} from './mainsrc/ipcezplayer.js';
import { registerAutoUpdateHandlers, cleanupAutoUpdate } from './mainsrc/ipcautoupdate.js';
import { syncPowerBlock } from './mainsrc/powerblock.js';
import {
    closeShowFolder,
    ensureExclusiveFolder,
    ensureExclusiveFolderHeadless,
    getWelcomeShowCloud,
    hasValidConfiguredShowFolder,
    onShowFolderLost,
} from './showfolder.js';
import { runReset } from './mainsrc/reset.js';
import { ipcMain } from 'electron';
import { getWebPort, getKioskPort } from './webport.js';
import type { PlaybackWorkerData, WorkerToMainMessage } from './mainsrc/workers/playbacktypes.js';
import { ezpVersions } from './versions.js';
import { setUpServerWorker, shutdownServerWorker } from './mainsrc/server-worker-manager.js';
import { appsStopAll } from './mainsrc/apps/apps.js';
import { runCli } from './cli/dispatch.js';
import type { Event as ElectronEvent } from 'electron';
import {
    audioWindowDevUrl,
    audioWindowHtmlPath,
    configureAudioWindowPaths,
    destroyAllAudioWindows,
    ensureAudioDeviceProbe,
    loadsFromDevServer,
    setAudioWindowsEnabled,
    syncAudioOutputsFromSettings,
} from './mainsrc/audioWindows.js';

import os from 'os';

// Linux: --no-sandbox only works on the real command line (AppRun, the .desktop
// files, the Pi service). Appended here, after the zygote has started sandboxed,
// it makes every renderer crash creating shared memory.
if (process.platform === 'linux') {
    if (isHeadless()) {
        // --ozone-platform=headless must be on the real command line (the
        // native layer consumes it before this code runs); see cli.md.
        app.commandLine.appendSwitch('disable-gpu');
    }
}
// EZP_GPU override, or a software-rendering fallback saved by an earlier run.
applyGpuStartupPolicy();

const dumpDir = path.join(os.homedir(), 'ezplay-dumps');

app.setPath('crashDumps', dumpDir);

crashReporter.start({
    uploadToServer: false,
    compress: false,
    submitURL: 'https://invalid.local', // required but unused
});

console.log('Crash dumps directory:', dumpDir);

//import { begin as hirezBegin } from './mainsrc/win-hirez-timer/winhirestimer.js';
//hirezBegin();
//import { setProcessAffinity } from './mainsrc/affinity/affinity.js';
//setProcessAffinity([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);

// Declared before the handlers below reference it — a crash during early
// startup used to hit the TDZ inside the handler and silently lose the log.
const mainCrashLogFile = path.join(app.getPath('logs'), 'main-crash.log');

// catch as early as possible
process.on('uncaughtException', (err) => {
    const msg = `[uncaughtException] ${err.stack || err.message}\n`;
    try {
        fs.appendFileSync(mainCrashLogFile, msg);
    } catch {
        /* best-effort crash log */
    }
    console.error(msg);
    reportDiagEvent('uncaughtException', err.message, err.stack);
});
process.on('unhandledRejection', (reason) => {
    const r = reason as Error | undefined;
    const msg = `[unhandledRejection] ${r?.stack || String(reason)}\n`;
    try {
        fs.appendFileSync(mainCrashLogFile, msg);
    } catch {
        /* best-effort crash log */
    }
    console.error(msg);
    reportDiagEvent('unhandledRejection', String(r?.message ?? reason), r?.stack);
});

// optional: also force console logging
app.commandLine.appendSwitch('enable-logging', 'js-flags');

// Still logged locally either way; only real faults are uploaded — the OS
// killing our processes at logoff/shutdown, or while we quit, is not a crash.
app.on('render-process-gone', (_event, _webContents, details) => {
    console.error('app render-process-gone', details);
    if (isExpectedProcessExit(details)) return;
    // A renderer fault with no GPU process alive: relaunch once without the GPU.
    void maybeFallbackToSoftwareGpu(details).then((fallback) => {
        reportDiagEvent('render-process-gone', details.reason, undefined, {
            ...details,
            exit: describeExitCode(details.exitCode),
            ...(fallback ? { gpuFallback: 'relaunch-without-gpu' } : {}),
        });
        if (fallback) {
            isQuitting = true;
            // Let the report leave before the process goes away.
            void flushDiagReports(2000).then(() => app.quit());
        }
    });
});

app.on('child-process-gone', (_event, details) => {
    console.error('app child-process-gone', details);
    noteChildProcessGone(details);
    if (isExpectedProcessExit(details)) return;
    reportDiagEvent('child-process-gone', details.reason, undefined, {
        ...details,
        exit: describeExitCode(details.exitCode),
    });
});

let mainWindow: BrowserWindow | null = null;
export function getMainWindow() {
    return mainWindow;
}

export { getAudioWindows as getAudioWindow } from './mainsrc/audioWindows.js';

let isQuitting = false;

// Another player has taken over the show folder. Two players on one folder
// both drive the lights and the speakers, so this one stops and exits. The
// exit code matches a headless start that finds the folder already in use.
onShowFolderLost((_showFolder, reason) => {
    console.error(`EZPlayer: ${reason.message}; stopping this instance`);
    if (isQuitting) return;
    isQuitting = true;
    // app.quit() always exits 0, which would also let a pending update install.
    const exit = () => app.exit(3);
    const giveUp = setTimeout(exit, 5_000);
    void stopPlayerPlayback().finally(() => {
        clearTimeout(giveUp);
        if (!isHeadless()) {
            dialog.showErrorBox(
                'EZPlayer is closing',
                'Another EZPlayer instance has taken over this show folder, so this one has stopped playing.',
            );
        }
        exit();
    });
});

// Polyfill for `__dirname` in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

Menu.setApplicationMenu(null);

const createWindow = (showFolder?: string, showWelcomeOnLaunch?: boolean) => {
    let iconFile = 'EZPlayerLogoTransparent.png';
    if (process.platform === 'win32') {
        iconFile = 'EZPlayerLogoTransparent.ico';
    } else if (process.platform === 'darwin') {
        iconFile = 'EZPlayerLogoTransparent.icns';
    }
    const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, `images/${iconFile}`)
        : path.join(__dirname, `images/${iconFile}`);

    // Splash screen
    const splash = new BrowserWindow({
        width: 500,
        height: 500,
        icon: iconPath,
        frame: false,
        alwaysOnTop: true,
        transparent: true,
        skipTaskbar: true,
        roundedCorners: true,
        hasShadow: true,
        resizable: false,
        show: true,
    });

    if (loadsFromDevServer()) {
        splash.loadURL('http://localhost:5173/splash.html');
    } else {
        splash.loadURL(`file://${path.join(__dirname, '../dist/splash.html')}`);
    }
    const splashShownAt = Date.now();

    configureAudioWindowPaths({
        preloadPath: path.join(__dirname, 'preload-audio.js'),
        htmlFilePath: audioWindowHtmlPath(__dirname),
        htmlBaseUrl: audioWindowDevUrl(),
    });
    // Default sink until show-folder settings load.
    syncAudioOutputsFromSettings(undefined);

    mainWindow = new BrowserWindow({
        width: 800,
        height: 600,
        icon: iconPath,
        show: false, // don't show until ready

        webPreferences: {
            preload: faultPreloadPath(path.join(__dirname, 'preload.js')),
            contextIsolation: true,
            webSecurity: false,
            additionalArguments: [
                showFolder ? `--show-folder=${showFolder}` : undefined,
                `--show-welcome=${showWelcomeOnLaunch ? 'true' : 'false'}`,
            ].filter(Boolean) as string[],
            // enableWebGL: true,
            offscreen: false,
        },
    });

    watchRenderer(mainWindow, captureRendererConsole(mainWindow.webContents, 'main'));
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
        console.error('wc render-process-gone', details);
    });
    mainWindow.webContents.on('did-finish-load', () => {
        console.log('main window did-finish-load');
    });
    mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
        console.error('main window preload-error', preloadPath, error);
        reportDiagEvent('renderer-error', `preload-error: ${error.message}`, error.stack);
    });
    mainWindow.webContents.on('did-fail-load', (_event, code, desc, url) => {
        console.error('did-fail-load', { code, desc, url });
        reportDiagEvent('did-fail-load', desc, undefined, { code, url });
    });
    // Windows only: logoff / shutdown / restart is now unstoppable, so the
    // process deaths that follow are not crashes.
    mainWindow.on('session-end', () => {
        console.log('session-end: suppressing process-gone diagnostics');
        noteSessionEnding();
        markSessionEnding();
    });

    const url = loadsFromDevServer()
        ? 'http://localhost:5173' // Vite dev server
        : faultPageUrl(`file://${path.join(__dirname, '../dist/index.html')}`);

    console.log('Loading URL:', url);
    mainWindow.loadURL(url);

    if (/*true ||*/ loadsFromDevServer() || process.env.EZP_OPEN_DEVTOOLS) {
        mainWindow.webContents.openDevTools(); // Open dev tools in development (or prod, be smart)
    }

    // Tear down the splash and reveal the main window. Idempotent: the
    // alwaysOnTop (TOPMOST) splash must never outlive startup, or it sits on top
    // of and hides modal dialogs like the auto-update prompt (~10s in). We run
    // this on ready-to-show and, as a safety net, on a hard fallback timer in
    // case ready-to-show never fires (e.g. the renderer failed to load).
    const SPLASH_MIN_MS = 1000;
    let startupFinished = false;
    const finishStartup = () => {
        if (startupFinished) return;
        // Hold the splash up for a minimum time so a fast startup doesn't flash it.
        const remaining = SPLASH_MIN_MS - (Date.now() - splashShownAt);
        if (remaining > 0) {
            setTimeout(finishStartup, remaining);
            return;
        }
        startupFinished = true;
        clearTimeout(splashFallback);
        if (!splash.isDestroyed()) splash.destroy();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
            mainWindow.setAlwaysOnTop(true);
            mainWindow.setAlwaysOnTop(false);
        }
    };
    mainWindow.once('ready-to-show', finishStartup);
    // Fire well before the auto-update prompt's ~10s delay so a stuck splash
    // cannot cover it.
    const splashFallback = setTimeout(finishStartup, 8000);
    const handleCloseRequest = async (event: ElectronEvent) => {
        if (!mainWindow) return;
        if (!isScheduleActive()) {
            // Preserve macOS behavior
            if (process.platform === 'darwin') {
                app.quit();
            }
            return;
        }

        event.preventDefault();
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Exit', 'Cancel'],
            defaultId: 0,
            cancelId: 1,
            title: 'Exit EZPlayer?',
            message: 'A schedule is currently running. Do you want to exit?',
            detail: 'Exiting will turn off all pixels and stop the active schedule.',
            noLink: true,
            normalizeAccessKeys: true,
        });

        if (response === 0) {
            isQuitting = true;
            try {
                await stopPlayerPlayback();
            } catch (err) {
                console.error(`Failed to stop player playback: ${err}`);
            }
            app.quit();
        }
    };

    mainWindow.on('close', (event) => {
        if (isQuitting) {
            return;
        }
        void handleCloseRequest(event);
    });
    mainWindow.on('closed', () => {
        destroyAllAudioWindows();
        mainWindow = null;
        // app quit?
    });
};

let playWorker: Worker | null = null;

async function startPlaybackWorker(): Promise<Worker> {
    const worker = new Worker(path.join(__dirname, 'workers/playbackmaster.js'), {
        workerData: {
            name: 'main',
            logFile: path.join(app.getPath('logs'), 'playbackmain.log'),
        } satisfies PlaybackWorkerData,
    });
    // The worker forwards errors it survives; 'error' is for those that end it.
    worker.on('message', (msg: WorkerToMainMessage) => {
        if (msg.type === 'uncaught') reportDiagEvent('worker-error', `playback: ${msg.message}`, msg.stack, msg.what);
    });
    worker.on('error', (err) => {
        console.error('[playback-worker] error:', err);
        reportDiagEvent('worker-error', `playback: ${err.message}`, err.stack);
    });
    worker.on('exit', (code) => {
        if (!isQuitting) console.error(`[playback-worker] exited with code ${code}`);
    });
    await new Promise<void>((resolve) => {
        const onMessage = (msg: { type?: string }) => {
            if (msg.type === 'ready') {
                worker.off('message', onMessage);
                resolve();
            }
        };
        worker.on('message', onMessage);
    });
    return worker;
}

/** The `headless` verb: full player with no visible windows, dialogs become
 *  fail-fast exit codes. `--local-audio` adds a hidden audio renderer. */
async function startHeadless() {
    const resolved = await ensureExclusiveFolderHeadless();
    if ('error' in resolved) {
        console.error(`EZPlayer headless: ${resolved.error}`);
        // app.quit() always exits 0; nothing needs before-quit cleanup yet
        app.exit(resolved.exitCode);
        return;
    }
    console.log(`EZPlayer headless: using show folder ${resolved.folder}`);

    // Decoding always feeds web/cloud clients. Local speakers need the hidden
    // renderer window, which works under --ozone-platform=headless as well.
    const localAudio = process.argv.includes('--local-audio');
    setAudioWindowsEnabled(localAudio);
    if (localAudio) {
        configureAudioWindowPaths({
            preloadPath: path.join(__dirname, 'preload-audio.js'),
            htmlFilePath: audioWindowHtmlPath(__dirname),
            htmlBaseUrl: audioWindowDevUrl(),
        });
        // Publishes this machine's output devices to LAN clients.
        ensureAudioDeviceProbe();
        console.log('EZPlayer headless: local audio enabled');
    }
    setMatrixWindowsEnabled(false);

    // persist:false — never write headless CLI values into stored preferences
    const portInfo = getWebPort({ persist: false });
    const kioskPortInfo = getKioskPort({ persist: false });

    playWorker = await startPlaybackWorker();

    registerFileListHandlers();
    await registerContentHandlers(null, playWorker);

    // Without this the updater keeps electron-updater's defaults (silent
    // auto-download, install on quit) and never reports status to web clients.
    if (app.isPackaged) {
        registerAutoUpdateHandlers(null);
    }

    // Stop playback, then app.quit() so 'before-quit' releases the folder lock.
    const shutdown = (signal: NodeJS.Signals) => {
        if (isQuitting) return;
        isQuitting = true;
        console.log(`EZPlayer headless: ${signal} received, shutting down`);
        void stopPlayerPlayback()
            .catch((err) => console.error(`Failed to stop player playback: ${err}`))
            .finally(() => app.quit());
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    try {
        await setUpServerWorker({
            port: portInfo.port,
            portSource: portInfo.source,
            playWorker,
            mainWindow: null,
            getMainWindow,
            distDir: __dirname,
            kioskPort: kioskPortInfo?.port,
            kioskPortSource: kioskPortInfo?.source,
            noCloudUploads: process.argv.includes('--no-cloud-uploads'),
        });
    } catch (e) {
        console.error(e);
    }

    // No renderer to send ipcUIConnect — load the show content ourselves.
    await loadShowFolder();
    console.log(`EZPlayer headless: ready on web port ${portInfo.port}`);
}

// app.exit() tears down abruptly, so flush stdout first (the empty write's
// callback fires after buffered output drains) to avoid truncating output.
const exitFlushed = (code: number) => process.stdout.write('', () => app.exit(code));

if (isToolVerb()) {
    // Text-only verbs (discover/interfaces) run and exit without ever creating a
    // window or starting workers — unlike `headless`, which is a full player with
    // no windows.
    runCli(getCliArgs()).then(exitFlushed, (e) => {
        console.error(e);
        exitFlushed(1);
    });
} else
    app.whenReady().then(async () => {
        console.log(`Starting EZPlayer Version: ${JSON.stringify(ezpVersions, undefined, 4)}`);
        // Warm the GPU/OS snapshot that rides along with crash reports.
        primeDiagEnv();

        // AudioContext.setSinkId needs speaker-selection granted. Granting all
        // matches what Electron does with no handler installed.
        session.defaultSession.setPermissionCheckHandler(() => true);
        session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
            callback(true);
        });

        // `reset [--no-cloud]` (or a legacy --reset* flag) — wipe persisted state
        // and quit without starting a show. Needs the session, hence after ready.
        const resetArgs = getResetArgs();
        if (resetArgs) {
            const code = await runReset(resetArgs);
            if (code === 0) app.quit();
            else exitFlushed(code);
            return;
        }

        const unknownVerb = getUnknownVerb();
        if (unknownVerb) {
            console.error(`EZPlayer: unknown command '${unknownVerb}'\n\n${cliUsage()}`);
            app.exit(64);
            return;
        }

        // Below the minimum the player stalls or gets OOM-killed mid-show; refuse up front.
        const ram = totalmem();
        if (!hasMinimumRam(ram)) {
            const msg = insufficientRamMessage(ram);
            console.error(`EZPlayer: ${msg}`);
            if (!isHeadless()) dialog.showErrorBox('EZPlayer cannot start', msg);
            exitFlushed(69); // EX_UNAVAILABLE
            return;
        }

        console.log('GPU feature status:', JSON.stringify(app.getGPUFeatureStatus()));
        // Takes effect from here on when the setting is "always"; playback status refines it.
        syncPowerBlock(undefined);
        pruneCrashDumps();
        for (const prev of beginSession(ezpVersions.version)) {
            if (prev.sessionEnding) {
                console.log(`Previous run (pid ${prev.pid}, ${prev.version}) ended with the OS session`);
                continue;
            }
            console.warn(
                `Previous run (pid ${prev.pid}, ${prev.version}, started ${prev.startedAt}) did not exit normally`,
            );
            // No dump since it started suggests power loss or a kill rather than a crash.
            const logTail = previousRunLogTail();
            reportDiagEvent('unclean-exit', 'previous run did not exit normally', undefined, {
                ...prev,
                ...crashDumpsSince(Date.parse(prev.startedAt)),
                ...(logTail ? { logTail } : {}),
            });
        }
        startOutboxRetry();
        injectMainFaults();

        if (isHeadless()) {
            await startHeadless();
            return;
        }

        const shouldShowWelcome = !(await hasValidConfiguredShowFolder());
        let showFolderSpec: string | null = null;
        if (!shouldShowWelcome) {
            // Allow multiple Electron instances (do NOT call requestSingleInstanceLock)
            showFolderSpec = await ensureExclusiveFolder();
            if (!showFolderSpec) {
                app.quit();
                return;
            }
        }

        const portInfo = getWebPort();
        const port = portInfo.port;
        const portSource = portInfo.source;

        const kioskPortInfo = getKioskPort();
        const kioskPort = kioskPortInfo?.port;
        const kioskPortSource = kioskPortInfo?.source;

        playWorker = await startPlaybackWorker();

        registerFileListHandlers();
        createWindow(showFolderSpec ?? undefined, shouldShowWelcome);

        // Renderer reads this on Welcome mount via electronAPI.getWelcomeShowCloud.
        ipcMain.handle('ipcGetWelcomeShowCloud', async () => getWelcomeShowCloud());

        await registerContentHandlers(mainWindow, playWorker);

        if (app.isPackaged) {
            registerAutoUpdateHandlers(mainWindow!);
        }

        // Start web server / WebSocket in worker thread
        try {
            await setUpServerWorker({
                port,
                portSource,
                playWorker,
                mainWindow,
                getMainWindow,
                distDir: __dirname, // Pass __dirname from main.ts to ensure correct path resolution
                kioskPort,
                kioskPortSource,
            });
        } catch (e) {
            console.error(e);
        }
    });

app.on('before-quit', async () => {
    noteQuitting();
    cleanupAutoUpdate();
    await appsStopAll();
    await shutdownServerWorker();
    await closeShowFolder();
});

app.on('window-all-closed', () => {
    // Quit on all platforms, including macOS
    app.quit();
});

// Note: 'activate' handler removed since we now quit on window close on macOS
// If we want to support reopening windows via dock click, we can restore this
// app.on('activate', async () => {
//     // This is for MacOS - for relaunching.  Use prev folder if we can get it.
//     if (BrowserWindow.getAllWindows().length === 0) {
//         const sf = await ensureExclusiveFolder();
//         if (sf) {
//             createWindow(sf);
//         }
//     }
// });
