/**
 * Reconcile known controllers (xLights ∪ our records) against live scan
 * results, joined by address. Pure and dependency-free so it can run
 * client-side and re-derive as devices stream in.
 */

import type {
    KnownController,
    ControllerGridRow,
    ControllerInputInfo,
    ControllerOutputIntent,
    DiscoveredController,
    ControllerPortIntent,
    ControllerPort,
    ControllerSerialPort,
    ControllerSerialPortIntent,
    PortReconcile,
    SerialPortReconcile,
    ControllerPanelMatrix,
    ControllerPanelMatrixIntent,
    PanelMatrixReconcile,
    ControllerVirtualMatrix,
    ControllerVirtualMatrixIntent,
    VirtualMatrixReconcile,
    ControllerHealth,
    ControllerNetwork,
    EzpControllerRecord,
    PortSettingsValues,
    PortSettingsCheck,
} from '../types/ControllerOps';
import type { PortDriftKind, PortDriftSeverity } from '../types/ControllerOps';
import { activeStateFrom } from '../types/ControllerOps';
import type { ControllerStatus } from '../types/DataTypes';

/**
 * Merge persisted records/overrides onto the xLights-derived known set, by name:
 * a matching record overrides address/active/identity (source → 'both'), a
 * `deleted` record hides the entry, and an unmatched record is added as
 * 'ezp'-sourced.
 */
export function applyOverrides(xlights: KnownController[], records: EzpControllerRecord[]): KnownController[] {
    const byName = new Map(records.map((r) => [r.name, r]));
    const seen = new Set<string>();
    const out: KnownController[] = [];

    for (const k of xlights) {
        seen.add(k.name);
        const r = byName.get(k.name);
        if (r?.deleted) continue;
        if (!r) {
            out.push(k);
            continue;
        }
        const role = activeStateFrom(r.active);
        out.push({
            ...k,
            address: r.address ?? k.address,
            // The boolean stays a boolean: "is this controller in the show".
            active: role ? role !== 'disabled' : k.active,
            // The layout's own word is kept as it was. The record's role sits
            // beside it rather than overwriting it, so resolving the two is
            // one function's job and drift still has a baseline to compare.
            enableState: k.enableState,
            ...(role ? { role } : {}),
            ...(r.presumeUp ? { presumeUp: true } : {}),
            vendor: r.vendor ?? k.vendor,
            model: r.model ?? k.model,
            variant: r.variant ?? k.variant,
            fpsOverride: r.fpsOverride,
            forceLocalIPOverride: r.forceLocalIP,
            portSettingsOverride: r.portSettings,
            cardSchedule: r.cardSchedule,
            cardFolder: r.cardFolder,
            source: 'both',
        });
    }

    // Records with no xLights backing (own records / promoted ghosts).
    for (const r of records) {
        if (seen.has(r.name) || r.deleted) continue;
        const role = activeStateFrom(r.active);
        out.push({
            name: r.name,
            address: r.address,
            active: role !== 'disabled',
            // No layout entry, so there is nothing for the record to defer to:
            // an own record with no role of its own is a plain controller.
            enableState: role === 'disabled' ? 'disabled' : 'enabled',
            ...(role ? { role } : {}),
            ...(r.presumeUp ? { presumeUp: true } : {}),
            vendor: r.vendor,
            model: r.model,
            variant: r.variant,
            fpsOverride: r.fpsOverride,
            forceLocalIPOverride: r.forceLocalIP,
            portSettingsOverride: r.portSettings,
            cardSchedule: r.cardSchedule,
            cardFolder: r.cardFolder,
            source: 'ezp',
        });
    }

    return out;
}

/** Stable identity for a scanned device (its shared-state key, else its IP). */
function deviceKey(d: DiscoveredController): string {
    return d.id || d.ip;
}

export function reconcileControllers(known: KnownController[], devices: DiscoveredController[]): ControllerGridRow[] {
    // Index by IP and lowercased hostname; first-seen wins so a device reached
    // both directly and via a proxy (two rows, same IP) doesn't double-claim.
    const byIp = new Map<string, DiscoveredController>();
    const byHost = new Map<string, DiscoveredController>();
    for (const d of devices) {
        if (!byIp.has(d.ip)) byIp.set(d.ip, d);
        if (d.hostname) {
            const h = d.hostname.toLowerCase();
            if (!byHost.has(h)) byHost.set(h, d);
        }
    }

    // Claim by IP, not device row, so matching one row absorbs same-IP duplicates.
    const claimedIps = new Set<string>();
    const rows: ControllerGridRow[] = [];

    // Known records → present (address matched a scan) or absent.
    for (const k of known) {
        const addr = k.address?.trim();
        const device = addr ? (byIp.get(addr) ?? byHost.get(addr.toLowerCase())) : undefined;
        if (device) claimedIps.add(device.ip);
        // A device we once saw but that no longer answers keeps its last-known
        // detail on the row, yet the record is absent until it answers again.
        // A controller told to presume up is never reported absent: it is
        // known to serve while dropping pings, which is the whole point of
        // the flag. Distinguishing "absent" from "never looked" needs the
        // liveness the scan does not carry, so `overlayHealth` does that.
        rows.push({
            key: k.name,
            state: device && !device.unreachable ? 'present' : k.presumeUp ? 'presumed' : 'absent',
            name: k.name,
            address: k.address,
            device,
            vendor: k.vendor,
            model: k.model,
            protocol: k.protocol,
            active: k.active,
            enableState: k.enableState,
            role: k.role,
            presumeUp: k.presumeUp,
            source: k.source,
            intent: k.ports,
            modelIntents: k.modelIntents,
            serialIntent: k.serialPorts,
            panelMatrixIntent: k.panelMatrices,
            virtualMatrixIntent: k.virtualMatrices,
            pixelPortCount: k.pixelPortCount ?? device?.pixelPortCount,
            serialPortCount: k.serialPortCount ?? device?.serialPortCount,
            outputs: k.outputs,
            startChannel: k.startChannel,
            maxFps: k.maxFps,
            fpsOverride: k.fpsOverride,
            forceLocalIP: k.forceLocalIP,
            forceLocalIPOverride: k.forceLocalIPOverride,
            fullxLightsControl: k.fullxLightsControl,
            portSettingsOverride: k.portSettingsOverride,
            defaultBrightness: k.defaultBrightness,
            defaultGamma: k.defaultGamma,
            cardSchedule: k.cardSchedule,
            cardFolder: k.cardFolder,
        });
    }

    // Scanned devices no record claimed → unregistered "ghosts". One that has
    // since stopped answering is just stale noise, not a find worth a row.
    for (const d of devices) {
        if (claimedIps.has(d.ip) || d.unreachable) continue;
        rows.push({
            key: `ghost:${deviceKey(d)}`,
            state: 'unregistered',
            device: d,
            vendor: d.vendor,
            model: d.model,
        });
    }

    return rows;
}

