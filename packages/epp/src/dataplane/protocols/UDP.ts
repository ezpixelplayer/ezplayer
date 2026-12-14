import dgram from 'dgram';
import { Sender, SenderJob, SendJob, SendJobSenderState } from '../SenderJob';
import { ControllerState } from '../../xlcompat/XLControllerSetup';

////
// UDP is interesting, errors coming back can slow down processing
// Also, having a connected socket helps, but if it is not connected
//   then occasional efforts should be made to reconnect
// The design of this sender is:
//   Top level sets the address
//   Top level does attempt to connect...
//     this is a fair starting point but not the be-all / end-all;
//   Top level issues sends - we deliver those as we can
//     After the sends are called, top level gets a batch object
//     This can be awaited

/** Per-packet on-the-wire overhead beyond the UDP payload:
 *  eth preamble+header+FCS+IFG (38) + IP (20) + UDP (8). Used for pacing math. */
export const UDP_WIRE_OVERHEAD = 66;

export type SendBatch = {
    sender: UdpClient;
    batchClosed: boolean;
    nSent: number;
    nSCBs: number;
    nECBs: number;
    err?: Error;
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: Error) => void; // Not used
    cb?: (err: Error | null, bytes: number) => void;
    isComplete: () => boolean;
    callOnComplete?: () => void;
};

export class UdpClient {
    readonly type: 'udp4' | 'udp6' = 'udp4';
    readonly address: string;
    readonly port: number;
    readonly sendBufSize?: number;
    /** Local NIC address to bind before connecting (xLights ForceLocalIP). */
    readonly localAddress?: string;
    /** Each packet names its own destination (multicast groups); the socket is
     *  bound, not connected, and `address` is only a label. */
    readonly destinationPerPacket: boolean;
    /** Local port to try first (Art-Net wants packets to come from its own
     *  port); an ephemeral one serves when it is taken. */
    readonly preferredLocalPort?: number;
    /** The port packets leave from, once connected. */
    localPort?: number;
    /** The address packets leave from, once connected: the bound one, else
     *  the interface the OS chose for the destination. */
    localIp?: string;

    private socket: dgram.Socket | undefined;
    private _isConnected = false;
    private _connAttemptInProgress = false;
    private _suspended = false;

    // Global counters
    nSent: number = 0;
    bytesSent: number = 0;
    nSkipped: number = 0;
    nErrors: number = 0;
    lastError: string | undefined = undefined;

    batchesInFlight: number = 0;

    resetStats() {
        this.nSent = 0;
        this.bytesSent = 0;
        this.nSkipped = 0;
        this.nErrors = 0;
        this.lastError = '';
    }

    getStats() {
        return {
            isConnected: this._isConnected,
            nSent: this.nSent,
            bytesSent: this.bytesSent,
            nSkipped: this.nSkipped,
            nErrors: this.nErrors,
            lastError: this.lastError,
            localIp: this.localIp,
        };
    }

    constructor(
        type: 'udp4' | 'udp6',
        address: string,
        port: number,
        sendBufSize?: number,
        localAddress?: string,
        opts: { destinationPerPacket?: boolean; preferredLocalPort?: number } = {},
    ) {
        this.type = type;
        this.address = address;
        this.sendBufSize = sendBufSize;
        this.port = port;
        this.localAddress = localAddress;
        this.destinationPerPacket = !!opts.destinationPerPacket;
        this.preferredLocalPort = opts.preferredLocalPort;
    }

    private openSocket(): dgram.Socket {
        this.socket = dgram.createSocket(this.type);
        // Connected sockets report port-unreachable (controller off or not
        // listening) as 'error'; record it rather than throw. Errors while
        // connecting are reported by connect() itself.
        this.socket.on('error', (err) => {
            if (this._connAttemptInProgress) return;
            ++this.nErrors;
            this.lastError = err.message;
        });
        return this.socket;
    }

