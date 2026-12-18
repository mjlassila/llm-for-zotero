import { config, version } from "../../package.json";

/**
 * Gecko caches parsed chrome:// stylesheets by URL for as long as the app
 * runs, and an in-place plugin update does not clear that cache. Putting the
 * version in the URL makes each release load its own CSS, not the sheet the
 * previous version left in the cache.
 */
export function pluginStylesheetHref(
  path: string,
  pluginVersion: string = version,
): string {
  return `chrome://${config.addonRef}/content/${path}?v=${encodeURIComponent(
    pluginVersion,
  )}`;
}
