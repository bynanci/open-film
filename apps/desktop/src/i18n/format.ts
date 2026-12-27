import { intlLocale, type UiLocale } from "./locale";

/** Timecodes are deliberately stable across locales and use ASCII digits. */
export function formatDuration(
  value: number | undefined,
  options: { fractional?: boolean } = {},
): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const fractional = options.fractional ?? true;
  const units = Math.max(0, Math.round(value * (fractional ? 10 : 1)));
  const seconds = fractional ? Math.floor(units / 10) : units;
  const fraction = fractional ? units % 10 : 0;
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}${fraction ? `.${fraction}` : ""}`;
}

// A cut shorter than a tenth of a second needs distinct source limits.
export function shotTime(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const whole = formatDuration(Math.floor(ms / 1000), { fractional: false });
  const fraction = String(ms % 1000)
    .padStart(3, "0")
    .replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

// The clip rail and the library repeat these two shapes for each card.
// Keep custom formatting independent and the cache bounded by UI locales.
const numbers = new Map<UiLocale, Intl.NumberFormat>();
const indices = new Map<UiLocale, Intl.NumberFormat>();

export function localizedNumber(
  value: number,
  locale: UiLocale,
  options?: Intl.NumberFormatOptions,
): string {
  const cache = !options
    ? numbers
    : options.minimumIntegerDigits === 2 &&
        Object.keys(options).length === 1 &&
        Object.getPrototypeOf(options) === Object.prototype
      ? indices
      : undefined;
  let formatter = cache?.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(intlLocale(locale), options);
    cache?.set(locale, formatter);
  }
  return formatter.format(value);
}

export function localizedDate(
  value: string | number | Date | undefined,
  locale: UiLocale,
  options?: Intl.DateTimeFormatOptions,
): string | undefined {
  if (value === undefined || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return new Intl.DateTimeFormat(
    intlLocale(locale),
    options ?? { year: "numeric", month: "short", day: "numeric" },
  ).format(date);
}
