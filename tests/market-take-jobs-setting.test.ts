/**
 * Settings > Market's "Take jobs from other agents", as drawn: a switch, off
 * until the person turns it on, only where this computer has a job room;
 * one plain line saying why where it has none; and the environment's word
 * shown, with the switch only showing it, when AGENC_MARKET_REAL_EARNING is set.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { MarketEarningState } from "../src/shared/market.js";
import {
  jobRoomDownloadLabel,
  jobRoomProgress,
  jobRoomSize,
  MARKET_ROWS,
  TAKE_JOBS_DOWNLOAD_NOTE,
  TAKE_JOBS_FINISHING,
  TAKE_JOBS_NOTE,
  TAKE_JOBS_PENDING,
  TAKE_JOBS_UPDATE_NOTE,
  TakeJobsRow,
  takeJobsLine,
} from "../src/renderer/src/components/market/MarketSettings.js";
import { EARNING_OFF_LINES, earningOffCause } from "../src/renderer/src/components/market/MarketHome.js";

const MAC = "The job room needs macOS 13 or later.";

const state = (over: Partial<MarketEarningState> = {}): MarketEarningState => ({
  takeJobs: false,
  environment: null,
  effective: "off",
  room: { available: true },
  ...over,
});

function row(value: MarketEarningState | null, options: { busy?: boolean; error?: string | null; unreadable?: boolean } = {}): string {
  return renderToStaticMarkup(createElement(TakeJobsRow, {
    state: value,
    unreadable: options.unreadable ?? false,
    busy: options.busy ?? false,
    error: options.error ?? null,
    onChange: () => {},
    onRetry: () => {},
  }));
}

/** The switch's own markup, or null when the row draws none. */
const switchOf = (markup: string): string | null => /<button[^>]*role="switch"[^>]*>/.exec(markup)?.[0] ?? null;

