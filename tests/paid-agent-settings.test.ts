import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { PaidAgentRow } from "../src/renderer/src/components/market/PaidAgentRow.js";
import { paidJobsOff } from "../src/shared/paidAgent.js";
import { paidAgentStore, paidRoomScope } from "../src/main/market/paidAgent.js";
import { MarketHost } from "../src/main/market/marketHost.js";
import { codexLogin } from "../src/main/market/hostLogin/codex.js";
import { claudeLogin } from "../src/main/market/hostLogin/claude.js";
import { paidLoginSelection } from "../src/main/market/hostLogin/selection.js";
import { serveJobKeys } from "../src/main/market/jobKeys.js";
import { checkRoomProvider, readJobKeys } from "../src/main/market/jobRoom/jobKeysClient.js";
import { verifyRoomProvider } from "../src/main/market/verifyRoomProvider.js";
import { roomLaunch } from "./fixtures/roomLaunch.js";
import { planRoute } from "./fixtures/codex-room/provider.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.unstubAllGlobals(); });
type State = ComponentProps<typeof PaidAgentRow>["state"];
async function mount(state: State, api: object) {
  const dom = installMiniDom();
  Object.assign(dom.window, { agenc: api });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  const render = (s: State) => act(async () => root.render(createElement(PaidAgentRow, { state: s, onSaved: () => {} })));
  await render(state);
  return {
    render, button: (label: string) => buttonNamed(dom, label),
    choose: (id: string) => act(async () => {
      const select = container.querySelector("select")!;
      select.value = id;
      select.dispatchEvent(new MiniEvent("change"));
    }),
    click: (label: string) => act(async () => {
      const button = buttonNamed(dom, label);
      expect(button, label).toBeDefined();
      button!.dispatchEvent(new MiniEvent("click"));
    }),
  };
}

it("waits for Use after the selected Grok room finishes downloading", async () => {
  const state = (installed: boolean): State => ({ choice: "core", available: true,
    images: [{ id: "grok", group: "grok", name: "Grok", installed, bytes: 42, have: installed ? 42 : 0 }],
    profiles: [{ id: "grok", saved: true, own: "Uses your Grok Build key." }] });
  const save = vi.fn(async (_choice: string) => ({ ok: true, state: {} }));
  const row = await mount(state(false), { marketSetPaidAgent: save });
  await row.choose("grok");
  await row.render(state(true));
  expect(save).not.toHaveBeenCalled();
  await row.click("Use");
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]?.[0]).toBe("grok");
});

it.each(["codex-plan", "claude-code"] as const)("repairs the %s login through Settings before handing it to a job", async choice => {
  const folder = mkdtempSync(join(tmpdir(), "settings-"));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const config = join(folder, "config.toml");
  mkdirSync(config);
  const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const access = encode({ alg: "none" }) + "." + encode({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-fixture" } }) + ".fixture";
  writeFileSync(join(folder, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: access } }));
  const fallback = join(folder, ".claude");
  mkdirSync(fallback);
  writeFileSync(join(folder, ".claude.json"), '{"oauthAccount":{}}');
  const uuid = "d3d9b469-ac50-459c-9423-e57d06382725";
  const claudeToken = "fixture-fallback-access";
  writeFileSync(join(fallback, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: claudeToken, expiresAt: Date.now() + 3600000 } }));
  const logins = {
    codex: codexLogin({ home: () => folder, binaries: async () => [] }),
    claude: claudeLogin({ home: folder, env: {}, platform: "linux", binary: async () => null,
      fetchProfile: async () => Response.json({ account: { uuid } }) }),
  };
  const rooms = join(folder, "jobs");
  const seal = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  const store = paidAgentStore(rooms, seal, logins);
  const original = "fixture-selected-api-key";
  await store.save("codex-api", original);
  const selection = paidLoginSelection(store, logins, () => true, () => paidRoomScope(rooms));
  const state = () => ({ choice: store.choice(), available: true, codexAvailable: true, chatgptConfigured: true });
  const host = new MarketHost({ userDataPath: folder, resolveService: () => null, resolveNode: () => null,
    serviceEnv: () => ({}), unlockSecret: () => Buffer.alloc(32), onState: () => {}, onEvent: () => {}, log: () => {},
    paidAgentState: state, checkPaidLogin: selection.check, setPaidAgent: async (id, _, receipt) => {
      if (id !== choice) throw new Error("Unexpected selection.");
      await selection.use(id, receipt);
    } });
  const api = { marketSetPaidAgent: host.setPaidAgent.bind(host), marketCheckPaidLogin: host.checkPaidLogin.bind(host) };
  const row = await mount(state(), api);
  let executor: string | null = null;
  const route = planRoute({ models: [{ slug: "gpt-6-luna", visibility: "list" }] });
  const door = await serveJobKeys({ folder: rooms, lease: store.lease, sessionEnv: () => ({}), roomAgent: store.doorLogin,
    readLaunch: async () => executor ? roomLaunch(executor) : { check: true },
    verifyProvider: (id, gen, token, signal) => verifyRoomProvider(rooms, id, gen, token, signal, store.freshLogin,
      id === "codex-plan" ? route : async () => Response.json({ input_tokens: 2 })) });
  cleanup.push(() => door.close());
  async function admission() {
    executor = null;
    expect(await checkRoomProvider(rooms, store.roomLogin()!.version!)).toBeNull();
  }
  async function job(id: string) {
    executor = id;
    return (await readJobKeys(join(rooms, "seller")))?.roomAgent?.token ?? null;
  }
  await admission();
  await row.choose(choice);
  expect(row.button("Use")).toBeUndefined();
  if (paidJobsOff(choice)) {
    expect(row.button("Check again")).toBeUndefined();
    expect(store.choice()).toBe("codex-api");
    expect(await job("codex-api")).toBe(original);
    expect(await job(choice)).toBeNull();
    return;
  }
  if (choice === "codex-plan") {
    rmSync(config, { recursive: true });
    writeFileSync(config, 'cli_auth_credentials_store = "file"');
  } else writeFileSync(join(fallback, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: uuid } }));
  await row.click("Check again");
  expect(await job("codex-api")).toBe(original);
  expect(await job(choice)).toBeNull();
  await row.click("Use");
  expect(store.choice()).toBe(choice);
  await admission();
  expect(await job("codex-api")).toBeNull();
  expect((await job(choice)) === (choice === "codex-plan" ? access : claudeToken)).toBe(true);
});
