// SPDX-FileCopyrightText: 2026 Kation contributors
// SPDX-License-Identifier: GPL-2.0-or-later

/**
 * `kationd serve`: the long-running D-Bus service the KDE components use.
 * Normally started by D-Bus activation on first use.
 */

import type { DriveEvent, Logger } from '@protontech/drive-sdk';
import dbus from 'dbus-next';

import { type Config, CredentialsStoreType } from '../config';
import { openDrive } from '../drive';
import { initLogging } from '../logging';
import { clearAfterSignOut, privateDirsOf, securePrivateDirs } from '../privateDirs';
import { Autostart } from '../sync/autostart';
import { SyncController } from '../sync/controller';
import { DriveDbusServer } from './dbusServer';
import { DriveService } from './driveService';
import { FakeAccount, FakeDrive } from './fakeDrive';
import { NetworkWatcher } from './networkWatcher';
import type { Account, DriveSdk } from './sdk';
import { type Problem, Session } from './session';
import { SessionRestorer, watchSecretService } from './sessionRestorer';
import { StorageMonitor } from './storage';
import { DriveTree } from './tree';

export type ServeOptions = {
    config: Config;
    /** Serve an in-memory drive instead of Proton Drive. For tests only. */
    fakeDrive?: boolean;
};

type Backend = {
    sdk: DriveSdk;
    account: Account;
    logger: Logger;
    problem: () => Problem | undefined;
    /** Called after sign-in, and at start when already signed in. */
    startEvents: () => Promise<void>;
    /** Called when Proton ends the session: nothing can be read until the next sign-in. */
    stopEvents: () => Promise<void>;
    /** Reads the events that could not be read now instead of after the backoff. */
    retryEvents: () => void;
    clearLocalData: () => Promise<void>;
    dispose: () => Promise<void>;
};

export async function serve(options: ServeOptions): Promise<void> {
    let onEvent: (event: DriveEvent) => void = () => {};
    const backend = options.fakeDrive
        ? await createFakeBackend(options.config, (event) => onEvent(event))
        : await createProtonBackend(options.config, (event) => onEvent(event));
    const { logger } = backend;

    // Its callbacks run only once started, after session and sync exist.
    const storage = new StorageMonitor({
        fetch: () => backend.account.getStorage(),
        logger,
        onChange: () => session.notifyStatus(),
        onSpaceFreed: () => sync.retryNow(),
        reserved: (): number => drive.reservedBytes(),
        // The fake drive's changes show at once, for the KDE tests.
        ...(options.fakeDrive ? { debounceMs: 0, minGapMs: 0 } : {}),
    });
    const tree = new DriveTree(backend.sdk, logger);
    const drive: DriveService = new DriveService(backend.sdk, tree, logger, {
        onQuotaExceeded: (available) => storage.quotaExceeded(available),
        storage,
    });
    const bus = dbus.sessionBus();
    let server: DriveDbusServer | undefined;
    let restorer: SessionRestorer | undefined;
    const sync = new SyncController({
        config: options.config,
        drive,
        tree,
        sdk: backend.sdk,
        logger,
        isLoggedIn: () => backend.account.isLoggedIn(),
        onStatus: (status) => server?.emitSyncStatusChanged(status),
        onActivity: (activity) => server?.emitSyncActivity(activity),
        onItemsChanged: (paths) => server?.emitItemStatesChanged(paths),
        // The fake drive is for tests: never touch the real login setup.
        autostart: options.fakeDrive
            ? undefined
            : (enabled) =>
                  new Autostart({ configDir: options.config.configDir, runtimeDir: process.env.XDG_RUNTIME_DIR, logger }).set(enabled),
        engineOptions: options.fakeDrive ? { settleMs: Number(process.env.KATION_FAKE_SETTLE_MS ?? 2000) } : {},
    });

    const session = new Session(
        backend.account,
        {
            appVersion: options.config.appVersion,
            sdkVersion: options.config.sdkVersion ?? '',
            storageUrl: `https://${options.config.accountUrl}/drive/dashboard`,
        },
        logger,
        {
            statusChanged: (status) => server?.emitStatusChanged(status),
            loginFinished: (success, message) => server?.emitLoginFinished(success, message),
            afterLogin: async () => {
                await restorer?.stop();
                tree.clear();
                storage.start();
                await backend.startEvents();
                await sync.apply();
            },
            // Like a start while signed in: offline, sync still starts and events wait for the next start.
            afterRestore: async () => {
                await restorer?.stop();
                tree.clear();
                storage.start();
                await backend.startEvents().catch((error: unknown) => logger.error('Failed to start Drive events', error));
                await sync.apply().catch((error: unknown) => logger.error('Failed to start sync', error));
            },
            afterLogout: async () => {
                storage.stop();
                try {
                    await sync.onLogout();
                    tree.clear();
                } finally {
                    await backend.clearLocalData();
                }
            },
            sessionLost: async () => {
                storage.stop();
                // Keep the sync state and event cursors: signing in again to the same account resumes where it stopped.
                await backend.stopEvents();
                await sync.onSessionLost();
                tree.clear();
            },
            problem: backend.problem,
            storage: () => storage.get(),
        },
    );
    const network = new NetworkWatcher({
        logger,
        onOnline: () => {
            backend.retryEvents();
            sync.retryNow();
            storage.changed();
            void session.retryEmail();
        },
    });
    // Before the first requests: the network can come back while they fail.
    // The fake drive needs no network, and its tests no system bus.
    if (!options.fakeDrive) {
        network.start();
    }
    await session.init();

    server = new DriveDbusServer(bus, session, drive, sync, logger);
    onEvent = (event) => {
        const changed = tree.applyEvent(event);
        if (changed.length > 0) {
            server?.notifyFolderChanged(changed);
        }
        sync.onRemoteEvent(event);
        storage.changed();
    };
    await server.start();
    if (session.isLoggedIn()) {
        storage.start();
        await backend.startEvents().catch((error: unknown) => logger.error('Failed to start Drive events', error));
    } else if (!options.fakeDrive && options.config.credentialsStore === CredentialsStoreType.Keychain) {
        logger.info('Signed out: no session in the keyring, or it is still locked. Reading it again when the keyring changes');
        restorer = new SessionRestorer({ restore: () => session.restore(), watch: watchSecretService(bus), logger });
        await restorer.start();
    } else {
        logger.info('Signed out: no saved session');
    }
    await sync.applyAutostart();
    await sync.apply();

    const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
    let busClosed = false;
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => stop());
    }
    bus.on('error', (error: unknown) => {
        logger.error('Session bus error', error);
        stop();
    });
    // MessageBus does not forward the end of its connection; without this,
    // kationd would keep running (and spinning) after the session ends.
    const connection = (bus as unknown as { _connection?: NodeJS.EventEmitter })._connection;
    connection?.on('end', () => {
        logger.info('Session bus connection closed');
        busClosed = true;
        stop();
    });

    await stopped;
    logger.info('Stopping');
    network.stop();
    await restorer?.stop();
    storage.dispose();
    await server.stop(busClosed);
    await sync.dispose();
    await backend.dispose();
    if (!busClosed) {
        bus.disconnect();
    }
}

