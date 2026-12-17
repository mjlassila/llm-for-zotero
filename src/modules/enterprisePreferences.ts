import { config } from "../../package.json";
import {
  enterpriseStatus,
  setEnterpriseManualModel,
} from "../utils/enterprisePolicy";
import {
  notifyModelProviderGroupsChanged,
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
  const input = doc.getElementById(prefix + "model") as HTMLInputElement | null;
  const save = doc.getElementById(prefix + "save") as HTMLButtonElement | null;
  if (!provider || !status || !button || !input || !save) return;
  const initial = enterpriseStatus();
  if (initial.kind === "managed") input.value = initial.manualModel;
  const render = () => {
    const policy = enterpriseStatus();
    input.disabled =
      save.disabled =
      button.disabled =
        policy.kind !== "managed";
    if (policy.kind !== "managed") {
      provider.textContent =
        "The enterprise policy could not be verified. Model requests are blocked.";
      status.textContent =
        "Contact your administrator and restart Zotero after the policy is restored.";
      return;
    }
    provider.textContent = `Managed by ${policy.organization} · ${policy.apiBase}`;
    button.textContent = policy.manualModel
      ? "Use automatic discovery"
      : "Refresh models";
    if (policy.manualModel) {
      status.textContent = "Using manual model ID: " + policy.manualModel;
      return;
    }
    status.textContent = policy.catalogError
      ? "No models available. Check the managed service and refresh."
      : policy.models.length
        ? policy.models.length + " models available"
        : "Loading models…";
  };
  render();
  const unsubscribe = subscribeModelProviderGroups(render);
  doc.defaultView?.addEventListener("unload", unsubscribe, { once: true });
  save.onclick = () => {
    try {
      setEnterpriseManualModel(input.value);
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "Could not save model ID.";
      return;
    }
    input.value = input.value.trim();
    notifyModelProviderGroupsChanged();
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      save.click();
    }
  };
  button.onclick = async () => {
    const current = enterpriseStatus();
    if (current.kind === "managed" && current.manualModel) {
      setEnterpriseManualModel(null);
      input.value = "";
      notifyModelProviderGroupsChanged();
    }
    button.disabled = true;
    status.textContent = "Loading models…";
    await refreshManagedModelEntries();
    render();
  };
}
