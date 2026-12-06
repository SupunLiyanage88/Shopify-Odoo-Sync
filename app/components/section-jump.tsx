import type { ReactNode } from "react";

export default function SectionJump({
  target,
  children,
  className,
}: {
  target: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-controls={target}
      className={className}
      onClick={() => {
        const section = document.getElementById(target);
        if (!section) return;
        section.tabIndex = -1;
        section.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start" });
      }}
    >
      {children}
    </button>
  );
}
