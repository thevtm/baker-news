const units = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
] as const;

const format = new Intl.RelativeTimeFormat("en");

/** Describes how long ago a date was, such as "5 minutes ago". */
export function timeAgo(date: string, now = Date.now()) {
  const seconds = (now - Date.parse(date)) / 1000;
  const unit = units.find(([, length]) => seconds >= length);
  return unit ? format.format(-Math.floor(seconds / unit[1]), unit[0]) : "just now";
}