async function createProtonBackend(config: Config, onEvent: (event: DriveEvent) => void): Promise<Backend> {
    const drive = await openDrive(config, { onEvent });
    return {
        sdk: drive.sdk,
        logger: drive.logger,
        problem: drive.problem,
        account: {
            isLoggedIn: () => drive.auth.isLoggedIn(),
            loadSession: async () => {
                drive.renewSdk();
                await drive.auth.loadSession();
            },
            getEmail: async () => (await drive.addresses.getOwnPrimaryAddress()).email,
            getStorage: () => drive.getStorage(),
            authViaWeb: async (onSignInUrl, signal) => {
                await drive.auth.authViaWeb(onSignInUrl, signal);
                drive.renewSdk();
            },
            logout: () => drive.signOut(),
            onSessionChanged: (listener) => drive.onSessionChanged(listener),
        },
        startEvents: async () => {
            // Changes inside "My files" arrive on its volume's event scope. Read it before
            // polling: the stored scopes may be another account's, after a lost session.
            // The session can end (sign-out, failed refresh) while the root is read: stopEvents then had nothing to stop.
            const startPolling = () => {
                if (drive.auth.isLoggedIn()) {
                    drive.events.start();
                }
            };
            const root = await drive.sdk.getMyFilesRootFolder().catch((error: unknown) => {
                startPolling();
                throw error;
            });
            startPolling();
            await drive.events.followOnly(root.treeEventScopeId);
        },
        stopEvents: () => drive.events.stop(),
        retryEvents: () => drive.events.retryNow(),
        // signOut (via logout) already cleared the SDK caches and event cursors.
        clearLocalData: () => drive.clearLocalData(),
        dispose: () => drive.dispose(),
    };
}

async function createFakeBackend(config: Config, onEvent: (event: DriveEvent) => void): Promise<Backend> {
    const warnings = await securePrivateDirs(privateDirsOf(config));
    const { localLog, flush, clearLog } = initLogging(config);
    const logger = localLog.getLogger('kationd');
    for (const warning of warnings) {
        logger.warn(warning);
    }
    logger.warn('Serving a fake in-memory drive (--fake-drive). No data reaches Proton.');
    // Tests set a storage limit with KATION_FAKE_STORAGE_MAX (bytes); unlimited otherwise.
    const maxStorage = Number(process.env.KATION_FAKE_STORAGE_MAX) || undefined;
    const fake = new FakeDrive({ chunkDelayMs: Number(process.env.KATION_FAKE_CHUNK_DELAY_MS) || 0, onEvent, maxStorage });
    return {
        sdk: fake.sdk,
        logger,
        // Tests set a problem: KATION_FAKE_PROBLEM (message), _CODE (default "keyring") and _DETAIL.
        problem: () =>
            process.env.KATION_FAKE_PROBLEM
                ? {
                      code: (process.env.KATION_FAKE_PROBLEM_CODE as Problem['code']) || 'keyring',
                      message: process.env.KATION_FAKE_PROBLEM,
                      detail: process.env.KATION_FAKE_PROBLEM_DETAIL ?? '',
                  }
                : undefined,
        account: new FakeAccount(process.env.KATION_FAKE_LOGGED_IN !== '0', Number(process.env.KATION_FAKE_LOGIN_DELAY_MS) || 1000, () => ({
            used: fake.usedStorage(),
            max: fake.maxStorage ?? 0,
        })),
        startEvents: async () => {},
        stopEvents: async () => {},
        retryEvents: () => {},
        clearLocalData: () => clearAfterSignOut(config.cacheDir, clearLog, logger),
        dispose: flush,
    };
}
