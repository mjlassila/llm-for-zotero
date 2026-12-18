import { config } from "../../package.json";
import {
  enterpriseStatus,
  setEnterpriseManualModel,
  setEnterpriseUserKey,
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
  const modelControls = doc.getElementById(prefix + "model-controls");
  const input = doc.getElementById(prefix + "model") as HTMLInputElement | null;
  const save = doc.getElementById(prefix + "save") as HTMLButtonElement | null;
  const key = doc.getElementById(prefix + "key") as HTMLInputElement | null;
  const applyKey = doc.getElementById(
    prefix + "apply-key",
  ) as HTMLButtonElement | null;
  const clearKey = doc.getElementById(
    prefix + "clear-key",
  ) as HTMLButtonElement | null;
  const keyStatus = doc.getElementById(prefix + "key-status");
  if (
    !provider ||
    !status ||
    !button ||
    !input ||
    !save ||
    !key ||
    !applyKey ||
    !clearKey ||
    !keyStatus
  )
    return;
  key.value = "";
  const initial = enterpriseStatus();
  if (initial.kind === "managed") input.value = initial.manualModel;
  const render = () => {
    const policy = enterpriseStatus();
    const fixed = policy.kind === "managed" && Boolean(policy.fixedModel);
    if (modelControls) modelControls.hidden = fixed;
    input.disabled =
      save.disabled =
      button.disabled =
        policy.kind !== "managed" || fixed;
    key.disabled = applyKey.disabled =
      policy.kind !== "managed" || policy.keySource === "policy";
    clearKey.disabled =
      policy.kind !== "managed" ||
      (policy.keySource !== "saved" && policy.keySource !== "unavailable");
    if (policy.kind !== "managed") {
      key.value = "";
      keyStatus.textContent = "";
      provider.textContent =
        "The enterprise policy could not be verified. Model requests are blocked.";
      status.textContent =
        "Contact your administrator and restart Zotero after the policy is restored.";
      return;
    }
    provider.textContent = `Managed by ${policy.organization} · ${policy.apiBase}`;
    keyStatus.textContent =
      policy.keySource === "policy"
        ? "Your administrator supplies the API key."
        : policy.keySource === "unavailable"
          ? "Could not read the saved API key. Unlock credential storage and restart Zotero, or replace or clear the key."
          : policy.keySource === "saved"
            ? "API key saved for this provider. Enter a new key to replace it."
            : "Optional. Enter the key without the Bearer prefix. It stays saved until you clear it.";
    if (policy.fixedModel) {
      status.textContent = "Fixed model ID: " + policy.fixedModel;
      return;
    }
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
  const changeKey = async (value: string | null) => {
    key.value = "";
    try {
      applyKey.disabled = clearKey.disabled = true;
      await setEnterpriseUserKey(value);
    } catch (error) {
      render();
      keyStatus.textContent =
        error instanceof Error ? error.message : "Could not apply API key.";
      return;
    }
    notifyModelProviderGroupsChanged();
    await refreshManagedModelEntries();
  };
  applyKey.onclick = () => changeKey(key.value);
  clearKey.onclick = () => changeKey(null);
  key.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      applyKey.click();
    }
  };
  if (initial.kind === "managed" && initial.fixedModel) return;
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