    /** Binds the socket; must complete ('listening') before connect(). */
    private bindSocket(port?: number): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const onError = (err: Error) => {
                this.socket?.off('listening', onListening);
                this.lastError = err.message;
                reject(err);
            };
            const onListening = () => {
                this.socket?.off('error', onError);
                resolve();
            };
            this.socket?.once('error', onError);
            this.socket?.once('listening', onListening);
            this.socket?.bind({ address: this.localAddress, port });
        });
    }

    isConnected() {
        return this._isConnected;
    }

    suspend() {
        this._suspended = true;
    }
    resume() {
        this._suspended = false;
    }

    /** The IP the connected socket sends to: a hostname, resolved. */
    remoteAddress(): string | undefined {
        if (!this._isConnected || this.destinationPerPacket) return undefined;
        try {
            return this.socket?.remoteAddress().address;
        } catch {
            return undefined;
        }
    }

    /**
     * Resolves a hostname and connects the socket.
     */
    async connect(): Promise<void> {
        if (this._connAttemptInProgress) return;
        if (this._isConnected) return;
        try {
            this._connAttemptInProgress = true;
            let socket = this.openSocket();

            // Bind first to a specific local NIC (ForceLocalIP) or port. A
            // per-packet-destination socket binds too, since its multicast
            // options need a live handle.
            if (this.preferredLocalPort) {
                try {
                    await this.bindSocket(this.preferredLocalPort);
                } catch {
                    // Another program holds it; few receivers check the source
                    // port, so carry on from an ephemeral one.
                    this.lastError = undefined;
                    socket.close();
                    socket = this.openSocket();
                    if (this.localAddress || this.destinationPerPacket) await this.bindSocket();
                }
            } else if (this.localAddress || this.destinationPerPacket) {
                await this.bindSocket();
            }

            if (this.destinationPerPacket) {
                // Multicast stays on this LAN, and leaves by the forced NIC when
                // there is one.
                socket.setMulticastTTL(1);
                if (this.localAddress) socket.setMulticastInterface(this.localAddress);
                this._isConnected = true;
                this.lastError = undefined;
            } else {
                await new Promise<void>((resolve, reject) => {
                    const onError = (err: Error) => {
                        this.socket?.off('connect', onConnect); // Cleanup listeners
                        this.lastError = err.message;
                        reject(err);
                    };

                    const onConnect = () => {
                        this.socket?.off('error', onError); // Cleanup listeners
                        this._isConnected = true;
                        this.lastError = undefined;
                        this._connAttemptInProgress = false;
                        resolve();
                    };

                    this.socket?.once('error', onError); // Handle errors
                    this.socket?.once('connect', onConnect); // Handle successful connection

                    this.socket?.connect(this.port, this.address);
                });
            }
            const local = socket.address();
            this.localPort = local.port;
            this.localIp = local.address === '0.0.0.0' || local.address === '::' ? undefined : local.address;

            // The OS socket handle only exists once bound or connected; setting
            // the buffer before that throws ENOTSOCK and silently leaves the
            // default (64 KB on Windows), too small for a frame's worth of packets.
            if (this.sendBufSize) {
                try {
                    this.socket?.setSendBufferSize(this.sendBufSize);
                } catch (e) {
                    const err = e as Error;
                    this.lastError = err.message;
                }
            }
        } catch (e) {
            const error = e as Error;
            this.lastError = error.message;
            // A socket that failed to bind or connect is dead; drop it so a
            // retry does not leave it behind.
            try {
                this.socket?.close();
            } catch {
                // already closed
            }
            this.socket = undefined;
            throw error;
        } finally {
            this._connAttemptInProgress = false;
        }
    }

    async disconnect(): Promise<void> {
        if (this._connAttemptInProgress) return;
        this._connAttemptInProgress = true;
        if (!this._isConnected) return;
        await this.close();
        this.socket = undefined;
        this._isConnected = false;
        this._connAttemptInProgress = false;
    }

    private sendBatch: SendBatch | undefined;

    startSendBatch() {
        if (this.sendBatch) throw new Error('Already sending');
        let resolve: () => void = () => {};
        let reject: (err: unknown) => void = () => {};
        const p = new Promise<void>((res: () => void, rej) => {
            resolve = res;
            reject = rej;
        });

        const sendBatch: SendBatch = {
            sender: this,
            batchClosed: false,
            nSent: 0,
            nSCBs: 0,
            nECBs: 0,
            promise: p,
            reject,
            resolve,
            cb: undefined,
            isComplete: () => false,
        };
        sendBatch.cb = (err: Error | null, _bytes: number) => {
            if (err) {
                sendBatch.err = err;
                ++sendBatch.nECBs;
                ++this.nErrors;
                this.lastError = err.message;
            } else {
                ++sendBatch.nSCBs;
            }
            if (sendBatch.batchClosed && sendBatch.nSCBs + sendBatch.nECBs === sendBatch.nSent) {
                --this.batchesInFlight;
                sendBatch.callOnComplete?.();
                sendBatch.resolve();
            }
        };
        sendBatch.isComplete = () => sendBatch.batchClosed && sendBatch.nSCBs + sendBatch.nECBs === sendBatch.nSent;
        this.sendBatch = sendBatch;
    }
    endSendBatch(callOnComplete?: () => void) {
        const sb = this.sendBatch;
        if (!sb) return sb;
        ++this.batchesInFlight;
        sb.batchClosed = true;
        sb.callOnComplete = callOnComplete;
        if (sb.isComplete()) {
            --this.batchesInFlight;
            sb.resolve();
            sb.callOnComplete?.();
        }
        this.sendBatch = undefined;
        return sb;
    }

    /**
     * Adds a UDP packet to the batch
     *  Note that `data` must be kept valid until batch end
     *  `address` is the destination of a per-packet-destination socket.
     */
    addSendToBatch(data: Uint8Array | Uint8Array[], address?: string): void {
        if (this._suspended || !this.sendBatch || this._connAttemptInProgress || !this._isConnected || !this.socket) {
            ++this.nSkipped;
            return;
        }
        ++this.sendBatch.nSent;
        this.countSend(data);
        if (this.destinationPerPacket) this.socket.send(data, this.port, address ?? this.address, this.sendBatch.cb!);
        else this.socket.send(data, this.sendBatch.cb!);
    }

    private countSend(data: Uint8Array<ArrayBufferLike> | Uint8Array<ArrayBufferLike>[]) {
        ++this.nSent;
        if (Array.isArray(data)) {
            for (const d of data) this.bytesSent += d.length;
        } else {
            this.bytesSent += data.length;
        }
    }

    /**
     * Sends a UDP packet - stored connection info
     */
    send(data: Uint8Array | Uint8Array[]): Promise<number> {
        if (this._suspended || this._connAttemptInProgress || !this._isConnected || !this.socket)
            return Promise.resolve(0);
        this.countSend(data);
        return new Promise((resolve, reject) => {
            if (this._isConnected && this.socket) {
                this.socket.send(data, (err, bytes) => (err ? reject(err) : resolve(bytes)));
            } else {
                reject(new Error('Socket not connected.'));
            }
        });
    }

    /**
     * Closes the socket gracefully.
     */
    private close(): Promise<void> {
        return new Promise((resolve) => {
            if (this.socket) {
                this.socket.close(() => {
                    this._isConnected = false;
                    resolve();
                });
            } else {
                this._isConnected = false;
                resolve();
            }
        });
    }
}

