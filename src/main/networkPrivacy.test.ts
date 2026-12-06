import { describe, expect, it, vi } from "vitest";

import { configureSystemHostResolver } from "./hostResolver.js";
import { configureNetworkPrivacyBeforeReady } from "./networkPrivacy.js";

describe("system host resolver", () => {
  it("disables Chromium's built-in resolver once on macOS", () => {
    const app = { configureHostResolver: vi.fn() };

    configureSystemHostResolver(app, "darwin");

    expect(app.configureHostResolver).toHaveBeenCalledExactlyOnceWith({
      enableBuiltInResolver: false,
    });
  });

  it.each(["linux", "win32", "freebsd"] as const)(
    "preserves Electron's resolver settings on %s",
    (platform) => {
      const app = { configureHostResolver: vi.fn() };

      configureSystemHostResolver(app, platform);

      expect(app.configureHostResolver).not.toHaveBeenCalled();
    },
  );
});

describe("network privacy before ready", () => {
  function fakeApp(disabledFeatures = "") {
    const listeners: Parameters<Parameters<typeof configureNetworkPrivacyBeforeReady>[0]["on"]>[1][] = [];
    return {
      commandLine: {
        getSwitchValue: vi.fn(() => disabledFeatures),
        appendSwitch: vi.fn(),
      },
      on: vi.fn((_event: "web-contents-created", listener: typeof listeners[number]) => {
        listeners.push(listener);
      }),
      createContents() {
        const contents = { setWebRTCIPHandlingPolicy: vi.fn() };
        for (const listener of listeners) listener({}, contents);
        return contents;
      },
    };
  }

  it("protects every future web contents before disabling mDNS on macOS", () => {
    const app = fakeApp();
    configureNetworkPrivacyBeforeReady(app, "darwin");

    expect(app.on).toHaveBeenCalledExactlyOnceWith("web-contents-created", expect.any(Function));
    expect(app.commandLine.getSwitchValue).toHaveBeenCalledWith("disable-features");
    expect(app.commandLine.appendSwitch).toHaveBeenCalledExactlyOnceWith(
      "disable-features", "AsyncDns,WebRtcHideLocalIpsWithMdns",
    );
    expect(app.on.mock.invocationCallOrder[0]).toBeLessThan(app.commandLine.appendSwitch.mock.invocationCallOrder[0]!);
    // Separate contents stand in for the shell, remote window, user tab and
    // agent tab. The callback must protect late-created contents as well.
    for (let index = 0; index < 4; index++) {
      expect(app.createContents().setWebRTCIPHandlingPolicy).toHaveBeenCalledExactlyOnceWith(
        "default_public_interface_only",
      );
    }
  });

  it.each([
    ["ExistingFeature", "ExistingFeature,AsyncDns,WebRtcHideLocalIpsWithMdns"],
    ["ExistingFeature,WebRtcHideLocalIpsWithMdns", "ExistingFeature,WebRtcHideLocalIpsWithMdns,AsyncDns"],
    ["AsyncDns,ExistingFeature", "AsyncDns,ExistingFeature,WebRtcHideLocalIpsWithMdns"],
    ["AsyncDns,WebRtcHideLocalIpsWithMdns", "AsyncDns,WebRtcHideLocalIpsWithMdns"],
    ["ExistingFeature,,AsyncDns,ExistingFeature,WebRtcHideLocalIpsWithMdns,AsyncDns,",
      "ExistingFeature,AsyncDns,WebRtcHideLocalIpsWithMdns"],
    ["OtherFeature<Study,ParamFeature:mode/value", "OtherFeature<Study,ParamFeature:mode/value,AsyncDns,WebRtcHideLocalIpsWithMdns"],
  ])("preserves disabled features without duplicates: %s", (existing, expected) => {
    const app = fakeApp(existing);
    configureNetworkPrivacyBeforeReady(app, "darwin");
    expect(app.commandLine.appendSwitch).toHaveBeenCalledExactlyOnceWith("disable-features", expected);
  });

  it.each(["linux", "win32", "freebsd"] as const)("leaves WebRTC unchanged on %s", platform => {
    const app = fakeApp();
    configureNetworkPrivacyBeforeReady(app, platform);
    expect(app.on).not.toHaveBeenCalled();
    expect(app.commandLine.getSwitchValue).not.toHaveBeenCalled();
    expect(app.commandLine.appendSwitch).not.toHaveBeenCalled();
    expect(app.createContents().setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
  });
});