/**
 * Reconcile per-port intent against the device's actual config, over the union
 * of both port sets — the non-`ok` rows are the "reconfiguration needed" list.
 * Model names compare as sets (case-insensitive match, case-preserving output)
 * and inform display only; pixel counts, then start channels, decide the kind.
 *
 * Devices number channels either absolutely (as xLights does) or relative to
 * the controller's own start, so a port's start is right when it is at the
 * intended channel in either frame; `controllerStart` (absolute, 1-based)
 * gives the relative frame. Without it only the absolute frame is accepted.
 */
/** Canonical form for model-set comparison: multi-string models upload as
 *  "<model>-str-<n>" (xLights naming), so strip that suffix before matching
 *  against the intent's bare model names. */
const modelCompareKey = (name: string): string => name.toLowerCase().replace(/-str-\d+$/, '');

/**
 * Drivers where an output the show does not describe still changes what the
 * described outputs do.
 *
 * WLED maps incoming channels onto LEDs by each bus's own range, so a bus left
 * over from another configuration overlaps the ranges of the buses we do set,
 * and the board lights the wrong pixels. Everywhere else an output on a port
 * the show does not use is inert: nothing is sent to it.
 */
const EXTRAS_CONFLICT_DRIVERS = new Set(['WLED']);

/** The weight of a drift kind on its own, with no driver to qualify it. */
export function portDriftSeverity(drift: PortDriftKind): PortDriftSeverity {
    if (drift === 'ok') return 'ok';
    return drift === 'unexpected' ? 'extra' : 'conflict';
}

/** Channels a device port covers: its channel span when it reports one, else
 *  its pixels at the width its color order implies. */
export function devicePortChannels(a: {
    pixels?: number;
    startChannel?: number;
    endChannel?: number;
    colorOrder?: string;
}): number | undefined {
    if (a.startChannel !== undefined && a.endChannel !== undefined && a.endChannel >= a.startChannel) {
        return a.endChannel - a.startChannel + 1;
    }
    if (a.pixels === undefined) return undefined;
    return a.pixels * devicePixelWidth(a.colorOrder);
}

/** Channels per pixel as the device counts them: four for an RGBW order, else three. */
function devicePixelWidth(colorOrder?: string): number {
    return (colorOrder?.trim().length ?? 0) >= 4 ? 4 : 3;
}

/** Whether a device port holds what the layout puts there. Equal pixel counts
 *  settle it; otherwise the layout's channels, counted in the device's own
 *  pixels, must come to the device's count — thirteen one-channel nodes are
 *  five pixels to a controller that counts in threes. */
export function portCountAgrees(
    intendedPixels: number | undefined,
    intendedChannels: number | undefined,
    actualPixels: number | undefined,
    actualColorOrder?: string,
    /** The pixels the port lights when the controller repeats some: a device may count those instead. */
    intendedLitPixels?: number,
): boolean {
    if (intendedPixels === undefined || actualPixels === undefined) return true;
    if (intendedPixels === actualPixels || intendedLitPixels === actualPixels) return true;
    if (intendedChannels === undefined) return false;
    return Math.ceil(intendedChannels / devicePixelWidth(actualColorOrder)) === actualPixels;
}

/** What a port's settings are held to; without one, settings are not compared. */
export interface PortSettingsCheckOptions {
    check: PortSettingsCheck;
    /** The controller's defaults, which a managed reconfigure stamps on an
     *  unset setting; 100% and 1.0 when xLights gives none. */
    defaultBrightness?: number;
    defaultGamma?: number;
    /** The device's fixed gamma steps, when it has them; a layout value between
     *  two steps is met by either. */
    gammaSteps?: number[];
}

/** The settings a port is held to: what the layout sets, plus the controller's
 *  defaults for the rest when every setting is managed. */
