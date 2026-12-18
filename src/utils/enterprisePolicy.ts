import {
  normalizeEnterpriseBase,
  validModelId,
  fixedEnterpriseProvider,
} from "./enterpriseConfig";
import { readEnterpriseKey, writeEnterpriseKey } from "./enterpriseCredentials";
import { readStringPref, writePref } from "./pluginPrefs";
import { createAbortController } from "./apiHelpers";
import {
  isAbsoluteLocalPath,
  joinLocalPath,
  resolveHomeDir,
} from "./localPath";

declare const __requireEnterprisePolicy__: boolean;
declare const __fixedEnterpriseProvider__: ReturnType<
  typeof fixedEnterpriseProvider
> | null;

type Provider = {
  organization: string;
  apiBase: string;
  apiKey: string;
  fixedModel?: string;
};

type Policy =
  | { kind: "unmanaged" }
  | { kind: "blocked" }
  | { kind: "managed"; provider: Provider };

const blocked: Policy = { kind: "blocked" };

export function parseEnterprisePolicy(source: string): Policy {
  try {
    const { enterpriseMode, organization, apiBase, apiKey } =
      JSON.parse(source);
    const base = normalizeEnterpriseBase(apiBase);
    if (
      enterpriseMode !== true ||
      !base ||
      (organization !== undefined && typeof organization !== "string") ||
      (apiKey !== undefined &&
        (typeof apiKey !== "string" || /[^!-~]/.test(apiKey)))
    )
      return blocked;
    return {
      kind: "managed",
      provider: {
        organization: organization?.trim() || "your organization",
        apiBase: base,
        apiKey: apiKey || "",
      },
    };
  } catch {
    return blocked;
  }
}

function policyPath() {
  // __env__ is compiled into the plugin. Production must never consult
  // a user-writable policy, even when the machine policy is missing.
  if (typeof __env__ !== "undefined" && __env__ === "development") {
    const home = resolveHomeDir();
    if (!isAbsoluteLocalPath(home))
      throw new Error("Cannot locate the Zotero user's home directory.");
    return joinLocalPath(home, "Library", "LLMForZotero", "policy.json");
  }
  if (Zotero.isWin) return "C:\\ProgramData\\LLMForZotero\\policy.json";
  if (Zotero.isMac)
    return "/Library/Application Support/LLMForZotero/policy.json";
  return "/etc/llm-for-zotero/policy.json";
}

type PolicyHost = { IOUtils?: { readUTF8(path: string): Promise<string> } };

async function readPolicy(): Promise<Policy> {
  try {
    // Fixed builds never consult a file, even when the embedded values
    // are invalid. Only the URL and model cross the build boundary.
    if (
      typeof __fixedEnterpriseProvider__ !== "undefined" &&
      __fixedEnterpriseProvider__ !== null
    ) {
      const { apiBase, model } = fixedEnterpriseProvider(
        __fixedEnterpriseProvider__.apiBase,
        __fixedEnterpriseProvider__.model,
      );
      return {
        kind: "managed",
        provider: {
          apiBase,
          fixedModel: model,
          organization: "your organization",
          apiKey: "",
        },
      };
    }
    const io =
      (globalThis as PolicyHost).IOUtils ??
      (Zotero.getMainWindow() as PolicyHost)?.IOUtils;
    if (!io) return blocked;
    return parseEnterprisePolicy(await io.readUTF8(policyPath()));
  } catch (error) {
    // A missing file is the only opt-out in a standard installation.
    if (
      (error as Error)?.name === "NotFoundError" &&
      !(
        typeof __requireEnterprisePolicy__ !== "undefined" &&
        __requireEnterprisePolicy__
      )
    ) {
      return { kind: "unmanaged" };
    }
    return blocked;
  }
}

// Bootstrap calls initialize before registering any surfaces. Keep the
// decision for the lifetime of the plugin, including after a failed refresh.
let policy: Policy =
  typeof __requireEnterprisePolicy__ !== "undefined"
    ? blocked
    : { kind: "unmanaged" };
let models: readonly string[] = [];
let catalogError = false;
let manualModel = "";
// Keep user credentials out of preferences, sync, and model metadata.
let personalKey = "";
let credentialGeneration = 0;

let keyReadFailed = false;
let writingKey = false;
export async function setEnterpriseUserKey(value: string | null) {
  if (policy.kind !== "managed" || policy.provider.apiKey)
    throw new Error("The API key is controlled by policy.");
  const key = value?.trim() ?? "";
  if (value !== null && (!key || /[^!-~]/.test(key)))
    throw new Error("Enter the API key without the Bearer prefix or spaces.");
  if (writingKey)
    throw new Error("A credential change is already in progress.");
  const current = policy;
  writingKey = true;
  try {
    await writeEnterpriseKey(current.provider.apiBase, key);
  } catch {
    throw new Error(
      "Could not update the saved API key. Check Zotero credential storage and try again.",
    );
  } finally {
    writingKey = false;
  }
  if (policy !== current) throw new Error("Policy changed. Restart Zotero.");
  keyReadFailed = false;
  personalKey = key;
  credentialGeneration++;
  refreshing = undefined;
  models = [];
  catalogError = false;
}
const manualPref = "enterpriseManualModel";

function activeModels(): readonly string[] {
  if (policy.kind !== "managed") return [];
  if (policy.provider.fixedModel) return [policy.provider.fixedModel];
  return manualModel ? [manualModel] : models;
}

