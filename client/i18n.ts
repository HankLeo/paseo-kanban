import type { AgentActivity, PullRequestState } from "../shared/model";
import type { GanttWindowId, LaneDimension } from "../shared/session-model";
import { messages } from "./messages";

type MessageKey = Parameters<typeof messages.message>[0];

/** Message keys for model enums that stay untranslated in shared/. */
export const ACTIVITY_MESSAGE_KEYS = {
  waiting: "activityWaiting",
  unread: "activityUnread",
  working: "activityWorking",
  failing: "activityFailing",
  idle: "activityIdle",
} as const satisfies Record<AgentActivity, MessageKey>;

export const LANE_DIMENSION_MESSAGE_KEYS = {
  workspace: "laneByWorkspace",
  project: "laneByProject",
  host: "laneByHost",
} as const satisfies Record<LaneDimension, MessageKey>;

export const GANTT_WINDOW_MESSAGE_KEYS = {
  "24h": "ganttWindow24h",
  "7d": "ganttWindow7d",
  "30d": "ganttWindow30d",
} as const satisfies Record<GanttWindowId, MessageKey>;

export const PULL_REQUEST_STATE_MESSAGE_KEYS = {
  open: "prStateOpen",
  merged: "prStateMerged",
  closed: "prStateClosed",
} as const satisfies Record<PullRequestState, MessageKey>;

export type RelativeTimeDescriptor =
  | { kind: "empty" }
  | { kind: "now" }
  | { kind: "minutes"; count: number }
  | { kind: "hours"; count: number }
  | { kind: "days"; count: number }
  | { kind: "date"; timestampMs: number };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** Locale-neutral breakdown of a timestamp; callers format with t() and locale. */
export function describeRelativeTime(timestampMs: number, nowMs: number): RelativeTimeDescriptor {
  if (!timestampMs) return { kind: "empty" };
  const elapsed = nowMs - timestampMs;
  if (elapsed < MINUTE_MS) return { kind: "now" };
  if (elapsed < HOUR_MS) return { kind: "minutes", count: Math.floor(elapsed / MINUTE_MS) };
  if (elapsed < DAY_MS) return { kind: "hours", count: Math.floor(elapsed / HOUR_MS) };
  if (elapsed < WEEK_MS) return { kind: "days", count: Math.floor(elapsed / DAY_MS) };
  return { kind: "date", timestampMs };
}

const shortDateFormatters = new Map<string, Intl.DateTimeFormat>();

/** Short month/day date in the app locale, reusing one formatter per locale. */
export function formatShortDate(timestampMs: number, locale: string): string {
  let formatter = shortDateFormatters.get(locale);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
      shortDateFormatters.set(locale, formatter);
    } catch {
      return new Date(timestampMs).toLocaleDateString();
    }
  }
  try {
    return formatter.format(timestampMs);
  } catch {
    return new Date(timestampMs).toLocaleDateString();
  }
}
