/**
 * The room's kernel command line, the same on both kinds of host but for its
 * console. A module of its own, with no imports, because `room.ts` and
 * `vz.ts` import each other and `vz.ts` reads this as it loads.
 */

/**
 * Kernel settings on the room's command line, set before the first program
 * starts: no user namespaces (so no command can become root of one), kernel
 * addresses and the kernel's log hidden from the job, and no BPF programs
 * from anyone but root. The machine is not a wall by design; these take away
 * cheap footholds inside it, and the system files stay as they are.
 */
export const GUEST_HARDENING = Object.freeze([
  "sysctl.user.max_user_namespaces=0",
  "sysctl.kernel.kptr_restrict=2",
  "sysctl.kernel.dmesg_restrict=1",
  "sysctl.kernel.unprivileged_bpf_disabled=1",
]);

/** A room's kernel command line, on `console` (the first serial line on Linux, the first console on a Mac). */
export function kernelCommandLine(console: "ttyS0" | "hvc0", modelChannel = false): string {
  return [
    `console=${console}`,
    `root=/dev/vda ro rootfstype=squashfs init=${modelChannel ? "/agent/init" : "/job-init"} quiet loglevel=3 panic=-1`,
    ...GUEST_HARDENING,
  ].join(" ");
}
