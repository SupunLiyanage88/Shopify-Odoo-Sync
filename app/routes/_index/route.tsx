import type { LoaderFunctionArgs } from "react-router";
import { redirect, Form, useNavigation } from "react-router";

import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return null;
};

export default function App() {
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";

  return (
    <main className={styles.index}>
      <div className={styles.content}>
        <div className={styles.intro}>
          <h1 className={styles.heading}>Shopify ↔ Odoo inventory sync</h1>
          <p className={styles.text}>
            Track paid orders, Odoo deliveries, and available stock in one
            place.
          </p>
          <dl className={styles.flow}>
            <div>
              <dt>Shopify → Odoo</dt>
              <dd>Record deliveries for paid orders</dd>
            </div>
            <div>
              <dt>Odoo → Shopify</dt>
              <dd>Publish available stock</dd>
            </div>
          </dl>
        </div>
        <div className={styles.card}>
          <h2>Connect your store</h2>
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label} htmlFor="shop">
              <span>Shop domain</span>
              <input
                className={styles.input}
                id="shop"
                type="text"
                name="shop"
                placeholder="your-store.myshopify.com"
                required
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby="shop-hint"
              />
              <span className={styles.hint} id="shop-hint">
                Use your store’s .myshopify.com domain.
              </span>
            </label>
            <button className={styles.button} type="submit" disabled={busy}>
              {busy ? "Connecting…" : "Continue to Shopify"}
            </button>
          </Form>
        </div>
      </div>
    </main>
  );
}
