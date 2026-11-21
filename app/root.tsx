import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import baseCss from "./styles/base.css?inline";
import dashboardCss from "./styles/dashboard.module.css?inline";
import indexCss from "./routes/_index/styles.module.css?inline";

export default function App() {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <link rel="preconnect" href="https://cdn.shopify.com/" />
        <link
          rel="stylesheet"
          href="https://cdn.shopify.com/static/fonts/inter/v4/styles.css"
        />
        <Meta />
        <Links />
        {/* Keep app styles when React 18 rebuilds the document after a hydration error. */}
        <style>{`${baseCss}\n${dashboardCss}\n${indexCss}`}</style>
      </head>
      <body>
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}
