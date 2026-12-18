// Use a private login realm per API base (including the path). Bind the
// encrypted payload to the same base so moving a login cannot redirect a key.
const origin = "chrome://llmforzotero";

type Login = {
  origin: string;
  httpRealm: string;
  password: string;
};
type LoginManager = {
  searchLoginsAsync(query: {
    origin: string;
    httpRealm: string;
  }): Promise<Login[]>;
  addLoginAsync(login: Login): Promise<unknown>;
  modifyLoginAsync?(old: Login, login: Login): Promise<unknown>;
  modifyLogin(old: Login, login: Login): void;
  removeLoginAsync?(login: Login): Promise<unknown>;
  removeLogin(login: Login): void;
};

function keyStore() {
  return (
    Zotero as unknown as {
      OSKeyStore: {
        encrypt(value: string): Promise<string>;
        decrypt(value: string): Promise<string>;
        isEncrypted(value: string): boolean;
      };
    }
  ).OSKeyStore;
}

async function lookup(apiBase: string) {
  const manager = (
    globalThis as unknown as { Services: { logins: LoginManager } }
  ).Services.logins;
  const httpRealm = "LLM for Zotero API key: " + apiBase;
  const entries = await manager.searchLoginsAsync({ origin, httpRealm });
  const matches = entries.filter(
    (entry) => entry.origin === origin && entry.httpRealm === httpRealm,
  );
  if (matches.length > 1) throw new Error("Ambiguous provider credentials");
  return { manager, httpRealm, login: matches[0] };
}

export async function readEnterpriseKey(apiBase: string): Promise<string> {
  const { login } = await lookup(apiBase);
  if (!login) return "";
  const store = keyStore();
  if (!store.isEncrypted(login.password)) throw new Error("Invalid credential");
  const saved = JSON.parse(await store.decrypt(login.password));
  if (
    saved.apiBase !== apiBase ||
    typeof saved.key !== "string" ||
    !/^[!-~]+$/.test(saved.key)
  )
    throw new Error("Invalid credential");
  return saved.key;
}

export async function writeEnterpriseKey(
  apiBase: string,
  key: string,
): Promise<void> {
  const { manager, httpRealm, login } = await lookup(apiBase);
  if (!key) {
    if (!login) return;
    if (manager.removeLoginAsync) await manager.removeLoginAsync(login);
    else manager.removeLogin(login);
    return;
  }
  const store = keyStore();
  const ciphertext = await store.encrypt(JSON.stringify({ apiBase, key }));
  if (!store.isEncrypted(ciphertext)) throw new Error("Encryption failed");
  const Constructor = Components.Constructor as unknown as new (
    contract: string,
    iface: unknown,
    initializer: string,
  ) => unknown;
  const LoginInfo = new Constructor(
    "@mozilla.org/login-manager/loginInfo;1",
    Components.interfaces.nsILoginInfo,
    "init",
  ) as unknown as new (
    origin: string,
    form: null,
    realm: string,
    username: string,
    password: string,
    usernameField: string,
    passwordField: string,
  ) => Login;
  const next = new LoginInfo(
    origin,
    null,
    httpRealm,
    "API Key",
    ciphertext,
    "",
    "",
  );
  if (!login) await manager.addLoginAsync(next);
  else if (manager.modifyLoginAsync)
    await manager.modifyLoginAsync(login, next);
  else manager.modifyLogin(login, next);
}
