import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import * as machine from "./room.js";
import {roomSelfTest} from "./probe.js";

it.each([false,true])("only retries a timeout before the guest starts (ready %s)",async guestReady=>{
  const scratch=mkdtempSync(join(tmpdir(),"cold-probe-"));
  const open=vi.spyOn(machine,"openRoom").mockImplementation(async (_host,_assets,dir)=>({dir} as machine.Room));
  vi.spyOn(machine,"closeRoom").mockResolvedValue(undefined);
  const run=vi.spyOn(machine,"runInRoom").mockResolvedValue({...machine.notRun(""),failure:null,timedOut:true,guestReady});
  try {
    const report=await roomSelfTest({kind:"kvm"} as never,{} as never,scratch);
    expect(report.ok).toBe(false);
    const count=guestReady ? 1 : 2;
    expect(run).toHaveBeenCalledTimes(count);
    expect(new Set(open.mock.calls.map(call=>call[2])).size).toBe(count);
    expect(report.failure).toMatch(/start|time/i);
  } finally {vi.restoreAllMocks();rmSync(scratch,{recursive:true,force:true});}
});
