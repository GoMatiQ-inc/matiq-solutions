const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  session,
  Menu,
} = require("electron");
const fs = require("node:fs/promises"),
  path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  validateConsent,
  ToolStore,
  atomicJSON,
  download,
  verifyCatalog,
  updatesFor,
} = require("@matiq-solutions/runtime");
const { ToolHost } = require("@matiq-solutions/runtime/tool-host.cjs");
const {
  chromeWindowOptions,
  attachChromeSync,
  normalizeAppearance,
} = require("@matiq-solutions/runtime/window-chrome.cjs");
const CATALOG_URL =
  "https://raw.githubusercontent.com/GoMatiQ-inc/matiq-solutions/catalog/catalog.signed.json";
async function launch(options = {}) {
  if (options.profile) app.setPath("userData", path.resolve(options.profile));
  app.setName("MatiQ Solutions");
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();
  const root = app.getPath("userData");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const publishers =
    options.publishers || require("../catalog/trust.json").publishers;
  const store = new ToolStore({
    root: path.join(root, "tool-store"),
    publishers,
  });
  await store.activatePending();
  const settingsFile = path.join(root, "settings.json"),
    catalogFile = path.join(root, "catalog.json");
  let settings = { autoUpdates: true, appearance: "system" };
  try {
    settings = {
      ...settings,
      ...JSON.parse(await fs.readFile(settingsFile, "utf8")),
    };
  } catch (e) {
    if (e.code !== "ENOENT")
      throw Error("Suite settings are damaged. Restore your settings backup.");
  }
  let settingsTail = Promise.resolve();
  function saveSettings() {
    const operation = settingsTail.then(() =>
      atomicJSON(settingsFile, { ...settings }),
    );
    // The caller receives errors; the tail lets a later explicit retry proceed.
    settingsTail = operation.catch(() => {});
    return operation;
  }
  let catalog = options.catalog || require("../catalog/catalog.json"),
    catalogStatus = "Bundled marketplace catalog. Refresh when connected.",
    activity = "",
    downloadController = null,
    downloadPhase = null,
    downloadAutomatic = false,
    downloadFinished = null,
    rollbackInProgress = false,
    catalogRefresh = null,
    quitting = false;
  try {
    const envelope = JSON.parse(await fs.readFile(catalogFile, "utf8"));
    catalog = verifyCatalog(
      envelope,
      publishers,
      Math.max(catalog.sequence, settings.catalogSequence || 0),
    );
    catalogStatus = "Verified cached marketplace.";
  } catch (e) {
    if (e.code !== "ENOENT")
      catalogStatus = "Cached marketplace unavailable: " + e.message;
  }
  const window = new BrowserWindow(
    chromeWindowOptions({
      width: 1240,
      height: 860,
      minWidth: 860,
      minHeight: 650,
      title: "MatiQ Solutions",
      appearance: settings.appearance,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    }),
  );
  window.setMenuBarVisibility(false);
  if (process.platform === "darwin")
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: "MatiQ Solutions",
          submenu: [{ role: "about" }, { role: "quit" }],
        },
        { role: "editMenu" },
        { role: "windowMenu" },
      ]),
    );
  const send = (event = { type: "changed" }) => {
    if (!window.isDestroyed())
      window.webContents.send("solutions:event", event);
  };
  const host = new ToolHost({
    window,
    store,
    dataRoot: root,
    sharedModelRoot: options.sharedModelRoot,
    getAppearance: () => settings.appearance,
    sidebarWidth: 232,
    emit: (event) => send(event),
  });
  const chromeSync = attachChromeSync(window, {
    getAppearance: () => settings.appearance,
    getExtraContents: () => [...host.running.values()],
  });
  const prepareExit = () =>
    require("./lifecycle.cjs").prepareShutdown({
      busy: () =>
        Boolean(downloadController || store.busy || rollbackInProgress),
      settings: () => settingsTail,
      dispose: () => host.dispose(),
    });
  const uiURL = pathToFileURL(path.join(__dirname, "ui/index.html")).href;
  const requireFrame =
    require("@matiq-solutions/runtime/trusted-frame.cjs").frameGuard(
      window.webContents,
      path.join(__dirname, "ui/index.html"),
    );
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (e) => e.preventDefault());
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) =>
    cb(false),
  );
  function announce(message) {
    activity = message;
    send({ type: "activity", message });
  }
  let appUpdate = {
      status: "idle",
      message: "Check for a newer signed suite release.",
    },
    updater;
  function appUpdater() {
    if (!app.isPackaged)
      throw Error("App updates are available in the installed signed release.");
    if (updater) return updater;
    updater = require("electron-updater").autoUpdater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on("checking-for-update", () => {
      appUpdate = { status: "checking", message: "Checking suite releases…" };
      send();
    });
    updater.on("update-available", (info) => {
      appUpdate = {
        status: "available",
        version: info.version,
        message: `Suite ${info.version} is available to download.`,
      };
      send();
    });
    updater.on("update-not-available", () => {
      appUpdate = { status: "current", message: "Your suite is up to date." };
      send();
    });
    updater.on("download-progress", (progress) => {
      appUpdate = {
        ...appUpdate,
        status: "downloading",
        message: `Downloading suite update · ${Math.round(progress.percent)}%`,
      };
      send();
    });
    updater.on("update-downloaded", (info) => {
      appUpdate = {
        status: "ready",
        version: info.version,
        message: `Suite ${info.version} is downloaded. Restart when your work is finished.`,
      };
      send();
    });
    updater.on("error", (error) => {
      quitting = false;
      appUpdate = { status: "error", message: error.message };
      announce("Suite update: " + error.message);
    });
    return updater;
  }
  function refreshCatalog() {
    if (!catalogRefresh)
      catalogRefresh = loadCatalog().finally(() => {
        catalogRefresh = null;
      });
    return catalogRefresh;
  }
  async function loadCatalog() {
    const response = await fetch(CATALOG_URL, {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw Error(
        `Marketplace refresh failed (${response.status}). Installed tools remain available.`,
      );
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 4 * 1024 ** 2)
        throw Error("Marketplace metadata exceeds its size limit.");
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    const envelope = JSON.parse(bytes.toString("utf8")),
      verified = verifyCatalog(
        envelope,
        publishers,
        Math.max(catalog.sequence, settings.catalogSequence || 0),
      );
    settings.catalogSequence = verified.sequence;
    await saveSettings();
    await atomicJSON(catalogFile, envelope);
    catalog = verified;
    catalogStatus = "Verified marketplace refreshed.";
    send();
    return catalog;
  }
  async function install(
    {
      id,
      update = false,
      approveCapabilities = false,
      reviewedVersion,
      reviewedCapabilities,
    },
    { automatic = false } = {},
  ) {
    if (automatic && (!settings.autoUpdates || rollbackInProgress))
      return { cancelled: true };
    if (rollbackInProgress) throw Error("Wait for tool rollback to finish.");
    if (downloadController)
      throw Error("Wait for the current tool download or cancel it.");
    const installed = await store.state();
    if (update && !installed.tools[id])
      throw Error("Updates apply only to installed tools.");
    const tool = catalog.tools.find((t) => t.id === id);
    if (!tool)
      throw Error("Refresh the marketplace and choose an available tool.");
    if (approveCapabilities)
      validateConsent(tool, { reviewedVersion, reviewedCapabilities });
    else if (!update)
      throw Error("Review the tool requirements before installing.");
    const release = tool.packages[store.target];
    if (!release) throw Error("This tool is not available for your device.");
    if (automatic && (!settings.autoUpdates || rollbackInProgress))
      return { cancelled: true };
    if (rollbackInProgress) throw Error("Wait for tool rollback to finish.");
    if (downloadController)
      throw Error("Wait for the current tool download or cancel it.");
    downloadController = new AbortController();
    downloadAutomatic = automatic;
    let resolveDownloadFinished;
    downloadFinished = new Promise((resolve) => {
      resolveDownloadFinished = resolve;
    });
    downloadPhase = "downloading";
    send();
    announce(`Downloading ${tool.name}…`);
    try {
      const bytes = await (options.download || download)(release.url, {
        ...release,
        signal: downloadController.signal,
        progress: (p) =>
          announce(`Downloading ${tool.name} · ${Math.round(p * 100)}%`),
      });
      downloadPhase = "verifying";
      send();
      await store.install(bytes, {
        update,
        approveCapabilities,
        expectedId: id,
        expectedVersion: tool.version,
        expectedCapabilities: tool.capabilities || [],
      });
      announce(
        update
          ? `${tool.name} update downloaded. Restart when ready.`
          : `${tool.name} installed. Choose Open.`,
      );
    } catch (error) {
      if (downloadController.signal.aborted) {
        announce(
          "Download cancelled. Choose Install or Download update to try again.",
        );
        return { cancelled: true };
      }
      throw error;
    } finally {
      downloadController = null;
      downloadPhase = null;
      downloadAutomatic = false;
      downloadFinished = null;
      resolveDownloadFinished();
      send();
    }
  }
  async function checkUpdates() {
    if (!options.catalog) await refreshCatalog();
    const installed = await store.state();
    const available = updatesFor(installed, catalog, store.target);
    if (settings.autoUpdates)
      for (const t of available) {
        if (!settings.autoUpdates || rollbackInProgress) break;
        try {
          if (
            (t.capabilities || []).some(
              (capability) =>
                !installed.tools[t.id].manifest.capabilities.includes(
                  capability,
                ),
            )
          )
            throw Error(
              "Review the new permissions in Downloads & updates before downloading this update.",
            );
          await install({ id: t.id, update: true }, { automatic: true });
        } catch (e) {
          announce(`${t.name}: ${e.message}`);
        }
      }
    return available;
  }
  ipcMain.handle("solutions:request", async (event, name, args = {}) => {
    await requireFrame(event);
    if (typeof name !== "string" || JSON.stringify(args).length > 10000)
      throw Error("Invalid suite request.");
    if (rollbackInProgress && !["state", "hide"].includes(name))
      throw Error(
        "Wait for tool rollback to finish before starting another operation.",
      );
    switch (name) {
      case "state": {
        const installed = await store.state();
        return {
          version: app.getVersion(),
          target: store.target,
          installed,
          catalog,
          catalogStatus,
          settings,
          installing:
            Boolean(downloadController) || store.busy || rollbackInProgress,
          canCancelDownload: downloadPhase === "downloading",
          activity,
          running: await host.status(),
          selected: host.selected,
          viewMode: host.viewMode,
          navigation: await host.navigation(),
          appUpdate,
          updates: updatesFor(installed, catalog, store.target),
        };
      }
      case "catalog.refresh":
        return refreshCatalog();
      case "install":
        return install(args);
      case "download.cancel":
        if (!downloadController || downloadPhase !== "downloading")
          throw Error(
            "The download has finished. Wait for package verification to complete.",
          );
        downloadController.abort();
        return { requested: true };
      case "open": {
        announce("Opening installed tool…");
        try {
          const result = await host.open(args.id, {
            settings: args.settings === true,
          });
          announce("Tool ready.");
          return result;
        } catch (error) {
          announce(error.message);
          throw error;
        }
      }
      case "navigation":
        await host.navigate(args.id, args.index);
        return true;
      case "overlay":
        if (typeof args.open !== "boolean")
          throw Error("Choose whether the launcher is open.");
        host.setOverlay(args.open);
        return true;
      case "close":
        await host.close(args.id);
        return true;
      case "rollback": {
        if ((downloadController || store.busy) && !downloadAutomatic)
          throw Error(
            "Finish or cancel your manual tool download before rolling back.",
          );
        rollbackInProgress = true;
        try {
          await host.close(args.id);
          settings.autoUpdates = false;
          const pending = downloadFinished;
          if (downloadAutomatic && downloadPhase === "downloading")
            downloadController.abort();
          await saveSettings();
          if (pending) await pending;
          await store.rollback(args.id);
          announce(
            "Previous tool version restored. Automatic tool downloads are paused; review updates before enabling them in Settings.",
          );
          return true;
        } finally {
          rollbackInProgress = false;
          send();
        }
      }
      case "hide":
        host.hide();
        return true;
      case "uninstall":
        await host.close(args.id);
        await store.uninstall(args.id);
        return true;
      case "enable":
        await host.close(args.id);
        await store.enable(args.id, args.enabled);
        return true;
      case "updates.check":
        return checkUpdates();
      case "sidebar": {
        if (typeof args.collapsed === "boolean") {
          host.setSidebarWidth(args.collapsed ? 0 : 232);
          return true;
        }
        if (typeof args.width === "number" && Number.isFinite(args.width) && args.width >= 0) {
          host.setSidebarWidth(args.width);
          return true;
        }
        throw Error("Choose whether the sidebar is collapsed.");
      }
      case "settings": {
        let changed = false;
        if (args.autoUpdates !== undefined) {
          if (typeof args.autoUpdates !== "boolean")
            throw Error("Choose whether automatic downloads are enabled.");
          settings.autoUpdates = args.autoUpdates;
          changed = true;
        }
        if (args.appearance !== undefined) {
          const next = normalizeAppearance(args.appearance);
          if (next !== args.appearance)
            throw Error("Choose light, dark, or system appearance.");
          settings.appearance = next;
          chromeSync.sync();
          changed = true;
        }
        if (!changed)
          throw Error("Choose a setting to update.");
        await saveSettings();
        return true;
      }
      case "restart":
        await prepareExit();
        app.relaunch();
        quitting = true;
        app.quit();
        return { requested: true };
      case "app.update.check":
        if (["checking", "downloading", "ready"].includes(appUpdate.status))
          throw Error("Finish the current suite update before checking again.");
        await appUpdater().checkForUpdates();
        return true;
      case "app.update.download":
        if (appUpdate.status !== "available")
          throw Error("Check for an available suite update first.");
        appUpdate = {
          ...appUpdate,
          status: "downloading",
          message: "Starting suite update download…",
        };
        send();
        await appUpdater().downloadUpdate();
        return true;
      case "app.update.install":
        if (appUpdate.status !== "ready")
          throw Error("Download the suite update before restarting.");
        await prepareExit();
        quitting = true;
        try {
          appUpdater().quitAndInstall(false, true);
        } catch (error) {
          quitting = false;
          throw error;
        }
        return { requested: true };
      default:
        throw Error("Unknown suite operation.");
    }
  });
  app.on("second-instance", () => {
    window.show();
    window.focus();
  });
  app.on("activate", () => {
    window.show();
    window.focus();
  });
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    host
      .status()
      .then((tools) =>
        tools.some((t) => t.background) ? window.hide() : app.quit(),
      )
      .catch((error) => announce(error.message));
  });

  app.on("window-all-closed", () => app.quit());
  let checkingQuit = false;
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (checkingQuit) return;
    checkingQuit = true;
    (async () => {
      if (!await host.prepareQuit()) return;
      await prepareExit();
      quitting = true;
      app.quit();
    })().catch((e) => {
      announce(e.message);
      if (!window.isDestroyed()) window.show();
      dialog.showErrorBox("MatiQ Solutions could not quit", e.message);
    }).finally(() => { checkingQuit = false; });
  });
  await window.loadURL(uiURL);
  let timer, initialCheck;
  if (!options.catalog) {
    initialCheck = setTimeout(
      () => checkUpdates().catch((error) => announce(error.message)),
      1000,
    );
    initialCheck.unref();
    timer = setInterval(
      () => checkUpdates().catch((e) => announce(e.message)),
      6 * 60 * 60 * 1000,
    );
    timer.unref();
  }
  app.once("will-quit", () => {
    clearInterval(timer);
    clearTimeout(initialCheck);
    ipcMain.removeHandler("solutions:request");
  });
  return { window, store, host };
}
if (app.getAppPath() === path.resolve(__dirname, ".."))
  launch().catch((e) => {
    dialog.showErrorBox("MatiQ Solutions could not start", e.message);
    app.quit();
  });
module.exports = { launch };
