// The shared parts of the app's chrome, on the platform app design system.
// Slide canvases, thumbnails and brand previews are not chrome: they render
// each deck's own brand inside their frames.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const TONES: Record<Tone, string> = {
  success: "bg-success-tint text-success",
  warning: "bg-warning-tint text-warning",
  danger: "bg-danger-tint text-danger",
  info: "bg-info-tint text-info",
  neutral: "bg-sunken text-muted",
};

/** Status that wants attention: a tint fill with same-hue text, no border. */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[0.8125rem] font-medium leading-5 ${TONES[tone]}`}>
      {children}
    </span>
  );
}

/** A message in the page: a tint fill with same-hue text, no border. */
export function Callout({ tone = "warning", children }: { tone?: Tone; children: ReactNode }) {
  return <div className={`rounded-sm px-2.5 py-1.5 text-[0.8125rem] leading-snug ${TONES[tone]}`}>{children}</div>;
}

/**
 * The visible twin of an icon-only control's aria-label. Drawn in a portal at
 * the trigger, so a panel's tooltip is never clipped by a scrolling column, and
 * shown on keyboard focus as well as hover (the native title is neither).
 */
export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const show = () => {
    const rect = ref.current?.getBoundingClientRect();
    if (rect) setAt({ x: rect.left + rect.width / 2, y: rect.top });
  };
  const hide = () => setAt(null);
  return (
    <span ref={ref} className="inline-flex" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {at
        ? createPortal(
            <span
              role="tooltip"
              className="pointer-events-none fixed z-[60] -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-sm bg-surface px-2 py-1 text-xs text-foreground shadow-float"
              style={{ left: at.x, top: at.y - 6 }}
            >
              {label}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

// 28px (24px in a row), 8px corners, never a pill. shrink-0 + whitespace-nowrap:
// a label must never wrap; in a fixed-height toolbar a wrapped label overflows.
const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
const BUTTON_SIZES = { md: "h-7", sm: "h-6" };
const BUTTON_VARIANTS: Record<Variant, string> = {
  // Ink, exactly one per screen.
  primary: "bg-primary px-2 text-on-primary has-[>svg:first-child]:pl-1.5 shadow-solid hover:bg-primary-hover",
  // White with a raised shadow ring, not a border.
  secondary: "bg-surface px-2 text-foreground has-[>svg:first-child]:pl-1.5 shadow-raised hover:bg-sunken",
  ghost: "px-2 text-muted hover:bg-sunken hover:text-foreground",
  danger: "bg-danger-tint px-2 text-danger hover:bg-danger-solid hover:text-on-accent",
};
// A toggle that is on: sunken, ringed in ink.
const PRESSED = "!bg-sunken !text-foreground !shadow-[inset_0_0_0_1px_var(--ring)]";

export function buttonClass(variant: Variant = "secondary", size: "md" | "sm" = "md") {
  return `${BUTTON_BASE} ${BUTTON_SIZES[size]} ${BUTTON_VARIANTS[variant]}`;
}

export function Button({
  children,
  onClick,
  variant = "secondary",
  size = "md",
  disabled,
  pressed,
  type = "button",
  title,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: Variant;
  size?: "md" | "sm";
  disabled?: boolean;
  /** A toggle: whether it is on. */
  pressed?: boolean;
  type?: "button" | "submit";
  /** For an icon-only button: its accessible name, shown as a tooltip. */
  title?: string;
  className?: string;
}) {
  const button = (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={title}
      aria-pressed={pressed}
      className={`${buttonClass(variant, size)} ${title ? `${size === "sm" ? "w-6" : "w-7"} px-0 has-[>svg:first-child]:pl-0` : ""} ${pressed ? PRESSED : ""} ${className}`}
    >
      {children}
    </button>
  );
  return title ? <Tooltip label={title}>{button}</Tooltip> : button;
}

// Fields: 32px, white with an inset ring, 8px corners; focus thickens the
// ring to ink and adds a soft halo, so nothing shifts by a pixel.
export const fieldClass =
  "w-full rounded-sm bg-surface text-sm text-foreground shadow-edge transition-shadow placeholder:text-faint focus:shadow-[inset_0_0_0_1px_var(--ring),0_0_0_3px_var(--ring-halo)] focus:outline-none disabled:bg-sunken disabled:text-muted";

/** A value edited in place: no chrome at rest, a sunken fill on hover, the ring on focus. */
export const cellFieldClass =
  "rounded-sm bg-transparent px-1.5 text-foreground transition-shadow hover:bg-sunken focus:bg-surface focus:shadow-[inset_0_0_0_1px_var(--ring),0_0_0_3px_var(--ring-halo)] focus:outline-none";

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`h-8 px-2.5 ${fieldClass} ${props.className ?? ""}`} />;
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`px-2.5 py-2 ${fieldClass} ${props.className ?? ""}`} />;
}

/** A select that sets a value takes the input's shape. */
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`h-8 px-2 ${fieldClass} ${props.className ?? ""}`} />;
}

/**
 * Two or three views of one place (Prompt / Code; on a phone, the editor's
 * panes): a sunken track with the current one raised.
 */
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-sm bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={`inline-flex h-6 items-center gap-1.5 rounded-[6px] px-2 text-[0.8125rem] font-medium transition-colors ${
            o.value === value ? "bg-surface text-foreground shadow-raised" : "text-muted hover:text-foreground"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Never inside a card's frame of its own: an empty bordered box reads as a
 * component that failed to load. One line, and the way forward.
 */
export function Empty({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="px-6 py-16 text-center">
      {icon ? <div aria-hidden="true" className="mb-3 flex justify-center text-muted">{icon}</div> : null}
      <p className="text-[0.9375rem] font-medium">{title}</p>
      {hint ? <p className="mx-auto mt-1 max-w-md text-sm text-muted">{hint}</p> : null}
      {action ? <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Loading is the shape of the answer: bars where the content will be. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`skeleton block rounded-full ${className}`} />;
}

/** A grid of cards while a library loads: a preview, a title and a meta line each. */
export function CardGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div aria-busy="true" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="overflow-hidden rounded-md bg-surface shadow-edge">
          <div className="skeleton aspect-video" />
          <div className="space-y-2 p-4">
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-2.5 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The editor while its design loads: the page rail and the canvas, as shapes. */
export function EditorSkeleton() {
  return (
    <div aria-busy="true" className="flex min-h-0 flex-1">
      <div className="hidden w-48 shrink-0 space-y-3 border-r border-border p-3 md:block">
        {[0, 1, 2].map((i) => <div key={i} className="skeleton aspect-video rounded-sm" />)}
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center bg-sunken p-6">
        <div className="skeleton aspect-video w-full max-w-3xl rounded-sm" />
      </div>
    </div>
  );
}

/**
 * The page toolbar: 40px, the title at 14px / 600 with its count beside it,
 * actions at the right. h-10 matches the sidebar brand row so the two bottom
 * borders form one line. On a phone the actions wrap under the title. A
 * string title is the page's heading; a node (a breadcrumb with an editable
 * name) brings its own.
 */
export function Toolbar({ title, subtitle, children }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border bg-background px-4 py-1.5 md:h-10 md:flex-nowrap md:py-0">
      <div className="flex min-w-0 items-center gap-2">
        {typeof title === "string" ? <h1 className="truncate text-sm font-semibold">{title}</h1> : title}
        {subtitle ? <div className="flex min-w-0 shrink-0 items-center gap-2 text-[0.8125rem] text-muted">{subtitle}</div> : null}
      </div>
      {children ? <div className="flex min-w-0 flex-wrap items-center gap-1.5 md:flex-nowrap">{children}</div> : null}
    </header>
  );
}

/**
 * Modal: the overlay is the scroll container. Hard-centring a dialog taller
 * than the viewport clips its first field AND its footer with no way to reach
 * either.
 */
export function Modal({ open, onClose, title, description, children }: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[var(--overlay)]" onClick={onClose}>
      <div className="flex min-h-full items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="w-full min-w-0 max-w-md rounded-lg bg-surface shadow-float"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-5 pt-5">
            <h2 className="text-[0.9375rem] font-semibold">{title}</h2>
            {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
          </div>
          <div className="min-w-0">{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ModalFooter({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2 px-5 pb-5 pt-5">{children}</div>;
}

/**
 * A destructive button that confirms in a dialog naming the object and what is
 * lost, before acting. Native confirm() is blocked when the app is embedded.
 */
export function ConfirmButton({
  prompt,
  detail,
  confirmLabel = "Delete",
  onConfirm,
  variant = "ghost",
  size = "md",
  title,
  children,
}: {
  prompt: string;
  detail?: string;
  confirmLabel?: string;
  onConfirm: () => void;
  variant?: "secondary" | "ghost" | "danger";
  size?: "md" | "sm";
  /** For an icon-only trigger: its accessible name, shown as a tooltip. */
  title?: string;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant={variant} size={size} title={title} onClick={() => setAsking(true)}>
        {children}
      </Button>
      <Modal open={asking} onClose={() => setAsking(false)} title={prompt} description={detail}>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
          <Button variant="danger" onClick={() => { setAsking(false); onConfirm(); }}>{confirmLabel}</Button>
        </ModalFooter>
      </Modal>
    </>
  );
}
