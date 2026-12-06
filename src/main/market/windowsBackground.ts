import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { win32 } from "node:path";
import type {
  BackgroundServiceManager,
  BackgroundSpec,
} from "./marketBackground.js";

const execute = promisify(execFile);
const encoded = (script: string) =>
  Buffer.from(script, "utf16le").toString("base64");

/** Demand-start, interactive-user Task Scheduler job. Only paths and plain settings enter its definition. */
export function windowsBackground(shell: string): BackgroundServiceManager {
  async function run(
    spec: BackgroundSpec,
    action: "start" | "stop" | "status",
  ) {
    if (!/^ai\.tetsuo\.agenc-market\.[a-f0-9]{16}$/.test(spec.name))
      throw new Error("Invalid wallet task name.");
    if (!spec.command.length || !win32.isAbsolute(spec.command[0]!))
      throw new Error("Invalid wallet service runtime.");
    const launch = Buffer.from(
      JSON.stringify({ command: spec.command, env: spec.env }),
      "utf8",
    ).toString("base64");
    const program = encoded(`$ErrorActionPreference='Stop'
$d=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${launch}')))
foreach($item in $d.env.PSObject.Properties){[Environment]::SetEnvironmentVariable($item.Name,$item.Value,'Process')}
$argv=@($d.command)
$exe=$argv[0]
$rest=@($argv[1..($argv.Length-1)])
& $exe @rest
exit $LASTEXITCODE`);
    const name = spec.name;
    // Query through COM so access denied or service failure never looks like a stopped wallet.
    const script = `$ErrorActionPreference='Stop'
$service=New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder=$service.GetFolder('\\')
$name='${name}'
$task=$null
try{$task=$folder.GetTask($name)}catch{if($_.Exception.HResult -ne -2147024894){throw}}
${
  action === "status"
    ? "if($task -and $task.State -in 2,4){'running'}else{'stopped'}"
    : action === "stop"
      ? "if($task){$task.Stop(0);$folder.DeleteTask($name,0)}"
      : `if($task -and $task.State -in 2,4){exit 0}
$d=$service.NewTask(0)
$d.RegistrationInfo.Description='AgenC wallet for this signed-in user'
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$d.Principal.UserId=$user
$d.Principal.LogonType=3
$d.Principal.RunLevel=0
$d.Settings.ExecutionTimeLimit='PT0S'
$d.Settings.DisallowStartIfOnBatteries=$false
$d.Settings.StopIfGoingOnBatteries=$false
$d.Settings.MultipleInstances=2
$a=$d.Actions.Create(0)
$a.Path=[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
$a.Arguments='-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${program}'
$task=$folder.RegisterTaskDefinition($name,$d,6,$user,$null,3,$null)
$null=$task.Run($null)`
}`;
    const { stdout } = await execute(
      shell,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded(script)],
      { windowsHide: true, timeout: 20_000 },
    );
    return stdout.trim();
  }
  return {
    kind: "task-scheduler",
    async running(spec) {
      return (await run(spec, "status")) === "running";
    },
    async start(spec) {
      await run(spec, "start");
    },
    async stop(spec) {
      await run(spec, "stop");
    },
  };
}
