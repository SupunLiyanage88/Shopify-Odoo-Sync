import type { ShouldRevalidateFunctionArgs } from "react-router";

export const productControls = [
  "sku",
  "productKind",
  "productFilter",
  "productPage",
];

export function revalidateDashboard({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (
    !formMethod &&
    currentUrl.pathname === nextUrl.pathname &&
    currentUrl.search !== nextUrl.search &&
    currentUrl.searchParams.get("view") === "products" &&
    nextUrl.searchParams.get("view") === "products"
  ) {
    const current = new URLSearchParams(currentUrl.search);
    const next = new URLSearchParams(nextUrl.search);
    for (const control of productControls) {
      current.delete(control);
      next.delete(control);
    }
    if (current.toString() === next.toString()) return false;
  }
  return defaultShouldRevalidate;
}