export function intendedPortSettings(layout: PortSettingsValues, opts: PortSettingsCheckOptions): PortSettingsValues {
    if (opts.check === 'none') return {};
    const out: PortSettingsValues = {};
    const colorOrder = layout.colorOrder ?? (opts.check === 'all' ? 'RGB' : undefined);
    const brightness = layout.brightness ?? (opts.check === 'all' ? (opts.defaultBrightness ?? 100) : undefined);
    const gamma = layout.gamma ?? (opts.check === 'all' ? (opts.defaultGamma ?? 1.0) : undefined);
    // A managed reconfigure writes no nulls where the layout sets none.
    const nullPixels = layout.nullPixels ?? (opts.check === 'all' ? 0 : undefined);
    const endNullPixels = layout.endNullPixels ?? (opts.check === 'all' ? 0 : undefined);
    if (colorOrder !== undefined) out.colorOrder = colorOrder;
    if (brightness !== undefined) out.brightness = brightness;
    if (gamma !== undefined) out.gamma = gamma;
    if (nullPixels !== undefined) out.nullPixels = nullPixels;
    if (endNullPixels !== undefined) out.endNullPixels = endNullPixels;
    return out;
}

/** Whether a device gamma meets the intended one: equal to a tenth, or, on a
 *  device with fixed steps, the step on either side of the intended value. */
function gammaMet(intended: number, actual: number, steps?: number[]): boolean {
    if (Math.abs(intended - actual) < 0.05) return true;
    if (!steps?.length) return false;
    const below = Math.max(...steps.filter((s) => s <= intended));
    const above = Math.min(...steps.filter((s) => s >= intended));
    return Math.abs(actual - below) < 0.05 || Math.abs(actual - above) < 0.05;
}

/** One line per setting on which the device differs from what it is held to.
 *  A setting either side leaves out is not compared. */
export function portSettingsDrift(
    intended: PortSettingsValues,
    actual: PortSettingsValues,
    gammaSteps?: number[],
): string[] {
    const notes: string[] = [];
    if (
        intended.colorOrder !== undefined &&
        actual.colorOrder !== undefined &&
        intended.colorOrder.trim().toUpperCase() !== actual.colorOrder.trim().toUpperCase()
    ) {
        notes.push(`color order ${actual.colorOrder} (xLights ${intended.colorOrder})`);
    }
    if (
        intended.brightness !== undefined &&
        actual.brightness !== undefined &&
        Math.round(intended.brightness) !== Math.round(actual.brightness)
    ) {
        notes.push(`brightness ${actual.brightness}% (xLights ${intended.brightness}%)`);
    }
    // Gamma to a tenth, the precision devices report.
    if (
        intended.gamma !== undefined &&
        actual.gamma !== undefined &&
        !gammaMet(intended.gamma, actual.gamma, gammaSteps)
    ) {
        notes.push(`gamma ${actual.gamma} (xLights ${intended.gamma})`);
    }
    if (
        intended.nullPixels !== undefined &&
        actual.nullPixels !== undefined &&
        intended.nullPixels !== actual.nullPixels
    ) {
        notes.push(`null pixels ${actual.nullPixels} (xLights ${intended.nullPixels})`);
    }
    if (
        intended.endNullPixels !== undefined &&
        actual.endNullPixels !== undefined &&
        intended.endNullPixels !== actual.endNullPixels
    ) {
        notes.push(`end null pixels ${actual.endNullPixels} (xLights ${intended.endNullPixels})`);
    }
    return notes;
}

