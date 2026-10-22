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
        <p className={styles.eyebrow}>Inventory connector</p>
        <h1 className={styles.heading}>Shopify ↔ Odoo inventory sync</h1>
        <p className={styles.text}>
          Record paid orders in Odoo and keep Shopify available stock in sync.
        </p>
        <div className={styles.card}>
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
              {busy ? "Connecting…" : "Connect your store"}
            </button>
          </Form>
        </div>
        <ul className={styles.list}>
          <li>
            <strong>Existing products.</strong> Match SKUs to Odoo Internal
            References.
          </li>
          <li>
            <strong>Traceable deliveries.</strong> Deduct each paid order once.
          </li>
          <li>
            <strong>Manual control.</strong> Review failed syncs and stock
            corrections.
          </li>
        </ul>
      </div>
    </main>
  );
}
