/**
 * Most of this code is from Zotero team's official Make It Red example[1]
 * or the Zotero 7 documentation[2].
 * [1] https://github.com/zotero/make-it-red
 * [2] https://www.zotero.org/support/dev/zotero_7_for_developers
 */

var chromeHandle;
var instance;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "__addonRef__", rootURI + "content/"],
  ]);

  /**
   * Global variables for plugin code.
   * The `_globalThis` is the global root variable of the plugin sandbox environment
   * and all child variables assigned to it is globally accessible.
   * See `src/index.ts` for details.
   */
  const ctx = { rootURI };
  ctx._globalThis = ctx;

  // Reload the installed bundle even when an XPI replaces another at
  // the same path. Zotero also uses allowUnsafeURL for local jar:file: XPIs.
  Services.scriptloader.loadSubScriptWithOptions(
    `${rootURI}content/scripts/__addonRef__.js`,
    { target: ctx, ignoreCache: true, allowUnsafeURL: true },
  );
  instance = ctx.addon;
  await instance.hooks.onStartup({
    isUpgrade: isUpgradeReason(reason),
  });
}

async function onMainWindowLoad({ window }, reason) {
  await instance?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  await instance?.hooks.onMainWindowUnload(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  // A reinstall can start before asynchronous cleanup finishes. Never
  // tear down the new instance's chrome registration in that case.
  const retiring = instance;
  const handle = chromeHandle;
  instance = chromeHandle = null;
  try {
    if (retiring?.data.alive) {
      await retiring.hooks.onShutdown({ isUpgrade: isUpgradeReason(reason) });
    }
  } finally {
    handle?.destruct();
  }
}

async function uninstall(data, reason) {}

// Zotero applies a plugin update in the running app. Only the old version's
// shutdown reliably sees the upgrade reason: Zotero's onInstalling deletes the
// addonVersions entry before onInstalled reads it, so the new startup gets
// ADDON_INSTALL. The isUpgrade flag at startup is informational and unused.
function isUpgradeReason(reason) {
  return reason === ADDON_UPGRADE || reason === ADDON_DOWNGRADE;
}
