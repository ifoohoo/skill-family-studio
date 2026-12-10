// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 独立端口双口令持久小网页守护进程（AppDaemonSupervisor）核心类与工厂。

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { normalizeSliceId } from '../runtime-store.mjs';
import { handleSupervisorHttpRequest } from './http-router.mjs';
import {
  performExecuteRollback,
  performExportDeltaXlsx,
  performHotUpgradeWebapp,
  performPreflightRollback,
} from './lifecycle-ops.mjs';
import { buildRecordProjection } from './protocol.mjs';
import {
  ensureSupervisorLayout,
  initSupervisorAuth,
  readStoreRaw,
  writeStoreRaw,
} from './storage.mjs';

/**
 * 独立端口双口令持久小网页守护进程（Sub-Webapp Supervisor）。
 */
export class AppDaemonSupervisor {
  #server = null;
  #inFlightRequests = new Set();
  #drainWaiters = [];
  #writeQueue = Promise.resolve();
  #issuedDeltaReceipts = new Map();
  #authRecord = null;
  #rawSubmitterToken = null;
  #rawAdminToken = null;

  constructor({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sliceId = 'internal-webapp',
    appPort = 0,
    host = '127.0.0.1',
    lanShareEnabled = false,
    lanIp = null,
    schemaFields = ['title', 'applicant'],
    appSchemaVersion = 1,
    submitterToken = null,
    adminToken = null,
    activeReleaseId = 'rel-v1.0',
    activatedAt = null,
    newFieldsOnlyInActiveRelease = [],
  } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.homeDir = homeDir;
    this.runtimeBaseDir = runtimeBaseDir;
    this.sliceId = normalizeSliceId(sliceId);
    this.requestedPort = Number(appPort) || 0;
    this.host = lanShareEnabled ? '0.0.0.0' : (host || '127.0.0.1');
    this.lanShareEnabled = Boolean(lanShareEnabled);
    this.lanIp = lanIp ? String(lanIp).trim() : null;
    this.schemaFields = Array.isArray(schemaFields) ? [...schemaFields] : ['title', 'applicant'];
    this.appSchemaVersion = Number(appSchemaVersion) || 1;
    this.activeReleaseId = activeReleaseId || 'rel-v1.0';
    this.activatedAt = activatedAt || new Date().toISOString();
    this.newFieldsOnlyInActiveRelease = Array.isArray(newFieldsOnlyInActiveRelease)
      ? [...newFieldsOnlyInActiveRelease]
      : [];
    this.#rawSubmitterToken = submitterToken ? String(submitterToken) : null;
    this.#rawAdminToken = adminToken ? String(adminToken) : null;
    this.port = 0;
    this.url = null;
    this.layout = null;
  }

