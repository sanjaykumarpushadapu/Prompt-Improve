import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes, InputHTMLAttributes } from "react";

/** Join class names, dropping falsy entries so conditional classes can be written inline. */
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

/** Keyboard-only focus outline in the accent colour, shared by buttons. */
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";
/** Shared look for text inputs, textareas and selects (border, focus ring, disabled state, dark variants). */
const control =
  "w-full rounded-lg border border-zinc-500 bg-white px-3.5 py-2.5 text-[15px] text-zinc-900 placeholder:text-zinc-500 transition-colors " +
  "focus:border-accent-500 focus:outline-none focus:ring-3 focus:ring-accent-500/20 " +
  "disabled:cursor-not-allowed disabled:opacity-60 " +
  "dark:border-zinc-500 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-400";

/** Decorative loading spinner (hidden from screen readers); spins only when motion is allowed. */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={cx("motion-safe:animate-spin", className)} fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** Visual button styles: filled accent, outlined neutral, or text-only accent. */
type Variant = "primary" | "secondary" | "ghost";
/** Colour classes per variant; `enabled:` guards keep hover/active styles off disabled buttons. */
const variants: Record<Variant, string> = {
  primary: "bg-accent-600 text-white enabled:hover:bg-accent-700 enabled:active:bg-accent-700 dark:bg-accent-500 dark:text-zinc-950 dark:enabled:hover:bg-accent-400 dark:enabled:active:bg-accent-300",
  secondary:
    "border border-zinc-300 bg-white text-zinc-800 enabled:hover:bg-zinc-100 enabled:active:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:enabled:hover:bg-zinc-800 dark:enabled:active:bg-zinc-700",
  ghost: "text-accent-700 enabled:hover:bg-accent-50 enabled:active:bg-accent-100 dark:text-accent-300 dark:enabled:hover:bg-accent-500/10 dark:enabled:active:bg-accent-500/20",
};

/**
 * App button. Defaults to `type="button"` (callers may override via props) so it never submits forms by accident.
 * While `loading`, it is disabled, marked `aria-busy` and shows a spinner before its label.
 */
export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        size === "md" ? "h-10 px-4 text-sm" : "h-8 px-2.5 text-[13px]",
        variants[variant],
        focusRing,
        className,
      )}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

/** Section container with an optional header row (title on the left, actions on the right). */
export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-card border border-zinc-200 bg-white p-5 shadow-card sm:p-6 dark:border-zinc-800 dark:bg-zinc-900/60", className)}>
      {/* Header row renders only when there is a title or actions. */}
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title && <h2 className="text-base font-semibold tracking-tight">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * Labelled form field wrapper. `htmlFor` must match the child control's id;
 * pass `hintId` and reference it from the control's `aria-describedby` to announce the hint.
 */
export function Field({ label, htmlFor, hint, hintId, children }: { label: string; htmlFor: string; hint?: ReactNode; hintId?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
        {label}
      </label>
      {children}
      {hint && <p id={hintId} className="text-[13px] text-zinc-500 dark:text-zinc-400">{hint}</p>}
    </div>
  );
}

/** Styled vertically resizable textarea; extra `className` is appended after the shared control styles. */
export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cx(control, "min-h-32 resize-y leading-relaxed", props.className)} />;
}

/** Styled single-line input sharing the control styles. */
export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(control, props.className)} />;
}

/** Styled native select; extra right padding leaves room for the browser's arrow. */
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx(control, "pr-9", props.className)} />;
}

/** Red error message announced immediately to screen readers via `role="alert"`; long text wraps. */
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="mt-0.5 size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v5M12 16.5v.01" />
      </svg>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

/** Formats a duration for people: "8.4 s" under a minute, "1 min 05 s" above (seconds rounded, zero-padded). */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, "0")} s`;
}

/** Small "· 8.4 s" label for a card title showing how long the model took to generate the result. Renders nothing for `null`. */
export function Elapsed({ ms }: { ms: number | null }) {
  if (ms === null) return null;
  return (
    <span className="ml-1 text-sm font-normal tabular-nums text-zinc-500 dark:text-zinc-400" title="Time the model took to generate this">
      · {formatDuration(ms)}
    </span>
  );
}

/** Large 0–100 score with a caption, coloured green from 80, amber from 50, red below. */
export function ScoreBadge({ label, score }: { label: string; score: number }) {
  // Keep thresholds in sync with scoreTone in RephraseCard.tsx.
  const tone =
    score >= 80
      ? "text-emerald-700 dark:text-emerald-400"
      : score >= 50
        ? "text-amber-700 dark:text-amber-400"
        : "text-red-700 dark:text-red-400";
  return (
    <div className="flex flex-col items-center leading-none">
      <span className={cx("text-2xl font-bold tabular-nums", tone)}>{score}</span>
      <span className="mt-1 text-[11px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</span>
    </div>
  );
}
