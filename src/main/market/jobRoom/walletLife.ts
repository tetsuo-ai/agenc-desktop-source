import { Socket } from "node:net";

// FD 3 is held by the wallet that spawned this host executor. It never enters the VM.
export function walletLife(pid: string | undefined) {
  if (!pid || !/^[1-9][0-9]*$/.test(pid) || Number(pid) !== process.ppid)
    throw new Error("This job has no live wallet.");
  const pipe = new Socket({ fd: 3, readable: true, writable: false });
  const stop = new AbortController();
  const close = () => {
    stop.abort();
    pipe.destroy();
  };
  pipe.once("end", close).once("error", close).once("close", close);
  pipe.resume();
  return {
    signal: stop.signal,
    close,
    current: () =>
      process.ppid === Number(pid) && !pipe.destroyed && !stop.signal.aborted,
  };
}
