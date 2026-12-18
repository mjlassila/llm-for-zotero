import { BasicTool } from "zotero-plugin-toolkit";
import Addon from "./addon";
import { config } from "../package.json";

const basicTool = new BasicTool();

// Each bootstrap startup creates a new script context. Two XPIs can have
// the same version but different policy requirements, and a previous
// instance may still be shutting down with its startup lifecycle cancelled.
_globalThis.addon = new Addon();
defineGlobal("ztoolkit", () => _globalThis.addon.data.ztoolkit);
// @ts-expect-error - Plugin instance is not typed
Zotero[config.addonInstance] = addon;

function defineGlobal(name: Parameters<BasicTool["getGlobal"]>[0]): void;
function defineGlobal(name: string, getter: () => any): void;
function defineGlobal(name: string, getter?: () => any) {
  Object.defineProperty(_globalThis, name, {
    get() {
      return getter ? getter() : basicTool.getGlobal(name);
    },
  });
}