/** A sender's own account of what it has sent, as reported to the UI. */
export interface SenderStats {
    connected: boolean;
    sent: number;
    skipped: number;
    errors: number;
    bytes: number;
    lastError?: string;
    /** The local address the socket sends from. */
    local?: string;
}

export abstract class UDPSender implements Sender {
    controller?: ControllerState = undefined;

    address: string = '';
    /** Local NIC address to bind (xLights ForceLocalIP); OS default when unset. */
    localAddress?: string = undefined;
    minTimeBetweenFrames = 0;

    minFrameTime(): number {
        return this.minTimeBetweenFrames;
    }
    isCurrentlySending(): boolean {
        if (!this.client) return false;
        return this.client.batchesInFlight > 0;
    }

    /** What this sender has done so far, for reporting; absent until opened. */
    stats(): SenderStats | undefined {
        if (!this.client) return undefined;
        const s = this.client.getStats();
        return {
            connected: s.isConnected,
            sent: s.nSent,
            skipped: s.nSkipped,
            errors: s.nErrors,
            bytes: s.bytesSent,
            ...(s.lastError ? { lastError: s.lastError } : {}),
            ...(s.localIp ? { local: s.localIp } : {}),
        };
    }

    client?: UdpClient;
    headers: Uint8Array[] = []; // Max header size
    pushHeader: Uint8Array = new Uint8Array(10);

    curPacketNum = 0;
    abstract startFrame(): void;
    abstract endFrame(): void;
    abstract connect(): Promise<void>;
    suspend(): void {
        this.client?.suspend();
    }
    resume(): void {
        this.client?.resume();
    }
    destination(): string | undefined {
        return this.client?.remoteAddress();
    }

    startBatch(): void {
        if (this.client) this.client.startSendBatch();
    }

    endBatch(): SendBatch | undefined {
        if (this.client) return this.client.endSendBatch();
    }

    abstract sendPortion(frame: SendJob, job: SenderJob, state: SendJobSenderState): boolean;
    abstract sendPush(frame: SendJob, job: SenderJob, state: SendJobSenderState): void;
    abstract frameWireBytes(job: SenderJob): number;
}
