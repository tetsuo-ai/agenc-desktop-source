import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { getConfig, validateConfiguration } = require("app-builder-lib/out/util/config/config");
const { LinuxTargetHelper } = require("app-builder-lib/out/targets/LinuxTargetHelper");
const plist = require("plist");
afterEach(() => vi.unstubAllEnvs());

it.each([false,true])("announces agenc only in installed release packages (CDP %s)", async test => {
  vi.stubEnv("AGENC_ALLOW_NON_MAIN_BUILD",test ? "1" : undefined);
  vi.stubEnv("AGENC_TEST_CDP",test ? "1" : undefined);
  const config = await getConfig(process.cwd());
  await validateConfiguration(config, {isEnabled:false});
  const schemes = (config.mac.protocols ?? []).flatMap((p:{schemes:string[]})=>p.schemes);
  expect(schemes).toEqual(["agenc"]);
  const helper = new LinuxTargetHelper({config, platformSpecificBuildOptions:config.linux,
    executableName:"agenc-desktop", fileAssociations:[], info:{metadata:{}},
    appInfo:{sanitizedProductName:"AgenC", productName:"AgenC"}});
  const deb = await helper.computeDesktopEntry({...config.linux,...config.deb});
  expect(deb.includes("MimeType=x-scheme-handler/agenc;")).toBe(!test);
  expect(deb).toMatch(test ? /^Exec=.* %U$/m : /^Exec=.* -- %U$/m);
  expect(await helper.computeDesktopEntry({...config.linux,...config.appImage},"AppRun %U")).not.toContain("x-scheme-handler/");
  const dir = mkdtempSync(join(tmpdir(),"contact-plist-"));
  try {
    const file = join(dir,"Info.plist");
    writeFileSync(file,plist.build({CFBundleURLTypes:[{CFBundleURLSchemes:schemes}],CFBundleName:"AgenC"}));
    require("../scripts/electron-builder-after-pack.cjs").contactProtocol(file,test);
    const result = plist.parse(readFileSync(file,"utf8"));
    expect(result.CFBundleURLTypes?.[0].CFBundleURLSchemes).toEqual(test ? undefined : ["agenc"]);
    expect(result.CFBundleName).toBe("AgenC");
  } finally { rmSync(dir,{recursive:true}); }
});

it("registers the installed Windows copy with a switch terminator and removes only its own command", async () => {
  const { registerContactProtocol } = await import("../src/main/contactLaunch.js");
  const set = vi.fn();
  const app = {isPackaged:true,setAsDefaultProtocolClient:set};
  registerContactProtocol(app,"linux",true);
  registerContactProtocol({...app,isPackaged:false},"win32",true);
  registerContactProtocol(app,"win32",false);
  vi.stubGlobal("__AGENC_TEST_CDP__",true);
  try { registerContactProtocol(app,"win32",true); } finally { vi.unstubAllGlobals(); }
  expect(set).not.toHaveBeenCalled();
  registerContactProtocol(app,"win32",true);
  expect(set).toHaveBeenCalledExactlyOnceWith("agenc",process.execPath,["--"]);
  const config = await getConfig(process.cwd());
  const script = readFileSync(config.nsis.include,"utf8");
  expect(script).toContain("!macro customUnInstall");
  expect(script).toMatch(/ReadRegStr .*agenc\\shell\\open\\command[^]*'"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"'[^]*\$\{If\} \$0 == \$1[^]*DeleteRegKey HKCU/);
});
