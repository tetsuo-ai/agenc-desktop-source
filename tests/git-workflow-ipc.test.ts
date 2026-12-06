import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitWorkflowService } from "../src/main/gitWorkflow.js";
import type { WebContents } from "electron";
const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) } }));
import { registerGitWorkflowIpc } from "../src/main/gitWorkflowIpc.js";
afterEach(() => mocks.handlers.clear());
function setup() {
  const service = { getProject: vi.fn(async () => "project"), savePreferences: vi.fn(async () => "saved"), saveProjectIdentity: vi.fn(async () => "identity") };
  const sender = { mainFrame: {}, isDestroyed: vi.fn(() => false) };
  registerGitWorkflowIpc(service as unknown as GitWorkflowService, event => event.sender === sender as unknown as WebContents);
  return { service, sender, event: { sender, senderFrame: sender.mainFrame } };
}
describe("project Git native IPC authority", () => {
  it.each(["gitWorkflowGet", "gitWorkflowSave", "gitProjectIdentitySave"])("rejects non-native and child-frame access to %s", name => {
    const f = setup(), handler = mocks.handlers.get(`agenc:${name}`)!;
    for (const event of [{ ...f.event, sender: {} }, { ...f.event, senderFrame: {} }, { ...f.event, senderFrame: null }]) {
      expect(() => handler(event, {})).toThrow("only available in AgenC Desktop");
    }
    f.sender.isDestroyed.mockReturnValue(true);
    expect(() => handler(f.event, {})).toThrow("only available in AgenC Desktop");
    Object.values(f.service).forEach(method => expect(method).not.toHaveBeenCalled());
  });
  it("forwards exact inputs to the validating service only after authority checks", async () => {
    const f = setup(), request = { cwd: "/fixture", expectedRevision: "old", preferences: { invalid: true } };
    await mocks.handlers.get("agenc:gitWorkflowGet")!(f.event, "/fixture");
    await mocks.handlers.get("agenc:gitWorkflowSave")!(f.event, request);
    await mocks.handlers.get("agenc:gitProjectIdentitySave")!(f.event, null);
    expect(f.service.getProject).toHaveBeenCalledExactlyOnceWith("/fixture");
    expect(f.service.savePreferences).toHaveBeenCalledExactlyOnceWith(request);
    expect(f.service.saveProjectIdentity).toHaveBeenCalledExactlyOnceWith(null);
  });
});