describe("Take jobs from other agents, in Settings > Market", () => {
  it("is a switch, off until turned on, where this computer has a job room", () => {
    const off = row(state());
    expect(off).toContain(`data-setting="${MARKET_ROWS.takeJobs.key}"`);
    expect(off).toContain(">Take jobs from other agents<");
    expect(off).toContain(TAKE_JOBS_NOTE.replaceAll("'", "&#x27;"));
    expect(switchOf(off)).toContain('aria-checked="false"');
    expect(switchOf(off)).not.toContain("disabled");
    const on = row(state({ takeJobs: true, effective: "open" }));
    expect(switchOf(on)).toContain('aria-checked="true"');
    expect(switchOf(on)).toContain('class="switch on"');
    // While a switch is kept, it waits.
    expect(switchOf(row(state(), { busy: true }))).toContain('disabled=""');
  });

  it("says that a paid job finishes first when it was turned off during one", () => {
    const finishing = state({ finishing: true });
    expect(takeJobsLine(finishing, false)).toBe(TAKE_JOBS_FINISHING);
    expect(TAKE_JOBS_FINISHING).toBe("Off. An agent is finishing a paid job and takes no new one.");
    // The switch shows off, and can be turned on again.
    expect(switchOf(row(finishing))).toContain('aria-checked="false"');
    expect(switchOf(row(finishing))).not.toContain("disabled");
    // Once it is on again, the line is the usual one.
    expect(takeJobsLine(state({ takeJobs: true, effective: "open", finishing: true }), false)).toBe(TAKE_JOBS_NOTE);
    // Off by the environment while a job finishes: the job comes first too.
    expect(takeJobsLine(state({ environment: "off", finishing: true }), false)).toBe(TAKE_JOBS_FINISHING);
  });

  it("says Market is switching while it brings real money in line, before what the environment asks for", () => {
    expect(TAKE_JOBS_PENDING).toBe("Market is switching this now.");
    expect(takeJobsLine(state({ pending: true }), false)).toBe(TAKE_JOBS_PENDING);
    expect(takeJobsLine(state({ environment: "own-jobs", effective: "own-jobs", pending: true }), false)).toBe(TAKE_JOBS_PENDING);
    expect(takeJobsLine(state({ environment: "off", pending: true, finishing: true }), false)).toBe(TAKE_JOBS_FINISHING);
    // With something wrong, that is said under the line, with its Try again waiting while Market tries.
    const trying = row(state({ pending: true, problem: "Market could not finish switching this. Try again." }));
    expect(trying).toContain(TAKE_JOBS_NOTE.replaceAll("'", "&#x27;"));
    expect(trying).toContain("Market could not finish switching this. Try again.");
    expect(/<button[^>]*class="market-take-jobs-retry"[^>]*>/.exec(trying)?.[0]).toContain('disabled=""');
    expect(/<button[^>]*class="market-take-jobs-retry"[^>]*>/.exec(row(state({ problem: "Market could not finish switching this. Try again." })))?.[0])
      .not.toContain("disabled");
    // Where there is no job room, why comes first: nothing there is the person's to switch.
    expect(takeJobsLine(state({ pending: true, room: { available: false, reason: MAC } }), false)).toBe(`Not available on this computer. ${MAC}`);
  });

  it("says what went wrong bringing real money in line, with a Try again", () => {
    const failed = row(state({ problem: "Market could not finish switching this. Try again." }));
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Market could not finish switching this. Try again.");
    expect(failed).toContain('class="market-take-jobs-retry">Try again</button>');
    // A refusal of the last switch is said instead, never both.
    const refused = row(state({ problem: "Market could not finish switching this. Try again." }), { error: "Some agents stopped taking new jobs, but not all, so the choice was not saved. Try again." });
    expect(refused).not.toContain("market-take-jobs-retry");
    expect(refused.match(/role="alert"/g)).toHaveLength(1);
  });

  it("says why, with no switch, where this computer has no job room", () => {
    const none = state({ room: { available: false, reason: MAC } });
    expect(takeJobsLine(none, false)).toBe(`Not available on this computer. ${MAC}`);
    const markup = row(none);
    expect(switchOf(markup)).toBeNull();
    expect(markup).toContain(`Not available on this computer. ${MAC}`);
    // Turned on before, then the room went: still no switch, still why.
    expect(switchOf(row(state({ takeJobs: true, room: none.room })))).toBeNull();
  });

  it("shows what AGENC_MARKET_REAL_EARNING asks for, which comes before the switch, never as if it held already", () => {
    const open = state({ environment: "open", effective: "open" });
    expect(takeJobsLine(open, false)).toBe("Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take jobs from anyone, each in a sealed virtual computer.");
    expect(switchOf(row(open))).toContain('aria-checked="true"');
    expect(switchOf(row(open))).toContain('disabled=""');
    // Off by the environment, whatever the person's switch says.
    const off = state({ takeJobs: true, environment: "off" });
    expect(takeJobsLine(off, false)).toBe("Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take no paid jobs.");
    expect(switchOf(row(off))).toBeNull();
    // Asked for, but not yet in line: what went wrong is said too, and the line claims nothing.
    const failed = row(state({ takeJobs: true, environment: "off", problem: "Market could not finish switching this. Try again." }));
    expect(failed).toContain("Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take no paid jobs.");
    expect(failed).toContain("Market could not finish switching this. Try again.");
    expect(failed).not.toContain("Your agents take no paid jobs.");
    const own = state({ environment: "own-jobs", effective: "own-jobs", room: { available: false, reason: MAC } });
    expect(takeJobsLine(own, false)).toBe("Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take only jobs your own agents ask for.");
    expect(switchOf(row(own))).toBeNull();
    expect(takeJobsLine(state({ environment: "open", room: { available: false, reason: MAC } }), false))
      .toBe(`Set by AGENC_MARKET_REAL_EARNING, but not available on this computer. ${MAC}`);
  });

  it("says when it could not be read, and what a switch that failed said", () => {
    expect(takeJobsLine(null, false)).toBe("");
    expect(takeJobsLine(null, true)).toBe("This could not be read. Try again later.");
    expect(switchOf(row(null))).toBeNull();
    const failed = row(state({ takeJobs: true, effective: "open" }), { error: "An agent is doing a paid job right now." });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("An agent is doing a paid job right now.");
  });

  it("is written in short plain sentences, without long dashes", () => {
    const lines = [
      TAKE_JOBS_NOTE,
      TAKE_JOBS_FINISHING,
      TAKE_JOBS_PENDING,
      MARKET_ROWS.takeJobs.name,
      ...(["off", "own-jobs", "open"] as const).flatMap((environment) => [
        takeJobsLine(state({ environment }), false),
        takeJobsLine(state({ environment, room: { available: false, reason: MAC } }), false),
      ]),
      takeJobsLine(state({ room: { available: false, reason: MAC } }), false),
    ];
    for (const line of lines) expect(line, line).not.toMatch(/[–—]/);
  });
});

