import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import App from "../app/root";
import dashboard from "../app/styles/dashboard.module.css";
import index from "../app/routes/_index/styles.module.css";

vi.mock("react-router", () => ({
  Links: () => null,
  Meta: () => null,
  Outlet: () => null,
  Scripts: () => null,
  ScrollRestoration: () => null,
}));

test("the document renders app CSS with matching scoped selectors even without Vite style tags", () => {
  const html = renderToStaticMarkup(createElement(App));
  const css = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  expect(css).toContain("color-scheme: light");
  expect(css).toContain(`.${dashboard.dashboard}`);
  expect(css).toContain(`.${index.index}`);
});
