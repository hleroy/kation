// SPDX-FileCopyrightText: 2026 Kation contributors
// SPDX-License-Identifier: GPL-2.0-or-later

/** Watches D-Bus signals of other services. */

import dbus from 'dbus-next';

const { Message, MessageType } = dbus;

/** Calls `onChange` on each change until the returned function is called. */
export type Watch = (onChange: () => void) => Promise<() => Promise<void>>;

/** Watches the signals of the given match rules; `matches` picks those that are a change. */
export function watchSignals(bus: dbus.MessageBus, rules: string[], matches: (msg: dbus.Message) => boolean): Watch {
    const busCall = (member: 'AddMatch' | 'RemoveMatch', rule: string) =>
        bus.call(
            new Message({
                destination: 'org.freedesktop.DBus',
                path: '/org/freedesktop/DBus',
                interface: 'org.freedesktop.DBus',
                member,
                signature: 's',
                body: [rule],
            }),
        );

    return async (onChange) => {
        const onMessage = (msg: dbus.Message) => {
            if (msg.type === MessageType.SIGNAL && matches(msg)) {
                onChange();
            }
        };
        bus.on('message', onMessage);
        try {
            for (const rule of rules) {
                await busCall('AddMatch', rule);
            }
        } catch (error: unknown) {
            bus.removeListener('message', onMessage);
            throw error;
        }
        return async () => {
            bus.removeListener('message', onMessage);
            // Not awaited: when the bus is closing, the reply never comes, and the rules end with the connection anyway.
            for (const rule of rules) {
                try {
                    busCall('RemoveMatch', rule).catch(() => {});
                } catch {}
            }
        };
    };
}