// Store only the ID and the scope it belongs to. Routing and authentication
// always come from the verified policy.
export function setEnterpriseManualModel(value: string | null) {
  if (policy.kind !== "managed")
    throw new Error("Enterprise policy unavailable.");
  if (policy.provider.fixedModel)
    throw new Error("The model is fixed by this build.");
  const model = value?.trim() ?? "";
  if (value !== null && !validModelId(model))
    throw new Error("Enter a nonempty model ID without control characters.");
  writePref(
    manualPref,
    model ? JSON.stringify({ apiBase: policy.provider.apiBase, model }) : "",
  );
  manualModel = model;
  models = [];
  catalogError = false;
}

export async function initializeEnterprisePolicy() {
  policy = blocked;
  personalKey = "";
  credentialGeneration++;
  refreshing = undefined;
  models = [];
  catalogError = false;
  manualModel = "";
  keyReadFailed = false;
  policy = await readPolicy();
  if (policy.kind === "managed") {
    if (!policy.provider.apiKey) {
      try {
        personalKey = await readEnterpriseKey(policy.provider.apiBase);
      } catch {
        keyReadFailed = true;
      }
    }
    if (policy.provider.fixedModel) return;
    const raw = readStringPref(manualPref);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw);
      if (
        saved?.apiBase === policy.provider.apiBase &&
        validModelId(saved.model)
      )
        manualModel = saved.model;
    } catch {
      // Ignore damaged local preferences and use normal discovery.
    }
  }
}

export function isEnterpriseMode(): boolean {
  return policy.kind !== "unmanaged";
}

export function requireUnmanagedMode(): void {
  if (isEnterpriseMode()) throw new Error("Disabled by enterprise policy.");
}

export function enterpriseStatus() {
  if (policy.kind !== "managed") return { kind: policy.kind } as const;
  const { apiBase, organization } = policy.provider;
  return {
    kind: policy.kind,
    apiBase,
    organization,
    keySource: policy.provider.apiKey
      ? "policy"
      : personalKey
        ? "saved"
        : keyReadFailed
          ? "unavailable"
          : "none",
    fixedModel: policy.provider.fixedModel,
    manualModel,
    models: [...activeModels()],
    catalogError,
  } as const;
}

async function currentProvider(): Promise<Provider> {
  if (keyReadFailed)
    throw new Error(
      "Cannot read the saved API key. Unlock credential storage and restart Zotero, or replace or clear the key.",
    );
  if (policy.kind === "managed") {
    const previous = policy;
    const current = await readPolicy();
    if (
      policy === previous &&
      current.kind === "managed" &&
      current.provider.apiBase === policy.provider.apiBase &&
      current.provider.fixedModel === policy.provider.fixedModel &&
      current.provider.apiKey === policy.provider.apiKey
    )
      return current.provider;
    policy = blocked;
    personalKey = "";
    credentialGeneration++;
    models = [];
  }
  throw new Error("Enterprise policy unavailable or changed. Restart Zotero.");
}

function requestOptions(
  provider: Provider,
  signal?: AbortSignal | null,
): RequestInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const key = provider.apiKey || personalKey;
  if (key) headers.Authorization = "Bearer " + key;
  return {
    headers,
    signal,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  };
}

// Startup and manual refresh can overlap. A slower response must never
// restore an older catalog after a failed refresh.
let refreshing: Promise<void> | undefined;
export function refreshEnterpriseModels(): Promise<void> {
  if (policy.kind !== "managed" || policy.provider.fixedModel || manualModel)
    return Promise.resolve();
  const generation = credentialGeneration;
  refreshing ??= loadCatalog(generation).finally(() => {
    if (generation === credentialGeneration) refreshing = undefined;
  });
  return refreshing;
}

async function loadCatalog(generation: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const controller = createAbortController();
    timer = setTimeout(() => controller.abort(), 10000);
    const provider = await currentProvider();
    if (generation !== credentialGeneration) return;
    const fetchFn = ztoolkit.getGlobal("fetch") as typeof fetch;
    const response = await fetchFn(provider.apiBase + "/models", {
      ...requestOptions(provider, controller.signal),
      method: "GET",
    });
    if (!response.ok) throw new Error();
    const { data } = (await response.json()) as { data?: unknown };
    if (!Array.isArray(data)) throw new Error();
    const ids = new Set<string>();
    for (const row of data) {
      if (validModelId(row?.id)) ids.add(row.id);
    }
    if (!ids.size) throw new Error();
    if (generation !== credentialGeneration) return;
    models = [...ids];
    catalogError = false;
  } catch {
    if (generation !== credentialGeneration) return;
    models = [];
    catalogError = true;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Shared by streaming and non-streaming calls. Construct the actual request
// here so legacy credentials, headers, redirects and retries cannot escape.
export async function sendEnterpriseChat(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch,
) {
  const provider = await currentProvider();
  const endpoint = provider.apiBase + "/chat/completions";
  if (
    url !== endpoint ||
    init.method !== "POST" ||
    typeof init.body !== "string"
  ) {
    throw new Error("Request blocked by enterprise policy.");
  }
  const payload = JSON.parse(init.body);
  if (
    !activeModels().includes(payload?.model) ||
    !Array.isArray(payload.messages)
  ) {
    throw new Error("Select an available model from the managed provider.");
  }
  return fetchFn(endpoint, {
    ...requestOptions(provider, init.signal),
    method: "POST",
    body: init.body,
  });
}
