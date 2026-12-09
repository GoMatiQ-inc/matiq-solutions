const { nativeTheme } = require("electron");

const MACOS_TRAFFIC_LIGHTS = Object.freeze({ x: 16, y: 19 });
const WINDOWS_TITLEBAR_HEIGHT = 40;
const VALID_APPEARANCES = new Set(["system", "dark", "light"]);

function normalizeAppearance(value) {
  return VALID_APPEARANCES.has(value) ? value : "system";
}

function resolveTheme(appearance = "system") {
  const mode = normalizeAppearance(appearance);
  if (mode === "dark" || mode === "light") return mode;
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

function solidBackgroundFor(theme) {
  return theme === "dark" ? "#131A2A" : "#FFFFFF";
}

function windowsTitlebarColors(theme) {
  return theme === "dark"
    ? { color: "#1E2840", symbolColor: "#ECF0F8" }
    : { color: "#E6EAF1", symbolColor: "#1B1D21" };
}

function chromeWindowOptions({
  title,
  width = 1220,
  height = 860,
  minWidth,
  minHeight,
  appearance = "system",
  webPreferences,
}) {
  const mode = normalizeAppearance(appearance);
  nativeTheme.themeSource = mode;
  const theme = resolveTheme(mode);
  const platform = process.platform;

  const base = {
    width,
    height,
    ...(minWidth ? { minWidth } : {}),
    ...(minHeight ? { minHeight } : {}),
    title,
    autoHideMenuBar: platform === "linux",
    webPreferences,
  };

  if (platform === "darwin") {
    return {
      ...base,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MACOS_TRAFFIC_LIGHTS,
      vibrancy: "sidebar",
      visualEffectState: "active",
      backgroundColor: "#00000000",
    };
  }

  if (platform === "win32") {
    return {
      ...base,
      backgroundColor: solidBackgroundFor(theme),
      titleBarStyle: "hidden",
      titleBarOverlay: {
        height: WINDOWS_TITLEBAR_HEIGHT,
        ...windowsTitlebarColors(theme),
      },
    };
  }

  return {
    ...base,
    backgroundColor: solidBackgroundFor(theme),
  };
}

function applyChromeAttributes(webContents, { theme, fullscreen = false } = {}) {
  if (!webContents || webContents.isDestroyed()) return Promise.resolve();
  const resolvedTheme = theme === "dark" || theme === "light" ? theme : resolveTheme();
  const platform = process.platform;
  const script = `(() => {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.platform = ${JSON.stringify(platform)};
    root.dataset.theme = ${JSON.stringify(resolvedTheme)};
    if (${JSON.stringify(platform === "win32")}) root.dataset.windowsTitlebar = "true";
    if (${JSON.stringify(Boolean(fullscreen))}) root.dataset.fullscreen = "true";
    else delete root.dataset.fullscreen;
  })();`;
  return webContents.executeJavaScript(script).catch(() => {});
}

function applyViewBackground(view, { theme } = {}) {
  if (!view || typeof view.setBackgroundColor !== "function") return;
  if (process.platform === "darwin") {
    view.setBackgroundColor("#00000000");
    return;
  }
  const resolvedTheme = theme === "dark" || theme === "light" ? theme : resolveTheme();
  view.setBackgroundColor(solidBackgroundFor(resolvedTheme));
}

function attachChromeSync(window, { getAppearance = () => "system", getExtraContents = () => [] } = {}) {
  const sync = () => {
    if (!window || window.isDestroyed()) return;
    const mode = normalizeAppearance(getAppearance());
    if (nativeTheme.themeSource !== mode) nativeTheme.themeSource = mode;
    const theme = resolveTheme(mode);
    const fullscreen = window.isFullScreen();

    if (process.platform === "win32") {
      window.setBackgroundColor(solidBackgroundFor(theme));
      if (typeof window.setTitleBarOverlay === "function") {
        window.setTitleBarOverlay({
          height: WINDOWS_TITLEBAR_HEIGHT,
          ...windowsTitlebarColors(theme),
        });
      }
    } else if (process.platform === "linux") {
      window.setBackgroundColor(solidBackgroundFor(theme));
    }

    applyChromeAttributes(window.webContents, { theme, fullscreen });
    for (const entry of getExtraContents()) {
      if (!entry) continue;
      if (entry.view) applyViewBackground(entry.view, { theme });
      const wc = entry.webContents || entry.view?.webContents || entry;
      if (wc && typeof wc.executeJavaScript === "function") {
        applyChromeAttributes(wc, { theme, fullscreen });
      }
    }
  };

  const onDidFinishLoad = () => sync();
  const onEnterFullScreen = () => sync();
  const onLeaveFullScreen = () => sync();
  const onThemeUpdated = () => sync();

  window.webContents.on("did-finish-load", onDidFinishLoad);
  window.on("enter-full-screen", onEnterFullScreen);
  window.on("leave-full-screen", onLeaveFullScreen);
  nativeTheme.on("updated", onThemeUpdated);

  const dispose = () => {
    nativeTheme.removeListener("updated", onThemeUpdated);
    if (!window.isDestroyed()) {
      window.webContents.removeListener("did-finish-load", onDidFinishLoad);
      window.removeListener("enter-full-screen", onEnterFullScreen);
      window.removeListener("leave-full-screen", onLeaveFullScreen);
    }
  };

  window.once("closed", dispose);
  return { sync, dispose };
}

module.exports = {
  MACOS_TRAFFIC_LIGHTS,
  WINDOWS_TITLEBAR_HEIGHT,
  normalizeAppearance,
  resolveTheme,
  chromeWindowOptions,
  applyChromeAttributes,
  applyViewBackground,
  attachChromeSync,
};
