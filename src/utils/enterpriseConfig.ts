// Shared by the build tool and the Zotero sandbox. Keep this module free
// of host-specific imports and environment access.
export function normalizeEnterpriseBase(apiBase: unknown): string | null {
  if (
    typeof apiBase !== "string" ||
    !/^https?:\/\/(?!\/)[^\s\\?#@%]+$/.test(apiBase)
  )
    return null;
  try {
    const url = new URL(apiBase);
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !loopback) ||
      url.username ||
      url.password ||
      /\/\.{1,2}(?:\/|$)/.test(apiBase) ||
      !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname)
    )
      return null;
    return url.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function validModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.trim() === value &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    !/[\ud800-\udfff]/u.test(value)
  );
}

export function fixedEnterpriseProvider(base: unknown, model: unknown) {
  const apiBase = normalizeEnterpriseBase(base);
  if (!apiBase || /\/(?:chat\/completions|models)$/.test(apiBase))
    throw new Error(
      "Set LLM_API_BASE to an HTTPS or loopback API base URL without credentials or a request endpoint.",
    );
  if (!validModelId(model))
    throw new Error(
      "Set LLM_MODEL_ID to the exact nonempty model ID without surrounding whitespace or control characters.",
    );
  return { apiBase, model };
}
