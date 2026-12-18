import { config } from "../../package.json";

// Bootstrap reason provided by Zotero in the plugin sandbox.
declare const APP_SHUTDOWN: number;

export async function registerSettingsPane(id: string, managed: boolean) {
  const panes = Zotero.PreferencePanes;
  const pluginID = config.addonID;
  const find = () => panes.pluginPanes.find((pane) => pane.id === id);
  const register = () =>
    panes.register({
      pluginID,
      id,
      // Let Zotero resolve the files against the installed plugin. The
      // previous chrome registration can disappear before Settings opens.
      src: managed
        ? "content/enterprisePreferences.xhtml"
        : "content/preferences.xhtml",
      image: "content/icons/icon.svg",
      label: "llm-for-zotero",
    });

  // Zotero rejects duplicate IDs, even when the previous pane's source
  // has disappeared. Only replace a registration from our own plugin.
  const replacing = find()?.pluginID === pluginID;
  if (replacing) panes.unregister(id);
  await register();
  if (!replacing) return null;

  // Zotero removes panes by plugin ID after awaiting the shutdown hook.
  // If the previous install finishes shutting down late, that also removes
  // our new pane. Observe after PreferencePanes' own cleanup observer.
  const observer = {
    async shutdown(plugin: { id: string }, reason: number) {
      if (plugin.id !== pluginID) return;
      Zotero.Plugins.removeObserver(observer);
      if (reason !== APP_SHUTDOWN && !find()) await register();
    },
  };
  Zotero.Plugins.addObserver(observer);
  return () => Zotero.Plugins.removeObserver(observer);
}