/** A protocol name as compared: "DMX-Open" and "dmx" are both dmx. */
function serialProtocolKey(protocol: string): string {
    return protocol.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A note when the device runs the port under a different protocol family. */
function serialProtocolDrift(intended?: string, actual?: string): string[] {
    if (intended === undefined || actual === undefined) return [];
    const i = serialProtocolKey(intended);
    const a = serialProtocolKey(actual);
    if (i.startsWith(a) || a.startsWith(i)) return [];
    return [`protocol ${actual} (xLights ${intended})`];
}

/** The settings a device reports for a port, leaving out what it does not say. */
function reportedPortSettings(a: ControllerPort): PortSettingsValues {
    const out: PortSettingsValues = {};
    if (a.colorOrder !== undefined) out.colorOrder = a.colorOrder;
    if (a.brightness !== undefined) out.brightness = a.brightness;
    if (a.gamma !== undefined) out.gamma = a.gamma;
    if (a.nullPixels !== undefined) out.nullPixels = a.nullPixels;
    if (a.endNullPixels !== undefined) out.endNullPixels = a.endNullPixels;
    return out;
}

export function reconcilePorts(
    intent: ControllerPortIntent[],
    actual: ControllerPort[],
    controllerStart?: number,
    driverType?: string,
    settings?: PortSettingsCheckOptions,
): PortReconcile[] {
    const extraSeverity: PortDriftSeverity =
        driverType && EXTRAS_CONFLICT_DRIVERS.has(driverType) ? 'conflict' : 'extra';
    const byPort = new Map<number, PortReconcile>();
    const intendedStarts = new Map(intent.map((i) => [i.port, i.startChannel]));
    const intentByPort = new Map(intent.map((i) => [i.port, i]));
    const startOk = (intended: number, actualStart: number): boolean =>
        actualStart === intended || (controllerStart !== undefined && actualStart === intended - (controllerStart - 1));

    for (const i of intent) {
        if (!i.models.length && !i.pixels) continue; // nothing intended here
        byPort.set(i.port, {
            port: i.port,
            intendedModels: i.models,
            intendedModelLabels: i.modelLabels,
            intendedPixels: i.pixels,
            intendedChannels: i.channels,
            drift: 'missing', // no actual seen yet
        });
    }

    for (const a of actual) {
        const active = (a.pixels ?? 0) > 0;
        // Prefer the typed per-model list; fall back to the joined string.
        const actualModels = a.models ?? (a.model ? [a.model] : undefined);
        const actualModel = a.model ?? actualModels?.join(' + ');
        const row = byPort.get(a.port);
        if (row) {
            row.actualModel = actualModel;
            row.actualModels = actualModels;
            if (actualModels) {
                const actualSet = new Set(actualModels.map(modelCompareKey));
                const intendedSet = new Set(row.intendedModels.map(modelCompareKey));
                row.missingModels = row.intendedModels.filter((m) => !actualSet.has(modelCompareKey(m)));
                row.extraModels = actualModels.filter((m) => !intendedSet.has(modelCompareKey(m)));
            }
            row.actualPixels = a.pixels;
            row.actualChannels = devicePortChannels(a);
            const intendedStart = intendedStarts.get(a.port);
            if (!active) row.drift = 'missing';
            else if (
                !portCountAgrees(
                    row.intendedPixels,
                    row.intendedChannels,
                    a.pixels,
                    a.colorOrder,
                    intentByPort.get(a.port)?.litPixels,
                )
            )
                row.drift = 'count';
            else if (
                intendedStart !== undefined &&
                a.startChannel !== undefined &&
                a.universe === undefined &&
                !startOk(intendedStart, a.startChannel)
            ) {
                row.drift = 'start';
                row.intendedStart = intendedStart;
                row.actualStart = a.startChannel;
            } else {
                row.drift = 'ok';
                // Counts and start agree; now the settings.
                if (settings && settings.check !== 'none') {
                    const want = intendedPortSettings(intentByPort.get(a.port) ?? {}, settings);
                    const have = reportedPortSettings(a);
                    const notes = portSettingsDrift(want, have, settings.gammaSteps);
                    if (notes.length) {
                        row.drift = 'settings';
                        row.intendedSettings = want;
                        row.actualSettings = have;
                        row.settingsNotes = notes;
                    }
                }
            }
        } else if (active) {
            byPort.set(a.port, {
                port: a.port,
                intendedModels: [],
                actualModel,
                actualModels,
                extraModels: actualModels, // nothing intended ⇒ every model is extra
                actualPixels: a.pixels,
                actualChannels: devicePortChannels(a),
                drift: 'unexpected',
            });
        }
    }

    return [...byPort.values()]
        .sort((x, y) => x.port - y.port)
        .map((r) => ({ ...r, severity: r.drift === 'unexpected' ? extraSeverity : portDriftSeverity(r.drift) }));
}

/**
 * Serial ports: intent against the device's serial outputs. `controllerStart`
 * lets a device that numbers channels from its own first one agree with the
 * layout's absolute numbers.
 */
export function reconcileSerialPorts(
    intent: ControllerSerialPortIntent[] | undefined,
    actual: ControllerSerialPort[] | undefined,
    controllerStart?: number,
): SerialPortReconcile[] {
    const byPort = new Map<number, SerialPortReconcile>();
    const intendedStarts = new Map<number, number | undefined>();
    const startOk = (intended: number, actualStart: number): boolean =>
        actualStart === intended || (controllerStart !== undefined && actualStart === intended - (controllerStart - 1));
    for (const i of intent ?? []) {
        if (!i.models.length && !i.channels) continue;
        intendedStarts.set(i.port, i.startChannel);
        byPort.set(i.port, {
            port: i.port,
            intendedModels: i.models,
            intendedChannels: i.channels,
            intendedProtocol: i.protocol,
            drift: 'missing',
        });
    }
    for (const a of actual ?? []) {
        // A port the device describes is configured; a channel count is one way
        // of saying so, but a Falcon gives none and sends a whole frame.
        const active =
            a.channels !== undefined ? a.channels > 0 : a.protocol !== undefined || a.startChannel !== undefined;
        const row = byPort.get(a.port);
        if (row) {
            row.actualModel = a.model;
            row.actualChannels = a.channels;
            row.actualProtocol = a.protocol;
            const intendedStart = intendedStarts.get(a.port);
            if (!active) row.drift = 'missing';
            // A controller may pad a short DMX stream (FPP/HinksPix floor at
            // 16); more channels than intended is harmless, fewer is drift.
            else if (
                row.intendedChannels !== undefined &&
                a.channels !== undefined &&
                a.channels < row.intendedChannels
            )
                row.drift = 'count';
            else if (
                intendedStart !== undefined &&
                a.startChannel !== undefined &&
                a.universe === undefined &&
                !startOk(intendedStart, a.startChannel)
            ) {
                row.drift = 'start';
                row.intendedStart = intendedStart;
                row.actualStart = a.startChannel;
            } else {
                row.drift = 'ok';
                const notes = serialProtocolDrift(row.intendedProtocol, a.protocol);
                if (notes.length) {
                    row.drift = 'settings';
                    row.settingsNotes = notes;
                }
            }
        } else if (active) {
            byPort.set(a.port, {
                port: a.port,
                intendedModels: [],
                actualModel: a.model,
                actualChannels: a.channels,
                actualProtocol: a.protocol,
                drift: 'unexpected',
            });
        }
    }
    return [...byPort.values()]
        .sort((x, y) => x.port - y.port)
        .map((r) => ({ ...r, severity: portDriftSeverity(r.drift) }));
}

/** FPP drivers for HUB75 panels on a hat or cape. */
const CAPE_PANEL_DRIVERS = new Set(['BBShiftPanel', 'BBBMatrix', 'LEDscapeMatrix', 'RGBMatrix']);

/**
 * Whether a matrix's driver is one the model's protocol accepts: the ColorLight
 * protocol wants a ColorLight receiver, the Hat/Cap/Cape one a HUB75 driver,
 * and plain "LED Panel Matrix" takes whatever the controller has.
 */
function panelDriverServes(protocol: string | undefined, driver: string | undefined): boolean {
    if (!driver) return true;
    const p = (protocol ?? '').toLowerCase();
    if (p.endsWith('- colorlight')) return driver === 'ColorLight5a75';
    if (p.endsWith('- hat/cap/cape')) return CAPE_PANEL_DRIVERS.has(driver);
    return true;
}

/**
 * LED panel matrices: intent against the controller's matrices by number. The
 * matrix itself (panels, wiring, size) belongs to the controller, so only
 * what an upload sets is drift (enabled, start channel, a driver the protocol
 * accepts), plus a matrix too small for the models on it. `includeIdle` also
 * lists disabled matrices no model uses, for the port map.
 */
export function reconcilePanelMatrices(
    intent: ControllerPanelMatrixIntent[] | undefined,
    actual: ControllerPanelMatrix[] | undefined,
    opts: { includeIdle?: boolean } = {},
): PanelMatrixReconcile[] {
    const byPort = new Map<number, PanelMatrixReconcile>();
    for (const i of intent ?? []) {
        byPort.set(i.port, {
            port: i.port,
            intendedModels: i.models,
            intendedStartChannel: i.startChannel,
            intendedChannels: i.channels,
            intendedProtocol: i.protocol,
            intendedWidth: i.width,
            intendedHeight: i.height,
            drift: 'missing',
            notes: [`the controller has no LED panel matrix ${i.port}`],
        });
    }
    for (const a of actual ?? []) {
        const fromDevice = {
            actualDriver: a.driver,
            actualEnabled: a.enabled,
            actualStartChannel: a.startChannel,
            actualChannels: a.channels,
            actualWidth: a.width,
            actualHeight: a.height,
            actualName: a.name,
        };
        const row = byPort.get(a.port);
        if (!row) {
            if (a.enabled || opts.includeIdle) {
                byPort.set(a.port, {
                    port: a.port,
                    intendedModels: [],
                    ...fromDevice,
                    drift: a.enabled ? 'unexpected' : 'ok',
                    notes: a.enabled ? ['enabled on the controller, but no xLights model uses it'] : [],
                });
            }
            continue;
        }
        Object.assign(row, fromDevice);
        if (!a.enabled) {
            row.drift = 'missing';
            row.notes = ['disabled on the controller'];
            continue;
        }
        const notes: string[] = [];
        if (!panelDriverServes(row.intendedProtocol, a.driver)) {
            notes.push(`xLights expects ${row.intendedProtocol}, but the controller's matrix is ${a.driver}`);
        }
        if (row.intendedStartChannel !== undefined && a.startChannel !== row.intendedStartChannel) {
            notes.push(`starts at channel ${a.startChannel}; xLights starts it at ${row.intendedStartChannel}`);
        }
        if (row.intendedChannels !== undefined && a.channels < row.intendedChannels) {
            notes.push(`holds ${a.channels} channels; the models on it need ${row.intendedChannels}`);
        }
        row.drift = notes.length ? 'count' : 'ok';
        row.notes = notes;
    }
    return [...byPort.values()]
        .sort((x, y) => x.port - y.port)
        .map((r) => ({ ...r, severity: portDriftSeverity(r.drift) }));
}

/**
 * HDMI virtual matrices: one per model, matched by the model name the upload
 * stores on the matrix. Everything about a virtual matrix comes from the
 * model, so start, size, channel count and output all count as drift. A
 * matrix no model claims is `unexpected` while enabled; `includeIdle` lists
 * the disabled ones too.
 */
export function reconcileVirtualMatrices(
    intent: ControllerVirtualMatrixIntent[] | undefined,
    actual: ControllerVirtualMatrix[] | undefined,
    opts: { includeIdle?: boolean } = {},
): VirtualMatrixReconcile[] {
    const byName = new Map<string, VirtualMatrixReconcile>();
    for (const i of intent ?? []) {
        byName.set(i.model, {
            name: i.model,
            port: i.port,
            intendedStartChannel: i.startChannel,
            intendedChannels: i.channels,
            intendedWidth: i.width,
            intendedHeight: i.height,
            drift: 'missing',
            notes: ['the controller has no virtual matrix for this model'],
        });
    }
    const unclaimed: VirtualMatrixReconcile[] = [];
    (actual ?? []).forEach((a, index) => {
        const fromDevice = {
            actualEnabled: a.enabled,
            actualStartChannel: a.startChannel,
            actualChannels: a.channels,
            actualWidth: a.width,
            actualHeight: a.height,
            actualDevice: a.device,
        };
        const row = a.name !== undefined ? byName.get(a.name) : undefined;
        if (!row) {
            if (a.enabled || opts.includeIdle) {
                unclaimed.push({
                    name: a.name ?? a.device ?? `matrix ${index + 1}`,
                    port: a.port,
                    ...fromDevice,
                    drift: a.enabled ? 'unexpected' : 'ok',
                    notes: a.enabled ? ['enabled on the controller, but no xLights model uses it'] : [],
                });
            }
            return;
        }
        Object.assign(row, fromDevice);
        if (!a.enabled) {
            row.drift = 'missing';
            row.notes = ['disabled on the controller'];
            return;
        }
        const notes: string[] = [];
        const compare = (what: string, device: number | undefined, plan: number | undefined): void => {
            if (device !== undefined && plan !== undefined && device !== plan) {
                notes.push(`${what} ${device} on the controller; xLights ${plan}`);
            }
        };
        compare('start channel', a.startChannel, row.intendedStartChannel);
        compare('channels', a.channels, row.intendedChannels);
        compare('width', a.width, row.intendedWidth);
        compare('height', a.height, row.intendedHeight);
        if (a.port !== undefined && row.port !== undefined && a.port !== row.port) {
            notes.push(`on output ${a.port}; xLights puts it on output ${row.port}`);
        }
        row.drift = notes.length ? 'count' : 'ok';
        row.notes = notes;
    });
    const start = (r: VirtualMatrixReconcile): number => r.intendedStartChannel ?? r.actualStartChannel ?? 0;
    return [...byName.values(), ...unclaimed]
        .sort((x, y) => (x.port ?? 0) - (y.port ?? 0) || start(x) - start(y))
        .map((r) => ({ ...r, severity: portDriftSeverity(r.drift) }));
}

/**
 * True when any port contradicts the show — the row-level "needs attention"
 * flag, and so the one that must not cry wolf. A port carrying config this
 * show does not describe is not a contradiction; see {@link hasExtraConfig}.
 */
export function hasPortDrift(rows: { drift: PortDriftKind; severity?: PortDriftSeverity }[]): boolean {
    return rows.some((r) => (r.severity ?? portDriftSeverity(r.drift)) === 'conflict');
}

/** True when any port carries config this show does not describe: a leftover
 *  string or DMX port on a port the show does not use. */
export function hasExtraConfig(rows: { drift: PortDriftKind; severity?: PortDriftSeverity }[]): boolean {
    return rows.some((r) => (r.severity ?? portDriftSeverity(r.drift)) === 'extra');
}

/** Input-config intent-vs-actual reconciliation result. */
export interface InputReconcile {
    /** True only for a contradiction — see {@link PortDriftSeverity}. */
    drift: boolean;
    /** Human-readable mismatch notes; empty when in sync. */
    notes: string[];
    /** Input config this show does not describe, which nothing is sent to:
     *  reported, but not as drift. */
    extraNotes: string[];
    intentSummary: string;
    actualSummary: string;
}

const PROTOCOL_ALIASES: Record<string, string> = {
    'e1.31': 'e131',
    sacn: 'e131',
    e131: 'e131',
    artnet: 'artnet',
    ddp: 'ddp',
};
const normalizeProtocol = (p?: string): string | undefined =>
    p ? (PROTOCOL_ALIASES[p.toLowerCase()] ?? p.toLowerCase()) : undefined;

const summarizeUniverses = (u: { universe: number; channels: number }[]): string => {
    if (!u.length) return 'no universes';
    const first = u[0].universe;
    const last = u[u.length - 1].universe;
    const contiguous = u.every((e, i) => e.universe === first + i);
    const range = contiguous && u.length > 1 ? `U ${first}–${last}` : `U ${u.map((e) => e.universe).join(',')}`;
    const sizes = new Set(u.map((e) => e.channels));
    const size = sizes.size === 1 ? ` × ${u[0].channels} ch` : '';
    return `${u.length} universe${u.length !== 1 ? 's' : ''} (${u.length > 6 && !contiguous ? `U ${first}…${last}` : range})${size}`;
};

/**
 * The outputs without the universes past the last channel any model on the
 * controller uses. xLights can leave such a universe in networks.xml (since
 * 2026.04 a single-color string of over 510 lights is counted by lights but
 * sized by its one channel, so one extra 510 universe is created and never
 * sized), and neither its upload nor ours writes a universe no string maps
 * into. Nothing is dropped when no model says where the channels end.
 */
export function dropUnusedTrailingOutputs(
    outputs: ControllerOutputIntent[] | undefined,
    used: { startChannel?: number; channels?: number }[],
): ControllerOutputIntent[] | undefined {
    if (!outputs?.length) return outputs;
    let last = 0;
    for (const u of used) {
        if (u.startChannel !== undefined && u.channels) last = Math.max(last, u.startChannel + u.channels - 1);
    }
    if (last === 0) return outputs;
    const kept = outputs.filter((o) => o.universe === undefined || o.startChannel <= last);
    return kept.length ? kept : outputs.slice(0, 1);
}

/**
 * The outputs made to take in `channels` channels, when that is more than they
 * do: what a controller's input becomes when the player's wiring puts more on
 * it than the xLights layout sized it for.
 *
 * A universe protocol gets more universes, numbered on from its last and of
 * that one's size, which is where the player's sender puts data past the last
 * universe it was given.  Anything else (DDP) is one block that gets longer.
 */
export function growOutputs(
    outputs: ControllerOutputIntent[] | undefined,
    channels: number,
): ControllerOutputIntent[] | undefined {
    if (!outputs?.length) return outputs;
    let total = outputs.reduce((n, o) => n + o.channels, 0);
    if (channels <= total) return outputs;
    const last = outputs[outputs.length - 1];
    const proto = last.type.toLowerCase();
    if ((proto !== 'e131' && proto !== 'artnet') || last.universe === undefined || last.channels <= 0) {
        return [...outputs.slice(0, -1), { ...last, channels: last.channels + channels - total }];
    }
    const grown = [...outputs];
    let universe = last.universe;
    let at = last.startChannel + last.channels;
    while (total < channels) {
        grown.push({ ...last, universe: ++universe, startChannel: at });
        at += last.channels;
        total += last.channels;
    }
    return grown;
}

/**
 * Compare the xLights output/universe intent against the device's actual
 * data-input config. Deliberately tolerant — it only flags what it can
 * positively contradict, so an unreported field never alarms:
 *  - protocol compared only when both sides report one;
 *  - E1.31/ArtNet: universe numbers + per-universe sizes as a set (device
 *    start channels are device-local and NOT compared); `partial` devices
 *    compare only their first universe + base address;
 *  - DDP: the device start channel may be 1 (plain DDP) or the controller's
 *    absolute start (keep-channel-numbers) — anything else is drift; a
 *    reported channel count only alarms when SMALLER than intended.
 */
export function reconcileInputs(
    intent: ControllerOutputIntent[] | undefined,
    actual: ControllerInputInfo | undefined,
): InputReconcile {
    const notes: string[] = [];
    // Kept apart from `notes` so a device listening wider than the show needs
    // does not read as a misconfiguration.
    const extraNotes: string[] = [];
    const intentList = intent ?? [];
    const intentProto = normalizeProtocol(intentList[0]?.type);
    const intentUniverses = intentList.filter((o) => o.universe !== undefined);
    const intentSummary = !intentList.length
        ? '—'
        : intentProto === 'ddp' || !intentUniverses.length
          ? `${(intentProto ?? intentList[0].type).toUpperCase()} @ ${intentList[0].startChannel} × ${intentList.reduce((n, o) => n + o.channels, 0)} ch`
          : `${(intentProto ?? '').toUpperCase()} ${summarizeUniverses(intentUniverses.map((o) => ({ universe: o.universe!, channels: o.channels })))}`;

    if (!actual || !intentList.length) {
        return { drift: false, notes, extraNotes, intentSummary, actualSummary: actual ? '' : 'not read' };
    }

    const actualProto = normalizeProtocol(actual.protocol);
    const actualSummary = [
        actual.protocol?.toUpperCase(),
        actual.universes?.length ? summarizeUniverses(actual.universes) : undefined,
        actual.startChannel !== undefined ? `@ ${actual.startChannel}` : undefined,
        actual.channelCount !== undefined ? `× ${actual.channelCount} ch` : undefined,
    ]
        .filter(Boolean)
        .join(' ');

    if (intentProto && actualProto && intentProto !== actualProto) {
        notes.push(`protocol: xLights ${intentProto.toUpperCase()} vs device ${actualProto.toUpperCase()}`);
        // Protocol wrong ⇒ finer comparisons are meaningless.
        return { drift: true, notes, extraNotes, intentSummary, actualSummary };
    }

    if ((intentProto === 'e131' || intentProto === 'artnet') && intentUniverses.length && actual.universes) {
        if (actual.partial) {
            const iFirst = intentUniverses[0];
            const aFirst = actual.universes[0];
            if (aFirst && aFirst.universe !== iFirst.universe) {
                notes.push(`start universe: xLights ${iFirst.universe} vs device ${aFirst.universe}`);
            }
            if (aFirst && aFirst.channels !== iFirst.channels) {
                notes.push(`universe size: xLights ${iFirst.channels} vs device ${aFirst.channels}`);
            }
        } else {
            const bySize = (list: { universe: number; channels: number }[]) =>
                new Map(list.map((u) => [u.universe, u.channels]));
            const iMap = bySize(intentUniverses.map((o) => ({ universe: o.universe!, channels: o.channels })));
            const aMap = bySize(actual.universes);
            const missing = [...iMap.keys()].filter((u) => !aMap.has(u));
            const extra = [...aMap.keys()].filter((u) => !iMap.has(u));
            const resized = [...iMap.keys()].filter((u) => aMap.has(u) && aMap.get(u) !== iMap.get(u));
            if (missing.length)
                notes.push(
                    `universes missing on device: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}`,
                );
            if (extra.length)
                extraNotes.push(
                    `universes not in xLights: ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? '…' : ''}`,
                );
            for (const u of resized.slice(0, 4)) {
                notes.push(`universe ${u} size: xLights ${iMap.get(u)} vs device ${aMap.get(u)}`);
            }
        }
    }

    if (intentProto === 'ddp') {
        const intentStart = intentList[0].startChannel;
        if (actual.startChannel !== undefined && actual.startChannel !== 1 && actual.startChannel !== intentStart) {
            notes.push(`DDP start: device listens at ${actual.startChannel}, xLights sends at 1 or ${intentStart}`);
        }
        const intentChannels = intentList.reduce((n, o) => n + o.channels, 0);
        if (actual.channelCount !== undefined && actual.channelCount > 0 && actual.channelCount < intentChannels) {
            notes.push(`DDP channels: device accepts ${actual.channelCount}, xLights needs ${intentChannels}`);
        }
    }

    return { drift: notes.length > 0, notes, extraNotes, intentSummary, actualSummary };
}

/**
 * Overlay live per-controller health onto grid rows, joined by address then
 * name. Pure; rows with no matching status are returned unchanged.
 */
export function overlayHealth(rows: ControllerGridRow[], statuses: ControllerStatus[]): ControllerGridRow[] {
    if (!statuses.length) return rows;
    const byAddr = new Map<string, ControllerStatus>();
    const byName = new Map<string, ControllerStatus>();
    for (const s of statuses) {
        if (s.address) byAddr.set(s.address.toLowerCase(), s);
        if (s.name) byName.set(s.name.toLowerCase(), s);
    }
    return rows.map((r) => {
        const addr = (r.device?.ip ?? r.address)?.toLowerCase();
        const match = (addr ? byAddr.get(addr) : undefined) ?? (r.name ? byName.get(r.name.toLowerCase()) : undefined);
        if (!match) {
            // No liveness for this address, and no scan found it either, so
            // nobody has actually looked -- which is a weaker claim than
            // "we looked and it is gone" and should not read like one.
            return r.state === 'absent' && !r.device ? { ...r, state: 'unknown' } : r;
        }
        // A live "Up" ping proves the device is on-network even if the scan
        // missed it.  A "Down" ping is just as live a signal the other way.
        const state =
            r.state === 'absent' && match.connectivity === 'Up'
                ? 'present'
                : r.state === 'present' && match.connectivity === 'Down'
                  ? 'absent'
                  : r.state;
        return {
            ...r,
            state,
            health: {
                connectivity: match.connectivity,
                reachedVia: match.reachedVia,
                pingSummary: match.pingSummary,
                status: match.status,
                senderStats: match.senderStats,
                errors: match.errors,
                notices: match.notices,
            },
        };
    });
}

/** True when live health warrants attention — ping Down or a controller error. */
export function healthNeedsAttention(health: ControllerHealth | undefined): boolean {
    if (!health) return false;
    return health.connectivity === 'Down' || health.status === 'error' || !!health.errors?.length;
}

/** Dotted IPv4 -> uint32, or null if it isn't a well-formed IPv4 literal. */
function ipv4ToInt(ip: string): number | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
    if (!m) return null;
    let n = 0;
    for (let i = 1; i <= 4; i++) {
        const o = Number(m[i]);
        if (o > 255) return null;
        n = n * 256 + o;
    }
    return n >>> 0;
}

