import { useEffect, useRef, type ReactNode } from "react";

export function MobileOverlay({
  enabled,
  label,
  className,
  onDismiss,
  children,
}: {
  enabled: boolean;
  label: string;
  className: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const surface = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!enabled) return;
    const previous = document.activeElement;
    const panel = surface.current;
    panel?.focus({ preventScroll: true });
    return () => {
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body || panel?.contains(document.activeElement))
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [enabled]);

  return (
    <section
      ref={surface}
      className={className}
      aria-label={label}
      tabIndex={enabled ? -1 : undefined}
      onKeyDown={(event) => {
        if (
          !enabled ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
    >
      {children}
    </section>
  );
}