  async #ensureLayout() {
    this.layout = await ensureSupervisorLayout({
      workspaceRoot: this.workspaceRoot,
      homeDir: this.homeDir,
      runtimeBaseDir: this.runtimeBaseDir,
      currentLayout: this.layout,
    });
    return this.layout;
  }

  #enqueueWrite(fn) {
    const next = this.#writeQueue.then(fn, fn);
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  getAuthFilePath() {
    return join(this.layout.appdataDir, 'auth.json');
  }

  getStoreFilePath() {
    return join(this.layout.appdataDir, 'store.json');
  }

  getAllowedOrigins() {
    const origins = new Set([
      `http://127.0.0.1:${this.port}`,
      `http://localhost:${this.port}`,
    ]);
    if (this.lanShareEnabled && this.lanIp) {
      origins.add(`http://${this.lanIp}:${this.port}`);
    }
    return origins;
  }

  async #initAuth() {
    const layout = await this.#ensureLayout();
    const res = await initSupervisorAuth({
      layout,
      authPath: this.getAuthFilePath(),
      rawSubmitterToken: this.#rawSubmitterToken,
      rawAdminToken: this.#rawAdminToken,
    });
    this.#authRecord = res.authRecord;
    this.#rawSubmitterToken = res.rawSubmitterToken;
    this.#rawAdminToken = res.rawAdminToken;
  }

  async #readStoreRaw() {
    const layout = await this.#ensureLayout();
    return readStoreRaw({
      layout,
      storePath: this.getStoreFilePath(),
      appSchemaVersion: this.appSchemaVersion,
    });
  }

  async #writeStoreRaw(store) {
    const layout = await this.#ensureLayout();
    return writeStoreRaw({
      layout,
      storePath: this.getStoreFilePath(),
      appSchemaVersion: this.appSchemaVersion,
      store,
    });
  }

  async seedRecords(records = []) {
    return this.#enqueueWrite(async () => {
      const store = await this.#readStoreRaw();
      store.records.push(...records.map(r => ({
        id: r.id || `rec-${randomUUID().slice(0, 8)}`,
        receiptCode: r.receiptCode || `RCP-${randomUUID().slice(0, 6).toUpperCase()}`,
        submitterHash: r.submitterHash || 'seed',
        archived: Boolean(r.archived),
        releaseId: r.releaseId || this.activeReleaseId,
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
        data: r.data && typeof r.data === 'object' ? { ...r.data } : {},
      })));
      await this.#writeStoreRaw(store);
      return store.records.length;
    });
  }

  async readAllRecords() {
    const store = await this.#readStoreRaw();
    return store.records.map(r => buildRecordProjection(r, this.schemaFields));
  }

  async #handleHttpRequest(req, res) {
    this.#inFlightRequests.add(req);
    try {
      const ctx = {
        sliceId: this.sliceId,
        activeReleaseId: this.activeReleaseId,
        port: this.port,
        schemaFields: this.schemaFields,
        getLanShareEnabled: () => this.lanShareEnabled,
        getAllowedOrigins: () => this.getAllowedOrigins(),
        getAuthRecord: () => this.#authRecord,
        enqueueWrite: fn => this.#enqueueWrite(fn),
        readStoreRaw: () => this.#readStoreRaw(),
        writeStoreRaw: store => this.#writeStoreRaw(store),
        readAllRecords: () => this.readAllRecords(),
        exportDeltaXlsx: () => this.exportDeltaXlsx(),
        setLanShare: opts => this.setLanShare(opts),
      };
      await handleSupervisorHttpRequest(ctx, req, res);
    } finally {
      this.#inFlightRequests.delete(req);
      if (this.#inFlightRequests.size === 0 && this.#drainWaiters.length > 0) {
        const waiters = this.#drainWaiters.splice(0, this.#drainWaiters.length);
        for (const w of waiters) w();
      }
    }
  }

  setLanShare({ enabled = false, lanIp = null } = {}) {
    this.lanShareEnabled = Boolean(enabled);
    this.lanIp = lanIp ? String(lanIp).trim() : null;
    return [...this.getAllowedOrigins()];
  }

  async drainInFlight(drainMs = 3000) {
    if (this.#inFlightRequests.size === 0) return { drained: true, remaining: 0 };
    await new Promise(resolveDrain => {
      const timer = setTimeout(resolveDrain, Math.max(50, drainMs));
      this.#drainWaiters.push(() => {
        clearTimeout(timer);
        resolveDrain();
      });
    });
    return {
      drained: this.#inFlightRequests.size === 0,
      remaining: this.#inFlightRequests.size,
    };
  }

  async start() {
    await this.#ensureLayout();
    await this.#initAuth();
    if (this.#server) {
      return this.getConnectionInfo();
    }

    const server = createServer((req, res) => {
      this.#handleHttpRequest(req, res);
    });

    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(this.requestedPort, this.host, () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    this.#server = server;
    this.port = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
    const displayHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    this.url = `http://${displayHost}:${this.port}/`;
    return this.getConnectionInfo();
  }

  async stop() {
    if (!this.#server) return;
    const srv = this.#server;
    this.#server = null;
    await new Promise(resolveClose => srv.close(() => resolveClose()));
  }

  async close() {
    return this.stop();
  }

  getConnectionInfo() {
    return {
      ok: true,
      sliceId: this.sliceId,
      host: this.host,
      port: this.port,
      appPort: this.port,
      url: this.url,
      activeReleaseId: this.activeReleaseId,
      appSchemaVersion: this.appSchemaVersion,
      schemaFields: [...this.schemaFields],
      allowedOrigins: [...this.getAllowedOrigins()],
      submitterToken: this.#rawSubmitterToken,
      adminToken: this.#rawAdminToken,
    };
  }

  async hotUpgradeWebapp(params = {}) {
    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    const upgraded = await performHotUpgradeWebapp({
      layout,
      store,
      state: {
        workspaceRoot: this.workspaceRoot,
        homeDir: this.homeDir,
        runtimeBaseDir: this.runtimeBaseDir,
        sliceId: this.sliceId,
        schemaFields: this.schemaFields,
        appSchemaVersion: this.appSchemaVersion,
      },
      params,
      drainInFlight: ms => this.drainInFlight(ms),
    });

    this.schemaFields = upgraded.nextSchemaFields;
    this.newFieldsOnlyInActiveRelease = upgraded.addedFields;
    this.appSchemaVersion = upgraded.nextAppSchemaVersion;
    this.activeReleaseId = upgraded.activeReleaseId;
    this.activatedAt = upgraded.activatedAt;

    return upgraded.response;
  }

  async exportDeltaXlsx({ watermarkAt = null } = {}) {
    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    return performExportDeltaXlsx({
      layout,
      store,
      state: {
        activeReleaseId: this.activeReleaseId,
        newFieldsOnlyInActiveRelease: this.newFieldsOnlyInActiveRelease,
        activatedAt: this.activatedAt,
        schemaFields: this.schemaFields,
      },
      watermarkAt,
      issuedDeltaReceipts: this.#issuedDeltaReceipts,
    });
  }

  async preflightRollback(params = {}) {
    const store = await this.#readStoreRaw();
    return performPreflightRollback({
      store,
      state: {
        workspaceRoot: this.workspaceRoot,
        homeDir: this.homeDir,
        runtimeBaseDir: this.runtimeBaseDir,
        sliceId: this.sliceId,
        activeReleaseId: this.activeReleaseId,
        activatedAt: this.activatedAt,
        newFieldsOnlyInActiveRelease: this.newFieldsOnlyInActiveRelease,
      },
      params,
      issuedDeltaReceipts: this.#issuedDeltaReceipts,
    });
  }

  async executeRollback({
    targetReleaseId,
    sliceId = this.sliceId,
    slicesById = {},
    deltaExportReceipt = null,
    deltaExportConfirmed = null,
  } = {}) {
    const preflight = await this.preflightRollback({
      targetReleaseId,
      sliceId,
      slicesById,
      deltaExportReceipt,
      deltaExportConfirmed,
    });
    if (!preflight.allowed) {
      return preflight;
    }

    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    const { switched, backupPath } = await performExecuteRollback({
      layout,
      store,
      state: {
        workspaceRoot: this.workspaceRoot,
        homeDir: this.homeDir,
        runtimeBaseDir: this.runtimeBaseDir,
      },
      targetReleaseId,
      sliceId,
    });

    this.activeReleaseId = targetReleaseId;
    this.appSchemaVersion = Number(switched.manifest.appSchemaVersion) || 1;
    if (Array.isArray(switched.manifest?.metadata?.schemaFields)) {
      this.schemaFields = [...switched.manifest.metadata.schemaFields];
    }
    this.newFieldsOnlyInActiveRelease = Array.isArray(switched.manifest?.metadata?.newFieldsOnlyInActiveRelease)
      ? [...switched.manifest.metadata.newFieldsOnlyInActiveRelease]
      : [];

    return {
      ok: true,
      statusCode: 200,
      rolledBackTo: targetReleaseId,
      backupPath,
      pointer: switched.pointer,
      manifest: switched.manifest,
    };
  }
}

export function createWebappSupervisor(options = {}) {
  return new AppDaemonSupervisor(options);
}
