# Lock LLM for Zotero to one OpenAI-compatible provider

Use **Enterprise Fixed** to lock both the API base and model at build time.
Use the **policy-required build** for an administrator-managed policy file
with user-selectable models. The service must enforce model access in both cases. This follows the system policy approach in
[OpenChamber Enterprise mode](https://github.com/openchamber/openchamber/blob/main/packages/docs/content/docs/security.mdx#enterprise-mode).

## Enterprise Fixed

On a trusted build machine, replace both example values with the approved
OpenAI-compatible API base and exact model ID. Run from the repository root.

```sh
npm ci
LLM_API_BASE='http://127.0.0.1:8000/v1' \
LLM_MODEL_ID='org/model:7b' \
npm run build:enterprise-fixed
```

Install `.scaffold/build/llm-for-zotero-enterprise-fixed.xpi` in Zotero.
The build requires both values. Use HTTPS for network services. HTTP is
allowed only on loopback. Omit `/chat/completions`, `/models`, query strings
and credentials. The URL and model ID are visible to anyone with the XPI.

The fixed build ignores all `policy.json` files, including their keys, and
any previously saved model. Settings displays the URL and model read-only.
Users can save or clear a personal API key as described below. An existing
personal key for the same API base is reused. No API key is embedded.

The plugin skips discovery and sends chat requests only to the embedded
base with the fixed model. A failure cannot switch models or providers.
To change either value, rebuild and redeploy. The XPI shares the plugin ID
with other builds and replaces them on installation. It uses the managed
update URL and requires administrator-distributed updates. Keep a copy of
the XPI before the next build clears the output directory.

## Install the policy-required build

1. On a trusted build machine, use Node 24 and run the following in the repository root.
   The environment variable applies **at build time**. It cannot change a running plugin.

   ```sh
   npm ci
   npm run test:enterprise
   LLM_FOR_ZOTERO_REQUIRE_POLICY=1 npm run build
   ```

   On PowerShell set `$env:LLM_FOR_ZOTERO_REQUIRE_POLICY = "1"` before
   `npm run build`. The output is `.scaffold/build/llm-for-zotero.xpi`.
   Every build replaces that output. Keep the approved package separately.
   Zotero requires a nonempty update URL. Development and policy-required
   packages use the reserved host `updates.invalid` instead of a public feed.
   Automatic update checks may report a connection error. Distribute
   updates through your own software management system. Restrict changes to the
   installed plugin, profile and extension inventory.

2. Create the directory and UTF-8 JSON file below as an administrator. Give Zotero's
   users read access. Only administrators should be able to create, replace, rename,
   remove or modify the file or its parent directories. On Windows explicitly secure
   the directory ACL before deploying the file.

   | Operating system | Policy path                                             |
   | ---------------- | ------------------------------------------------------- |
   | Linux            | `/etc/llm-for-zotero/policy.json`                       |
   | macOS            | `/Library/Application Support/LLMForZotero/policy.json` |
   | Windows          | `C:\ProgramData\LLMForZotero\policy.json`               |

   Example for a service listening on this computer (replace the URL with your approved API base):

   ```json
   {
     "enterpriseMode": true,
     "organization": "Research IT",
     "apiBase": "http://127.0.0.1:8000/v1"
   }
   ```

   Use the full base including any API prefix, for example
   `https://inference.research.example/team/v1`. The plugin appends
   `/models` and `/chat/completions`. Do not include an operation, user info,
   query string, fragment, encoded path or relative segment. HTTPS is required
   except for explicit loopback service addresses (`127.0.0.1`, `[::1]`, `localhost`).
   Secure local listeners against impersonation. Prefer authenticated HTTPS even on
   the same machine. The administrator is responsible for approving the server,
   DNS, proxy, TLS trust and all upstream inference routes.

   `organization` is optional and appears in Settings. For bearer authentication
   the optional `apiKey` field takes the token without the Bearer prefix.
   **Users can read this file.** Prefer a per-device gateway and avoid shared
   secrets. A nonempty policy key takes precedence and disables user entry. Stored
   provider keys and user-supplied headers are ignored.

3. Install the XPI in Zotero, restart Zotero and open **Settings → llm-for-zotero**.
   Verify the organization and endpoint. Select a discovered model in chat or
   enter the exact **Model ID** (for example `org/model:7b`) and click **Use this model**.
   Send a synthetic prompt to verify that the service accepts the ID.

## User API keys

In Enterprise Fixed, or if the policy omits `apiKey` or leaves it empty, users can enter a personal token
in **Settings → llm-for-zotero → API key**. Check the displayed endpoint,
paste the token without the Bearer prefix and click **Save API key**.
The field goes blank. Model discovery retries unless a manual model is selected.

Zotero encrypts the key using its OS key store and saves it in the profile's
login manager for this exact API base, including its path. It survives restarts
until you replace it or click **Clear key**. An administrator-supplied key
takes precedence without deleting the personal key. The plugin never writes
personal keys to preferences or sync.

If the saved key cannot be read, requests stop. Unlock credential storage
and restart Zotero, or replace or clear the key. With neither key present,
requests omit Authorization.

## Manual model selection for file-based policies

Automatic discovery runs by default. You can enter a model ID even if the
first discovery request fails. The plugin saves the ID locally for the approved
API base and uses it immediately as the sole model. Later startups skip
`GET /models`. To change IDs, edit the field and save again. To clear the
override, click **Use automatic discovery**. This resumes catalog requests.
The plugin sends the ID as the JSON `model` field. Only the policy controls
the service URL.

## Development build

For local testing, put the same JSON policy in
`~/Library/LLMForZotero/policy.json`. Zotero resolves `~` as the home of the
user running Zotero. Development mode uses this path exclusively, including
when you run `npm start`. Restart Zotero after installing or changing the policy.

After `npm ci`, build an installable development package with:

```sh
npm run build:dev
```

To test the required-policy behavior, use
`LLM_FOR_ZOTERO_REQUIRE_POLICY=1 npm run build:dev` instead. Both commands
write `.scaffold/build/llm-for-zotero-dev.xpi`. Without the flag, a missing
development policy starts the plugin in unmanaged mode. An invalid policy
or an unresolved home directory blocks provider requests.

**For development only.** Use a separate Zotero test profile. The development
XPI has the same plugin ID as production, allows a user-editable policy and
includes debugging and test functionality. Production builds ignore the
home-directory policy and use the machine paths above.

## Enforcement and failure behavior

- The policy-required build blocks all provider requests if the file is absent.
  The standard build retains ordinary user-configured behavior **only if the
  file is absent at startup**. Either build locks on an unreadable or malformed
  policy, including one missing `enterpriseMode: true` or a valid `apiBase`.
  On unmanaged machines install the standard build without a policy.
- Restart Zotero after installing or changing a file-based policy. These builds reread
  the policy before dispatch. A changed endpoint or key, deletion or a read
  failure blocks new requests until restart. This does not recall in-flight data.
- The server must support `POST /chat/completions` including streaming.
  Automatic discovery also needs `GET /models` returning
  `{"data":[{"id":"model-a"},{"id":"model-b"}]}`. A failed or empty refresh
  clears the discovered list. Manual IDs need no catalog entry. Enforce model
  permissions at the service, including for IDs omitted from the catalog.
- Both chat modes use the exact approved endpoint. Redirects, alternate routes,
  independent diagnostic probes and fallback providers are blocked. Existing
  same-provider payload retries may still occur. Settings cannot add or edit
  providers. Existing personal settings remain on disk.
- Managed mode uses direct chat. It disables external assistant runtimes
  (Codex, Claude Code, Antigravity and WebChat), agent turns, MCP registration,
  provider file uploads, MinerU, external search, automatic titles and the
  plugin's multi-computer sync startup. The managed Settings pane replaces the
  normal configuration tabs.

## Validate your deployment

Use a synthetic library. Check the gateway request log and independent network
monitoring while changing models, restarting, retrying and refreshing. Verify
that a pre-existing cloud profile cannot select another provider. Test a malformed
policy, missing policy, unavailable server, retired model and redirect on a
staging device. Expect no unapproved inference traffic, even on failure.

This is an LLM provider restriction. Chat can still include sensitive context.
It does not erase historical data or control Zotero's own synchronization,
links, rendered resources, other extensions, clipboard, or the server's logging,
retention and routing. Apply independent endpoint and gateway egress controls.
Anyone able to replace privileged plugin code can remove plugin-level checks.