/** True when `ip` lies inside `cidr` ("a.b.c.d/bits"); false for anything malformed. */
export function ipInCidr(ip: string, cidr: string): boolean {
    const [net, bitsStr] = cidr.split('/');
    const ipN = ipv4ToInt(ip);
    const netN = ipv4ToInt(net ?? '');
    const bits = bitsStr === undefined ? 32 : Number(bitsStr);
    if (ipN === null || netN === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : ~((1 << (32 - bits)) - 1) >>> 0;
    return (ipN & mask) >>> 0 === (netN & mask) >>> 0;
}

/** Controllers that would need a network this player has no interface on. */
export interface OffNetworkGroup {
    /** The /24 the offenders share, e.g. "192.168.2.0/24". */
    network: string;
    /** Lowest-addressed offender, quoted as the example in the message. */
    example: { name: string; address: string };
    /** Further offenders on the same /24. */
    others: number;
}

/**
 * Group enabled, unreachable controllers by the /24 they would need when that
 * network isn't among the host's interfaces. A routed controller that answers
 * pings (or was found by a scan) is never flagged - only "absent AND
 * off-subnet", which points at a wrong address or a missing network rather
 * than a powered-off box. Empty when the host's networks are unknown.
 */
export function findOffNetworkControllers(
    rows: ControllerGridRow[],
    interfaces: ControllerNetwork[],
): OffNetworkGroup[] {
    if (!interfaces.length) return [];
    const hostNets = interfaces.map((i) => i.network);
    const groups = new Map<string, { example: { name: string; address: string; ipN: number }; others: number }>();
    for (const r of rows) {
        if (r.state !== 'absent' || r.health?.connectivity === 'Up') continue;
        const enabled = r.enableState ? r.enableState === 'enabled' : r.active !== false;
        if (!enabled) continue;
        const address = r.address?.trim();
        if (!address) continue;
        const ipN = ipv4ToInt(address);
        if (ipN === null) continue; // hostnames can't be placed on a subnet
        if (hostNets.some((n) => ipInCidr(address, n))) continue;
        const net24 = `${[ipN >>> 24, (ipN >>> 16) & 255, (ipN >>> 8) & 255].join('.')}.0/24`;
        const name = r.name ?? address;
        const g = groups.get(net24);
        if (!g) groups.set(net24, { example: { name, address, ipN }, others: 0 });
        else {
            g.others++;
            if (ipN < g.example.ipN) g.example = { name, address, ipN };
        }
    }
    return [...groups.entries()]
        .sort(([a], [b]) => (ipv4ToInt(a.split('/')[0]) ?? 0) - (ipv4ToInt(b.split('/')[0]) ?? 0))
        .map(([network, g]) => ({
            network,
            example: { name: g.example.name, address: g.example.address },
            others: g.others,
        }));
}
