import { config } from "../../package.json";
import { enterpriseStatus } from "../utils/enterprisePolicy";
import {
  refreshManagedModelEntries,
  subscribeModelProviderGroups,
} from "../utils/modelProviders";

export function registerEnterprisePreferences(doc: Document) {
  const prefix = config.addonRef + "-managed-";
  const provider = doc.getElementById(prefix + "provider");
  const status = doc.getElementById(prefix + "status");
  const button = doc.getElementById(
    prefix + "refresh",
  ) as HTMLButtonElement | null;
  if (!provider || !status || !button) return;
  const render = () => {
    const policy = enterpriseStatus();
    button.disabled = policy.kind !== "managed";
    if (policy.kind !== "managed") {
      provider.textContent =
        "The enterprise policy could not be verified. Model requests are blocked.";
      status.textContent =
        "Contact your administrator and restart Zotero after the policy is restored.";
      return;
    }
    provider.textContent = `Managed by ${policy.organization} · ${policy.apiBase}`;
    status.textContent = policy.catalogError
      ? "No models available. Check the managed service and refresh."
      : policy.models.length
        ? policy.models.length + " models available"
        : "Loading models…";
  };
  render();
  const unsubscribe = subscribeModelProviderGroups(render);
  doc.defaultView?.addEventListener("unload", unsubscribe, { once: true });
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "Loading models…";
    await refreshManagedModelEntries();
    render();
  };
}
