// SPDX-FileCopyrightText: 2026 Kation contributors
// SPDX-License-Identifier: GPL-2.0-or-later

/**
 * Tells when the network is back (NetworkManager) or the computer woke up
 * (logind), so that what failed offline is retried without waiting for its
 * backoff, whose timers also stand still during suspend.
 */

import type { Logger } from '@protontech/drive-sdk';
import dbus from 'dbus-next';

import { watchSignals } from './signalWatch';

const NM_PATH = '/org/freedesktop/NetworkManager';
const NM_INTERFACE = 'org.freedesktop.NetworkManager';
/** NM_STATE_CONNECTED_SITE. Not only CONNECTED_GLOBAL (70): NetworkManager's connectivity check can be blocked where Proton is not. */
const NM_CONNECTED_SITE = 60;
const LOGIN_PATH = '/org/freedesktop/login1';
const LOGIN_INTERFACE = 'org.freedesktop.login1.Manager';

const RULES = [
    `type='signal',sender='org.freedesktop.NetworkManager',path='${NM_PATH}',interface='${NM_INTERFACE}',member='StateChanged'`,
    `type='signal',sender='org.freedesktop.login1',path='${LOGIN_PATH}',interface='${LOGIN_INTERFACE}',member='PrepareForSleep'`,
];

/** Whether the signal says that the network is back or the computer woke up. */
export function isBackOnline(msg: Pick<dbus.Message, 'path' | 'interface' | 'member' | 'body'>): boolean {
    if (msg.path === NM_PATH && msg.interface === NM_INTERFACE && msg.member === 'StateChanged') {
        return Number(msg.body[0]) >= NM_CONNECTED_SITE;
    }
    // PrepareForSleep(false) is sent on wake-up.
    return msg.path === LOGIN_PATH && msg.interface === LOGIN_INTERFACE && msg.member === 'PrepareForSleep' && msg.body[0] === false;
}

export type NetworkWatcherOptions = {
    onOnline: () => void;
    logger: Logger;
    openBus?: () => dbus.MessageBus;
    /** The state goes through several steps when a connection comes up. */
    debounceMs?: number;
};

/** Optional: without a system bus, or once it is gone, only the backoffs remain. */
export class NetworkWatcher {
    private bus?: dbus.MessageBus;
    private debounce?: ReturnType<typeof setTimeout>;
    private stopped = false;

    constructor(private readonly options: NetworkWatcherOptions) {}

    start(): void {
        try {
            const bus = (this.options.openBus ?? dbus.systemBus)();
            this.bus = bus;
            bus.on('error', (error: unknown) => this.fail(error));
            // MessageBus does not forward the end of its connection.
            const connection = (bus as unknown as { _connection?: NodeJS.EventEmitter })._connection;
            connection?.on('end', () => this.fail(new Error('connection closed')));
            watchSignals(bus, RULES, isBackOnline)(() => this.onSignal()).catch((error: unknown) => this.fail(error));
        } catch (error: unknown) {
            this.fail(error);
        }
    }

    stop(): void {
        this.stopped = true;
        clearTimeout(this.debounce);
        try {
            this.bus?.disconnect();
        } catch {}
    }

    private fail(error: unknown): void {
        // Also called for the end of the connection that stop() closes.
        if (this.stopped) {
            return;
        }
        this.options.logger.warn(`Cannot watch the network state: ${error instanceof Error ? error.message : String(error)}`);
        this.stop();
    }

    private onSignal(): void {
        if (this.stopped) {
            return;
        }
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
            this.options.logger.info('The network is back or the computer woke up: retrying what failed');
            this.options.onOnline();
        }, this.options.debounceMs ?? 1_000);
    }
}
