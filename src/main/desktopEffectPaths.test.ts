import { desktopReadResult } from "./desktopReadResult.js";
import { expect, it, vi } from "vitest";
import { desktopUiResult, navigationFailure, terminalFailure } from "./desktopTools.js";
import { BrowserCompletedActionError } from "./navigationError.js";
import { DesktopUiPreDispatchError } from "../shared/desktopControl.js";
import { TerminalPreDispatchError } from "./terminalError.js";
import { routineFailure } from "./desktopRoutineTools.js";
const extra = {signal:new AbortController().signal,_meta:{'agenccode/toolUseId':'call-7'}};
const owner = {sessionId:'s',windowId:1,cwd:'/tmp'};
it.each(['desktop_settings_update','desktop_settings_open','desktop_session_open','desktop_session_update','desktop_project_select'])('receipts only explicit UI refusals for %s',async name=>{
  const control:any = {ui:vi.fn().mockRejectedValue(new DesktopUiPreDispatchError('unknown session'))};
  expect(await desktopUiResult(control,owner,{},name,extra)).toMatchObject({isError:true,_meta:{'agenc.desktopControl.effect':{toolUseId:'call-7',toolName:name,disposition:'confirmed_no_effect'}}});
  control.ui.mockRejectedValue(new Error('IPC outcome unknown'));
  await expect(desktopUiResult(control,owner,{},name,extra)).rejects.toThrow('unknown');
});
it.each(['browser_navigate','browser_open_tab'])('acknowledges completed action with failed observation for %s',name=>{
  expect(navigationFailure(new BrowserCompletedActionError('The navigation completed. Snapshot failed.'),name,extra._meta)).toMatchObject({isError:true,_meta:{'agenc.desktopControl.effect':{toolName:name,disposition:'confirmed_committed'}}});
});
it.each(['terminal_open','terminal_close','terminal_type','terminal_run'])('receipts explicit terminal refusals for %s',name=>{
  expect(terminalFailure(new TerminalPreDispatchError('not owned'),name,extra._meta)).toMatchObject({_meta:{'agenc.desktopControl.effect':{toolName:name,disposition:'confirmed_no_effect'}}});
  expect(()=>terminalFailure(new Error('PTY lost'),name,extra._meta)).toThrow('PTY lost');
});
it('acknowledges routines pane validation refusal without reclassifying renderer crashes',()=>{
  expect(routineFailure(new DesktopUiPreDispatchError('not owned'),'desktop_routines_open',extra._meta)).toMatchObject({_meta:{'agenc.desktopControl.effect':{toolName:'desktop_routines_open',disposition:'confirmed_no_effect'}}});
  expect(()=>routineFailure(new Error('renderer crashed'),'desktop_routines_open',extra._meta)).toThrow('renderer crashed');
});

it.each(['browser_tabs','browser_snapshot','browser_read_text','browser_screenshot','browser_wait_for','browser_downloads','browser_console','terminal_list','terminal_read','desktop_state','desktop_window_state','desktop_routine_list','desktop_routine_get','desktop_routine_runs'])('records a failed read as no mutation for %s', async name => {
  expect(await desktopReadResult(name,extra._meta,()=>{throw new Error('observation unavailable')})).toMatchObject({isError:true,_meta:{'agenc.desktopControl.effect':{toolUseId:'call-7',toolName:name,disposition:'confirmed_no_effect'}}});
});
