import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";

import { login } from "../../shopify.server";
import { loginErrorMessage } from "./error.server";
import styles from "../_index/styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const errors = loginErrorMessage(await login(request));

  return { errors };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const errors = loginErrorMessage(await login(request));

  return {
    errors,
  };
};

export default function Auth() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const { errors } = actionData || loaderData;

  return (
    <main className={styles.index}>
      <div className={styles.content}>
        <div className={styles.intro}>
          <h1 className={styles.heading}>Connect your Shopify store</h1>
          <p className={styles.text}>
            Enter your store’s domain to open inventory sync in Shopify Admin.
          </p>
          <a className={styles.backLink} href="/">
            Back to overview
          </a>
        </div>
        <div className={styles.card}>
          <Form method="post" className={styles.form}>
            <label className={styles.label} htmlFor="shop">
              <span>Shop domain</span>
              <input
                className={styles.input}
                id="shop"
                name="shop"
                type="text"
                required
                placeholder="your-store.myshopify.com"
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(errors.shop)}
                aria-describedby={
                  errors.shop ? "shop-hint shop-error" : "shop-hint"
                }
              />
              <span className={styles.hint} id="shop-hint">
                Use your store’s .myshopify.com domain.
              </span>
            </label>
            <div
              id="shop-error"
              role={errors.shop ? "alert" : undefined}
              className={styles.error}
            >
              {errors.shop}
            </div>
            <button className={styles.button} type="submit" disabled={busy}>
              {busy ? "Connecting…" : "Continue to Shopify"}
            </button>
          </Form>
        </div>
      </div>
    </main>
  );
}
