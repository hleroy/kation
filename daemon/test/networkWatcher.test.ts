// SPDX-FileCopyrightText: 2026 Kation contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';

import dbus from 'dbus-next';

import { NetworkWatcher } from '../src/service/networkWatcher';
import { silentLogger } from './helpers';

const { MessageType } = dbus;

const nmState = (state: number) => ({
    path: '/org/freedesktop/NetworkManager',
    interface: 'org.freedesktop.NetworkManager',
    member: 'StateChanged',
    body: [state],
});
const prepareForSleep = (sleeping: boolean) => ({
    path: '/org/freedesktop/login1',
    interface: 'org.freedesktop.login1.Manager',
    member: 'PrepareForSleep',
    body: [sleeping],
});

function setup() {
    const rules: string[] = [];
    const bus = Object.assign(new EventEmitter(), {
        _connection: new EventEmitter(),
        disconnected: false,
        call: async (msg: dbus.Message) => {
            rules.push(msg.body[0]);
        },
        disconnect() {
            bus.disconnected = true;
            bus._connection.emit('end');
        },
    });
    const warnings: string[] = [];
    let online = 0;
    const watcher = new NetworkWatcher({
        onOnline: () => online++,
        logger: { ...silentLogger, warn: (message: string) => warnings.push(message) },
        openBus: () => bus as unknown as dbus.MessageBus,
        debounceMs: 5,
    });
    const signal = (msg: ReturnType<typeof nmState> | ReturnType<typeof prepareForSleep>) =>
        bus.emit('message', { type: MessageType.SIGNAL, ...msg });
    return { bus, rules, warnings, watcher, signal, online: () => online };
}

describe('NetworkWatcher', () => {
    it('reports a connection once, however many steps it takes', async () => {
        const ctx = setup();
        ctx.watcher.start();
        for (const state of [20, 40, 60, 70]) {
            ctx.signal(nmState(state));
        }
        await Bun.sleep(30);
        expect(ctx.online()).toBe(1);
        expect(ctx.rules).toHaveLength(2);
        ctx.watcher.stop();
    });

    it('takes a connection without confirmed internet access, but not a local one', async () => {
        const ctx = setup();
        ctx.watcher.start();
        ctx.signal(nmState(50));
        await Bun.sleep(30);
        expect(ctx.online()).toBe(0);
        ctx.signal(nmState(60));
        await Bun.sleep(30);
        expect(ctx.online()).toBe(1);
        ctx.watcher.stop();
    });

    it('ignores a lost connection and going to sleep, reports waking up', async () => {
        const ctx = setup();
        ctx.watcher.start();
        ctx.signal(nmState(20));
        ctx.signal(prepareForSleep(true));
        await Bun.sleep(30);
        expect(ctx.online()).toBe(0);
        ctx.signal(prepareForSleep(false));
        await Bun.sleep(30);
        expect(ctx.online()).toBe(1);
        ctx.watcher.stop();
    });

    it('reports nothing after stop, without a warning', async () => {
        const ctx = setup();
        ctx.watcher.start();
        ctx.signal(nmState(70));
        ctx.watcher.stop();
        ctx.signal(nmState(70));
        await Bun.sleep(30);
        expect(ctx.online()).toBe(0);
        expect(ctx.bus.disconnected).toBe(true);
        expect(ctx.warnings).toEqual([]);
    });

    it('gives up with one warning when the system bus fails', () => {
        const ctx = setup();
        ctx.watcher.start();
        ctx.bus.emit('error', new Error('ENOENT'));
        ctx.bus.emit('error', new Error('again'));
        expect(ctx.warnings).toEqual(['Cannot watch the network state: ENOENT']);
        expect(ctx.bus.disconnected).toBe(true);
    });
});
