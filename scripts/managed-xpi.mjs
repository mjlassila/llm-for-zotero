import { strFromU8, unzipSync } from "fflate";

// Zotero's app/scripts/fetch_xulrunner requires update_url even for manually
// distributed plugins. The reserved .invalid domain has no public update feed.
export const managedUpdateURL = "https://updates.invalid/llm-for-zotero.json";

export function verifyManagedXpi(archive) {
  const files = unzipSync(archive, {
    filter: ({ name }) => name === "manifest.json",
  });
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  const app = manifest.applications?.zotero;
  if (
    !app?.id ||
    !app.strict_max_version ||
    app.update_url !== managedUpdateURL
  ) {
    throw new Error(
      "Missing required Zotero manifest fields or unexpected update URL in managed XPI",
    );
  }
}
