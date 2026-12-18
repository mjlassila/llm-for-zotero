import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import {
  setEnterpriseUserKey,
  setEnterpriseManualModel,
  enterpriseStatus,
  initializeEnterprisePolicy,
  isEnterpriseMode,
  parseEnterprisePolicy,
} from "../src/utils/enterprisePolicy";
import {
  getModelProviderGroups,
  getRuntimeModelEntries,
  setModelProviderGroups,
  refreshManagedModelEntries,
} from "../src/utils/modelProviders";
import { callLLM, callLLMStream } from "../src/utils/llmClient";
import { sendProviderRequest } from "../src/utils/providerTransport";
import {
  getConversationSystemPref,
  isRuntimeConversationSystemEnabled,
} from "../src/shared/conversationSystemPrefs";
import { claudeBridgeFetch } from "../src/claudeCode/bridgeProcess";
import { CodexAppServerProcess } from "../src/utils/codexAppServerProcess";

const apiBase = "https://llm.example.test:8443/team/v1";
const policy = {
  enterpriseMode: true,
  organization: "Research",
  apiBase,
  apiKey: "test-managed",
};
let source: string | Error;
let catalog: unknown;
let requests: { url: string; init: RequestInit }[];
const mockFetch = async (url: string, init: RequestInit) => {
  requests.push({ url, init });
  if (url.endsWith("/models")) return Response.json(catalog);
  if (JSON.parse(String(init.body)).stream) {
    return new Response(
      'data: {"choices":[{"delta":{"content":"streamed"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    );
  }
  return Response.json({
    choices: [{ message: { content: "answer" }, finish_reason: "stop" }],
  });
};

beforeEach(async () => {
  requests = [];
  source = JSON.stringify(policy);
  catalog = {
    data: [{ id: "one" }, { id: "org/two" }, { id: "one" }, { id: "" }],
  };
  class Login {
    constructor(
      public origin: string,
      _form: null,
      public httpRealm: string,
      _user: string,
      public password: string,
    ) {}
  }
  const logins: Login[] = [];
  const secrets = new Map<string, string>();
  Object.assign(globalThis, {
    Components: {
      interfaces: { nsILoginInfo: {} },
      Constructor: function () {
        return Login;
      },
    },
    Services: {
      logins: {
        searchLoginsAsync: async ({ origin, httpRealm }: Login) =>
          logins.filter(
            (l) => l.origin === origin && l.httpRealm === httpRealm,
          ),
        addLoginAsync: async (login: Login) => logins.push(login),
        modifyLoginAsync: async (old: Login, next: Login) =>
          logins.splice(logins.indexOf(old), 1, next),
        removeLoginAsync: async (login: Login) =>
          logins.splice(logins.indexOf(login), 1),
      },
    },
    IOUtils: {
      readUTF8: async () => {
        if (source instanceof Error) throw source;
        return source;
      },
    },
    Zotero: {
      OSKeyStore: {
        encrypt: async (value: string) => {
          const id = String(secrets.size);
          secrets.set(id, value);
          return id;
        },
        decrypt: async (id: string) => secrets.get(id),
        isEncrypted: (id: string) => secrets.has(id),
      },
      Prefs: {
        get: (name: string) =>
          name.endsWith(".conversationSystem")
            ? "codex"
            : name.endsWith(".apiKey")
              ? "test-user"
              : name.includes(".enable")
                ? true
                : undefined,
        set: () => assert.fail("unexpected preference write"),
      },
    },
    ztoolkit: {
      getGlobal: (key: string) => (key === "fetch" ? mockFetch : undefined),
    },
  });
  await initializeEnterprisePolicy();
});

test("only file absence permits the standard installation to use preferences", async () => {
  source = new DOMException("missing", "NotFoundError");
  await initializeEnterprisePolicy();
  assert.equal(isEnterpriseMode(), false);
  assert.equal(getConversationSystemPref(), "codex");
  for (source of [
    new Error("access denied"),
    "{",
    "{}",
    '{"enterpriseMode":false}',
    "null",
  ]) {
    await initializeEnterprisePolicy();
    assert.equal(enterpriseStatus().kind, "blocked");
    assert.deepEqual(getRuntimeModelEntries(), []);
    await assert.rejects(callLLM({ prompt: "synthetic" }), /policy/);
  }
  assert.equal(requests.length, 0);
});

test("policy accepts explicit HTTPS and loopback bases and rejects ambiguous routes", () => {
  const parse = (apiBase: string) =>
    parseEnterprisePolicy(JSON.stringify({ ...policy, apiBase })).kind;
  for (const url of [
    apiBase,
    "http://127.0.0.1:8000/v1/",
    "http://[::1]:8000/v1",
    "http://localhost:11434/v1",
  ])
    assert.equal(parse(url), "managed");
  for (const url of [
    "http://10.0.0.1/v1",
    "http://localhost.example/v1",
    "file:///tmp",
    apiBase + "?key=x",
    apiBase + "#x",
    apiBase + "/../x",
    apiBase + "/%2e",
    "https://user:pass@llm.test/v1",
  ])
    assert.equal(parse(url), "blocked");
});

test("managed discovery overrides preferences, leaves keys private and supports both chat modes", async () => {
  await refreshManagedModelEntries();
  const entries = getRuntimeModelEntries();
  assert.deepEqual(
    entries.map((row) => row.model),
    ["one", "org/two"],
  );
  setModelProviderGroups([]);
  assert.deepEqual(getRuntimeModelEntries(), entries);
  assert.equal(getModelProviderGroups()[0].apiKey, "");
  assert.equal(getConversationSystemPref(), "upstream");
  assert.equal(isRuntimeConversationSystemEnabled("codex"), false);
  const answer = await callLLM({
    prompt: "synthetic",
    model: "org/two",
    apiKey: "test-user",
  });
  assert.equal(answer.text, "answer");
  let streamed = "";
  await callLLMStream({ prompt: "synthetic", model: "one" }, (delta) => {
    streamed += delta;
  });
  assert.equal(streamed, "streamed");
  assert.deepEqual(
    requests.map((r) => r.url),
    [
      apiBase + "/models",
      apiBase + "/chat/completions",
      apiBase + "/chat/completions",
    ],
  );
  assert.deepEqual(
    requests.slice(1).map((r) => JSON.parse(String(r.init.body)).model),
    ["org/two", "one"],
  );
  for (const { init } of requests) {
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer test-managed",
    );
  }
});