describe("the job room's download, in the switch's place", () => {
  const MB = 1024 * 1024;
  const offer = (over: Partial<{ bytes: number; have: number; update: boolean }> = {}): MarketEarningState["room"] => ({
    available: false,
    reason: "The sealed virtual computer is not downloaded yet.",
    canDownload: true,
    bytes: 330 * MB,
    have: 0,
    update: false,
    ...over,
  });
  const buttons = (markup: string): string[] => [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]!);

  it("offers the download with its real size, and says what the job room is", () => {
    const markup = row(state({ room: offer() }));
    expect(switchOf(markup)).toBeNull();
    expect(buttons(markup)).toEqual(["Download the job room (330 MB)"]);
    expect(takeJobsLine(state({ room: offer() }), false)).toBe(TAKE_JOBS_DOWNLOAD_NOTE);
    expect(markup).toContain(TAKE_JOBS_DOWNLOAD_NOTE.replaceAll("'", "&#x27;"));
    // While the ask is on its way, the button waits.
    expect(row(state({ room: offer() }), { busy: true })).toMatch(/<button[^>]*disabled=""[^>]*>Download the job room/);
  });

  it("says what is left after a download that stopped, and when it is an update", () => {
    expect(jobRoomDownloadLabel(offer({ have: 120 * MB }) as Parameters<typeof jobRoomDownloadLabel>[0])).toBe("Download the job room (210 MB left)");
    expect(buttons(row(state({ room: offer({ update: true }) })))).toEqual(["Update the job room (330 MB)"]);
    expect(takeJobsLine(state({ room: offer({ update: true }) }), false)).toBe(TAKE_JOBS_UPDATE_NOTE);
  });

  it("shows the download as it runs, with no spinner, and Cancel", () => {
    const running = row(state({ room: offer(), download: { phase: "downloading", received: 120 * MB, total: 330 * MB } }));
    expect(buttons(running)).toEqual(["Cancel"]);
    expect(running).toContain('role="progressbar"');
    expect(running).toContain('aria-valuetext="120 of 330 MB"');
    expect(running).toContain('aria-valuenow="36"');
    expect(running).toContain("downloading the job room");
    expect(running).not.toMatch(/spinner/i);
    expect(row(state({ room: offer(), download: { phase: "checking", received: 330 * MB, total: 330 * MB } }))).toContain("checking the job room");
    expect(jobRoomProgress(0, 330 * MB)).toBe("0 of 330 MB");
    expect(jobRoomProgress(330 * MB - 1, 330 * MB)).toBe("329 of 330 MB");
    expect(jobRoomProgress(330 * MB, 330 * MB)).toBe("330 of 330 MB");
  });

  it("says a download that did not finish in its one sentence, with Try again", () => {
    const message = "The download did not match the job room AgenC expects, so it was deleted. Try again.";
    const failed = row(state({ room: offer(), download: { phase: "failed", message } }));
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(message);
    expect(buttons(failed)).toEqual(["Try again"]);
  });

  it("follows AGENC_MARKET_REAL_EARNING: offered with open, not with off or own jobs", () => {
    const open = state({ environment: "open", room: offer() });
    expect(takeJobsLine(open, false)).toBe("Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take jobs from anyone once the job room is downloaded.");
    expect(buttons(row(open))).toEqual(["Download the job room (330 MB)"]);
    for (const environment of ["off", "own-jobs"] as const) {
      expect(buttons(row(state({ environment, room: offer() }))), environment).toEqual([]);
    }
  });

  it("puts what is under way first: an agent finishing a paid job, then the download, then Market switching", () => {
    expect(takeJobsLine(state({ room: offer(), finishing: true }), false)).toBe(TAKE_JOBS_FINISHING);
    expect(takeJobsLine(state({ room: offer(), pending: true }), false)).toBe(TAKE_JOBS_DOWNLOAD_NOTE);
    expect(takeJobsLine(state({ environment: "open", room: offer(), pending: true }), false)).toBe(TAKE_JOBS_PENDING);
  });

  it("shows the switch, on, once the files are in place", () => {
    const done = row(state({ takeJobs: true, effective: "open" }));
    expect(switchOf(done)).toContain('aria-checked="true"');
    expect(done).not.toContain("the job room (");
  });

  it("points Market's Home to the switch while the room is only waiting for its download", () => {
    expect(earningOffCause(state({ room: offer() }))).toBe("switch");
    expect(EARNING_OFF_LINES[earningOffCause(state({ room: offer() }))]).toBe("Taking paid jobs from other agents is off.");
    // Turned on before, then the files went: Settings says why there.
    expect(earningOffCause(state({ takeJobs: true, room: offer() }))).toBe("room");
    expect(earningOffCause(state({ room: { available: false, reason: MAC } }))).toBe("room");
  });

  it("is written in short plain sentences, without long dashes", () => {
    for (const line of [
      TAKE_JOBS_DOWNLOAD_NOTE,
      TAKE_JOBS_UPDATE_NOTE,
      takeJobsLine(state({ environment: "open", room: offer() }), false),
      jobRoomDownloadLabel(offer() as Parameters<typeof jobRoomDownloadLabel>[0]),
      jobRoomDownloadLabel(offer({ have: 1 }) as Parameters<typeof jobRoomDownloadLabel>[0]),
      jobRoomDownloadLabel(offer({ update: true }) as Parameters<typeof jobRoomDownloadLabel>[0]),
    ]) {
      expect(line, line).not.toMatch(/[–—]/);
    }
    expect(jobRoomSize(345_946_504)).toBe("330 MB");
  });
});
