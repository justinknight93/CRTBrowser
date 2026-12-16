// Content blocking with uBlock Origin's default filter lists, via Ghostery's
// adblocker engine (@ghostery/adblocker-electron, MPL-2.0).
//
// Lists: uBlock filters (+ badware, privacy, quick fixes, unbreak, resource abuse),
// EasyList, EasyPrivacy and Peter Lowe's list. Includes cosmetic filtering and
// uBO scriptlets. The compiled engine is cached on disk and refreshed every few days.

const { app, net } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

const MAX_CACHE_AGE_MS = 3 * 24 * 60 * 60 * 1000;

const LIST_NAMES = [
  'uBlock filters', 'uBlock filters – Badware risks', 'uBlock filters – Privacy',
  'uBlock filters – Quick fixes', 'uBlock filters – Unbreak', 'EasyList', 'EasyPrivacy',
  "Peter Lowe's list",
];

class Blocker extends EventEmitter {
  constructor() {
    super();
    this.engine = null;
    this.session = null;
    this.status = 'loading';     // 'loading' | 'ready' | 'error'
    this.error = null;
    this.updatedAt = null;
    this.enabled = true;
    this.allowlist = new Set();  // hostnames where blocking is off
    this.counts = new Map();     // page webContents id -> blocked on current page
    this.total = 0;
    this.lists = LIST_NAMES;

    const dir = app.getPath('userData');
    this.cachePath = path.join(dir, 'adblock-engine.bin');
    this.prefsPath = path.join(dir, 'adblock-prefs.json');
    this.loadPrefs();
  }

  // ---- persistence ---------------------------------------------------------
  loadPrefs() {
    try {
      const p = JSON.parse(fs.readFileSync(this.prefsPath, 'utf8'));
      this.enabled = p.enabled !== false;
      this.allowlist = new Set(p.allowlist || []);
      this.total = p.total || 0;
    } catch (_) { /* first run */ }
  }

  savePrefs() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const data = { enabled: this.enabled, allowlist: [...this.allowlist], total: this.total };
      fs.promises.writeFile(this.prefsPath, JSON.stringify(data)).catch(() => {});
    }, 500);
  }

  // ---- setup ---------------------------------------------------------------
  async init(session) {
    this.session = session;
    try {
      let fresh = false;
      try {
        fresh = Date.now() - fs.statSync(this.cachePath).mtimeMs < MAX_CACHE_AGE_MS;
      } catch (_) {}
      if (!fresh) fs.rmSync(this.cachePath, { force: true });
      await this.load();
    } catch (err) {
      this.status = 'error';
      this.error = String(err && err.message || err);
      console.error('[blocker] failed to load filter lists:', err);
      this.emit('change', null);
    }
  }

  async load() {
    const caching = {
      path: this.cachePath,
      read: (p) => fs.promises.readFile(p),
      write: (p, buf) => fs.promises.writeFile(p, buf),
    };
    const fetch = (url) => net.fetch(url);
    const engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, caching);
    this.attach(engine);
    try { this.updatedAt = fs.statSync(this.cachePath).mtimeMs; } catch (_) { this.updatedAt = Date.now(); }
    this.status = 'ready';
    this.error = null;
    this.emit('change', null);
  }

  // Wrap the engine's hooks so we can count blocks per page and honour the
  // global switch and per-site allowlist.
  attach(engine) {
    const origRequest = engine.onBeforeRequest;
    const origCosmetic = engine.onInjectCosmeticFilters;
    const origHeaders = engine.onHeadersReceived;

    engine.onBeforeRequest = (details, callback) => {
      if (!this.isActiveFor(details.webContents)) return callback({});
      origRequest(details, (res) => {
        if (res && (res.cancel || res.redirectURL)) this.countBlocked(details.webContentsId);
        callback(res);
      });
    };
    engine.onHeadersReceived = (details, callback) => {
      if (!this.isActiveFor(details.webContents)) return callback({});
      origHeaders(details, callback);
    };
    engine.onInjectCosmeticFilters = async (event, url, msg) => {
      if (!this.isActiveFor(event.sender)) return;
      return origCosmetic(event, url, msg);
    };

    if (this.engine) this.engine.disableBlockingInSession(this.session);
    this.engine = engine;
    engine.enableBlockingInSession(this.session);
  }

  // ---- state ---------------------------------------------------------------
  hostOf(url) {
    try { return new URL(url).hostname; } catch (_) { return ''; }
  }

  isActiveFor(webContents) {
    if (!this.enabled) return false;
    if (!webContents || webContents.isDestroyed()) return true;
    const host = this.hostOf(webContents.getURL());
    return !(host && this.allowlist.has(host));
  }

  countBlocked(webContentsId) {
    if (!webContentsId) return;
    this.counts.set(webContentsId, (this.counts.get(webContentsId) || 0) + 1);
    this.total++;
    this.savePrefs();
    this.emit('change', webContentsId);
  }

  resetCount(webContentsId) {
    this.counts.set(webContentsId, 0);
    this.emit('change', webContentsId);
  }

  forget(webContentsId) { this.counts.delete(webContentsId); }

  stateFor(webContents) {
    const url = webContents && !webContents.isDestroyed() ? webContents.getURL() : '';
    const host = /^https?:/.test(url) ? this.hostOf(url) : '';
    return {
      status: this.status,
      error: this.error,
      enabled: this.enabled,
      host,
      siteEnabled: !(host && this.allowlist.has(host)),
      blocked: (webContents && this.counts.get(webContents.id)) || 0,
      total: this.total,
      updatedAt: this.updatedAt,
      lists: this.lists,
    };
  }

  // ---- actions ---------------------------------------------------------------
  setEnabled(on) {
    this.enabled = !!on;
    this.savePrefs();
    this.emit('change', null);
  }

  setSiteEnabled(host, on) {
    if (!host) return;
    if (on) this.allowlist.delete(host); else this.allowlist.add(host);
    this.savePrefs();
    this.emit('change', null);
  }

  async update() {
    if (this.status === 'loading') return;
    this.status = 'loading';
    this.emit('change', null);
    try {
      fs.rmSync(this.cachePath, { force: true });
      await this.load();
    } catch (err) {
      this.status = this.engine ? 'ready' : 'error';
      this.error = String(err && err.message || err);
      this.emit('change', null);
    }
  }
}

module.exports = { Blocker };