test("no managed key means no bearer, even with a legacy user key", async () => {
  source = JSON.stringify({ ...policy, apiKey: undefined });
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  await callLLM({ prompt: "synthetic" });
  assert.equal(requests.length, 2);
  for (const { init } of requests)
    assert.equal(new Headers(init.headers).has("authorization"), false);
});

test("direct dispatch rejects stale models, alternative routes, methods and policy changes", async () => {
  await refreshManagedModelEntries();
  const endpoint = apiBase + "/chat/completions";
  const send = (url: string, model = "one", method = "POST") =>
    sendProviderRequest({
      url,
      init: { method, body: JSON.stringify({ model, messages: [] }) },
      fetchFn: mockFetch as typeof fetch,
      scope: { operationId: "test" },
    });
  for (const url of [
    endpoint + "?next=x",
    apiBase + "/files",
    apiBase + "/responses",
    endpoint.replace(":8443", ""),
    endpoint.replace("llm.", "other."),
  ])
    await assert.rejects(send(url));
  await assert.rejects(send(endpoint, "stale"));
  await assert.rejects(send(endpoint, "one", "PUT"));
  await assert.rejects(
    callLLM({ prompt: "synthetic", apiBase: "https://other.example/v1" }),
  );
  await assert.rejects(
    callLLM({ prompt: "synthetic", authMode: "copilot_auth" }),
  );
  source = new DOMException("removed", "NotFoundError");
  await assert.rejects(send(endpoint));
  assert.equal(enterpriseStatus().kind, "blocked");
  assert.equal(requests.length, 1);
});

test("failed refresh drops prior models and cannot fall back to another assistant", async () => {
  await refreshManagedModelEntries();
  catalog = {};
  await refreshManagedModelEntries();
  assert.deepEqual(getRuntimeModelEntries(), []);
  await assert.rejects(callLLM({ prompt: "synthetic" }));
  await assert.rejects(
    claudeBridgeFetch("http://localhost:9999"),
    /enterprise/,
  );
  await assert.rejects(CodexAppServerProcess.spawn(), /enterprise/);
  const { relaySubmitQuery } = await import("../src/webchat/relayServer");
  assert.throws(() => relaySubmitQuery({ prompt: "synthetic" }), /enterprise/);
  assert.equal(requests.length, 2);
});

test("real HTTP redirects and service failures produce no follow-up traffic", async (t) => {
  const { createServer } = await import("node:http");
  const paths: string[] = [];
  let responseStatus = 200;
  const server = createServer((request, response) => {
    paths.push(request.url || "");
    request.resume();
    response.writeHead(responseStatus, { Location: "/unapproved" });
    response.end(JSON.stringify(catalog));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port + "/v1";
  source = JSON.stringify({ enterpriseMode: true, apiBase: base });
  Object.assign(globalThis, { ztoolkit: { getGlobal: () => fetch } });
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  assert.equal(getRuntimeModelEntries().length, 2);
  for (responseStatus of [307, 503]) {
    await assert.rejects(
      sendProviderRequest({
        url: base + "/chat/completions",
        scope: { operationId: "test" },
        fetchFn: fetch,
        init: {
          method: "POST",
          body: JSON.stringify({ model: "one", messages: [] }),
        },
      }).then((response) => {
        if (!response.ok) throw new Error("unavailable");
      }),
    );
  }
  responseStatus = 302;
  await refreshManagedModelEntries();
  assert.deepEqual(getRuntimeModelEntries(), []);
  assert.deepEqual(paths, [
    "/v1/models",
    "/v1/chat/completions",
    "/v1/chat/completions",
    "/v1/models",
  ]);
});

test("a policy-required package stays locked even if no policy exists", async (t) => {
  Object.assign(globalThis, { __requireEnterprisePolicy__: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__requireEnterprisePolicy__");
  });
  source = new DOMException("missing", "NotFoundError");
  await initializeEnterprisePolicy();
  assert.equal(enterpriseStatus().kind, "blocked");
  assert.deepEqual(getModelProviderGroups(), []);
  await assert.rejects(callLLM({ prompt: "synthetic" }), /policy/);
  assert.equal(requests.length, 0);
});

test("model refresh removes retired IDs and a changed policy requires restart", async () => {
  await refreshManagedModelEntries();
  const originalID = getRuntimeModelEntries()[1].entryId;
  catalog = { data: [{ id: "org/two" }] };
  await refreshManagedModelEntries();
  assert.equal(getRuntimeModelEntries()[0].entryId, originalID);
  await assert.rejects(
    callLLM({ model: "one", prompt: "synthetic" }),
    /blocked/,
  );
  source = JSON.stringify({
    ...policy,
    apiBase: "https://replacement.example.test/v1",
  });
  await assert.rejects(
    callLLM({ model: "org/two", prompt: "synthetic" }),
    /policy/,
  );
  assert.equal(requests.length, 2);
});

test("development reads the user policy for startup, catalog and chat, production only reads the machine policy", async (t) => {
  const paths: string[] = [];
  const home = "/Users/Test User";
  Object.assign(globalThis, {
    __env__: "development",
    PathUtils: { homeDir: home },
    Zotero: { isMac: true },
    IOUtils: {
      readUTF8: async (path: string) => {
        paths.push(path);
        return JSON.stringify(policy);
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__env__");
    Reflect.deleteProperty(globalThis, "PathUtils");
  });
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  await callLLM({ prompt: "synthetic" });
  assert.deepEqual(
    paths,
    Array(3).fill(home + "/Library/LLMForZotero/policy.json"),
  );
  paths.length = 0;
  Object.assign(globalThis, { __env__: "production" });
  await initializeEnterprisePolicy();
  assert.deepEqual(paths, [
    "/Library/Application Support/LLMForZotero/policy.json",
  ]);
});

test("development fails closed if Zotero cannot resolve a home directory", async (t) => {
  Object.assign(globalThis, { __env__: "development" });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__env__");
  });
  await initializeEnterprisePolicy();
  assert.equal(enterpriseStatus().kind, "blocked");
});

async function openSettings() {
  const { registerEnterprisePreferences } =
    await import("../src/modules/enterprisePreferences");
  let unload: () => void = () => {};
  const elements = Object.fromEntries(
    [
      "model",
      "model-controls",
      "save",
      "refresh",
      "status",
      "provider",
      "key",
      "apply-key",
      "clear-key",
      "key-status",
    ].map((name) => ["llmforzotero-managed-" + name, {}]),
  );
  registerEnterprisePreferences({
    getElementById: (id: string) => elements[id],
    defaultView: {
      addEventListener: (_name: string, handler: () => void) => {
        unload = handler;
      },
    },
  } as unknown as Document);
  return { elements, unload };
}

test("manual model from Settings survives restart and skips discovery without changing the route", async () => {
  const prefs = new Map<string, string>();
  Object.assign(globalThis, {
    Zotero: {
      Prefs: {
        get: (name: string) => prefs.get(name),
        set: (name: string, value: string) => prefs.set(name, value),
      },
    },
  });
  const { elements, unload } = await openSettings();
  const input = elements["llmforzotero-managed-model"] as HTMLInputElement;
  const save = elements["llmforzotero-managed-save"] as HTMLButtonElement;
  const refresh = elements["llmforzotero-managed-refresh"] as HTMLButtonElement;
  try {
    input.value = "  org/my-model:7b  ";
    save.onclick!({} as MouseEvent);
    assert.equal(getRuntimeModelEntries()[0].model, "org/my-model:7b");
    assert.ok(!JSON.stringify([...prefs]).includes(policy.apiKey));
    await initializeEnterprisePolicy();
    await refreshManagedModelEntries();
    assert.equal(requests.length, 0);
    await callLLM({ prompt: "synthetic" });
    assert.equal(requests[0].url, apiBase + "/chat/completions");
    assert.equal(
      JSON.parse(String(requests[0].init.body)).model,
      "org/my-model:7b",
    );
    await assert.rejects(
      callLLM({ prompt: "synthetic", model: "one" }),
      /blocked/,
    );
    await assert.rejects(
      callLLM({ prompt: "synthetic", apiBase: "https://other.example.test" }),
      /blocked/,
    );
    input.value = " ";
    save.onclick!({} as MouseEvent);
    assert.equal(getRuntimeModelEntries()[0].model, "org/my-model:7b");
    await refresh.onclick!({} as MouseEvent);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, apiBase + "/models");
    assert.deepEqual(
      getRuntimeModelEntries().map((row) => row.model),
      ["one", "org/two"],
    );
  } finally {
    unload();
  }
});

test("a manual model cannot carry over to another approved endpoint", async () => {
  const { setEnterpriseManualModel } =
    await import("../src/utils/enterprisePolicy");
  let saved = "";
  Object.assign(globalThis, {
    Zotero: {
      Prefs: {
        get: () => saved,
        set: (_name: string, value: string) => {
          saved = value;
        },
      },
    },
  });
  assert.throws(() => setEnterpriseManualModel("bad\nmodel"));
  setEnterpriseManualModel("manual");
  source = JSON.stringify({
    ...policy,
    apiBase: "https://other.example.test/v1",
  });
  await initializeEnterprisePolicy();
  assert.deepEqual(getRuntimeModelEntries(), []);
  await refreshManagedModelEntries();
  assert.equal(requests[0].url, "https://other.example.test/v1/models");
});

test("Settings persists a replacement key across restarts until cleared", async (t) => {
  source = JSON.stringify({ ...policy, apiKey: "" });
  await initializeEnterprisePolicy();
  const { elements, unload } = await openSettings();
  t.after(unload);
  const input = elements["llmforzotero-managed-key"] as HTMLInputElement;
  const apply = elements["llmforzotero-managed-apply-key"] as HTMLButtonElement;
  const clear = elements["llmforzotero-managed-clear-key"] as HTMLButtonElement;
  const auth = () =>
    new Headers(requests.at(-1)?.init.headers).get("Authorization");
  assert.equal(input.disabled, false);
  input.value = "Bearer bad";
  await apply.onclick!({} as MouseEvent);
  assert.equal(requests.length, 0);
  input.value = "personal-test-token";
  await apply.onclick!({} as MouseEvent);
  assert.equal(input.value, "");
  assert.equal(auth(), "Bearer personal-test-token");
  assert.equal(requests[0].url, apiBase + "/models");
  assert.ok(
    !JSON.stringify([
      elements,
      enterpriseStatus(),
      getRuntimeModelEntries(),
    ]).includes("personal-test-token"),
  );
  await callLLM({ prompt: "synthetic", apiKey: "ignored" });
  assert.equal(auth(), "Bearer personal-test-token");
  assert.equal(requests.at(-1)?.url, apiBase + "/chat/completions");
  input.value = "replacement";
  await apply.onclick!({} as MouseEvent);
  assert.equal(auth(), "Bearer replacement");
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  assert.equal(auth(), "Bearer replacement");
  await callLLM({ prompt: "synthetic" });
  assert.equal(auth(), "Bearer replacement");
  await clear.onclick!({} as MouseEvent);
  assert.equal(auth(), null);

  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  assert.equal(auth(), null);
});

test("a policy key cannot be shown, replaced or cleared through user settings", async (t) => {
  const { elements, unload } = await openSettings();
  t.after(unload);
  const input = elements["llmforzotero-managed-key"] as HTMLInputElement;
  assert.equal(input.disabled, true);
  assert.equal(input.value, "");

  await assert.rejects(setEnterpriseUserKey("other"), /policy/);
  await assert.rejects(setEnterpriseUserKey(null), /policy/);
  await refreshManagedModelEntries();
  assert.equal(
    new Headers(requests[0].init.headers).get("Authorization"),
    "Bearer " + policy.apiKey,
  );
});

test("saved credentials are scoped to the endpoint and yield to policy", async () => {
  source = JSON.stringify({ ...policy, apiKey: "" });
  await initializeEnterprisePolicy();
  await setEnterpriseUserKey("personal");
  for (const [base, key, expected] of [
    [apiBase + "/second", "", null],
    [apiBase, policy.apiKey, "Bearer test-managed"],
    [apiBase, "", "Bearer personal"],
  ]) {
    source = JSON.stringify({ ...policy, apiBase: base, apiKey: key });
    await initializeEnterprisePolicy();
    await refreshManagedModelEntries();
    assert.equal(
      new Headers(requests.at(-1)?.init.headers).get("Authorization"),
      expected,
    );
  }
});
test("storage failures preserve the old key and block requests until recovery", async () => {
  source = JSON.stringify({ ...policy, apiKey: "" });
  await initializeEnterprisePolicy();
  await setEnterpriseUserKey("original");
  Object.assign(Zotero.OSKeyStore, {
    encrypt: async () => {
      throw new Error("private");
    },
  });
  await assert.rejects(setEnterpriseUserKey("replacement"), /Could not update/);
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  assert.equal(
    new Headers(requests[0].init.headers).get("Authorization"),
    "Bearer original",
  );
  Object.assign(Zotero.OSKeyStore, {
    decrypt: async () => {
      throw new Error("private");
    },
  });
  await initializeEnterprisePolicy();
  await refreshManagedModelEntries();
  assert.equal(requests.length, 1);
  await setEnterpriseUserKey(null);
  await refreshManagedModelEntries();
  assert.equal(requests.length, 2);
});

test("fixed build validates the API base and model at build time", async () => {
  const { fixedEnterpriseProvider } =
    await import("../src/utils/enterpriseConfig");
  const model = "org/local:7b";
  assert.deepEqual(
    fixedEnterpriseProvider("http://127.0.0.1:8000/v1/", model),
    {
      apiBase: "http://127.0.0.1:8000/v1",
      model,
    },
  );
  for (const bad of [
    undefined,
    "",
    "http://insecure.example/v1",
    apiBase + "?key=secret",
    apiBase + "/chat/completions",
    apiBase + "/models",
    "https://key@llm.test/v1",
  ]) {
    assert.throws(() => fixedEnterpriseProvider(bad, model), /LLM_API_BASE/);
  }
  for (const bad of [undefined, "", " ", " padded", "bad\nid"]) {
    assert.throws(() => fixedEnterpriseProvider(apiBase, bad), /LLM_MODEL_ID/);
  }
});

test("fixed enterprise uses only the embedded route and model, with personal key storage", async (t) => {
  const model = "org/fixed:7b";
  const fixed = { apiBase, model };
  let fileReads = 0;
  Object.assign(globalThis, {
    __fixedEnterpriseProvider__: fixed,
    IOUtils: {
      readUTF8: async () => {
        fileReads++;
        return JSON.stringify({
          ...policy,
          apiBase: "https://other.example.test/v1",
        });
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__fixedEnterpriseProvider__");
  });
  const getPref = Zotero.Prefs.get;
  Zotero.Prefs.get = (name: string) =>
    name.endsWith(".enterpriseManualModel")
      ? JSON.stringify({ apiBase, model: "old" })
      : getPref(name);
  await initializeEnterprisePolicy();
  assert.equal(isEnterpriseMode(), true);
  assert.equal(isRuntimeConversationSystemEnabled("codex"), false);
  assert.throws(() => setEnterpriseManualModel("other"), /fixed/);
  assert.throws(() => setEnterpriseManualModel(null), /fixed/);
  const { elements, unload } = await openSettings();
  t.after(unload);
  assert.equal(elements["llmforzotero-managed-model-controls"].hidden, true);
  assert.equal(elements["llmforzotero-managed-model"].disabled, true);
  assert.equal(elements["llmforzotero-managed-refresh"].disabled, true);
  assert.equal(elements["llmforzotero-managed-key"].disabled, false);
  assert.match(
    elements["llmforzotero-managed-status"].textContent,
    /org\/fixed:7b/,
  );
  await refreshManagedModelEntries();
  assert.deepEqual(
    getRuntimeModelEntries().map((entry) => entry.model),
    [model],
  );
  assert.equal(requests.length, 0);
  await callLLM({ prompt: "synthetic", apiKey: "ignored" });
  assert.equal(
    new Headers(requests[0].init.headers).has("authorization"),
    false,
  );
  await setEnterpriseUserKey("personal");
  await initializeEnterprisePolicy();
  await callLLMStream({ prompt: "synthetic" }, () => {});
  assert.equal(
    new Headers(requests[1].init.headers).get("authorization"),
    "Bearer personal",
  );
  await setEnterpriseUserKey(null);
  await callLLM({ prompt: "synthetic" });
  assert.equal(
    new Headers(requests[2].init.headers).has("authorization"),
    false,
  );
  await assert.rejects(
    callLLM({ prompt: "synthetic", model: "old" }),
    /blocked/,
  );
  await assert.rejects(
    callLLM({ prompt: "synthetic", apiBase: "https://other.example.test/v1" }),
    /blocked/,
  );
  await assert.rejects(
    sendProviderRequest({
      url: apiBase + "/chat/completions",
      init: {
        method: "POST",
        body: JSON.stringify({ model: "old", messages: [] }),
      },
      fetchFn: mockFetch as typeof fetch,
      scope: { operationId: "test" },
    }),
  );
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.url, apiBase + "/chat/completions");
    assert.equal(JSON.parse(String(request.init.body)).model, model);
    assert.equal(request.init.redirect, "error");
  }
  assert.equal(fileReads, 0);
});

test("invalid embedded settings block requests even with a valid policy file", async (t) => {
  Object.assign(globalThis, {
    __fixedEnterpriseProvider__: { apiBase, model: "" },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__fixedEnterpriseProvider__");
  });
  await initializeEnterprisePolicy();
  assert.equal(enterpriseStatus().kind, "blocked");
  await refreshManagedModelEntries();
  await assert.rejects(callLLM({ prompt: "synthetic" }));
  assert.equal(requests.length, 0);
});
