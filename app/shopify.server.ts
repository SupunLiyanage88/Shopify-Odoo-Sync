import "@shopify/shopify-app-react-router/adapters/node";
import { setAbstractFetchFunc } from "@shopify/shopify-api/runtime";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import prisma from "./db.server";
import sessionStorageAdapter from "./session-storage.server";
import { assertShop } from "./sync/jobs.server";
import { syncFetch } from "./sync/transport.server";

if (process.env.CLOUDFLARE_CONNECTOR === "true")
  setAbstractFetchFunc(syncFetch);

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October26,
  scopes: (
    process.env.SCOPES ||
    "read_orders,read_products,write_products,read_inventory,write_inventory,read_locations,read_merchant_managed_fulfillment_orders"
  ).split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: sessionStorageAdapter,
  distribution: AppDistribution.SingleMerchant,
  hooks: {
    afterAuth: async ({ session }) => {
      const started = performance.now();
      assertShop(session.shop);
      const settings = await prisma.syncSettings.findUnique({
        where: { shop: session.shop },
      });
      console.info("[afterAuth] Settings loaded", {
        elapsedMs: Math.round(performance.now() - started),
      });
      if (!settings)
        await prisma.syncSettings.create({ data: { shop: session.shop } });
      else if (!settings.installed)
        await prisma.syncSettings.update({
          where: { shop: session.shop },
          data: {
            installed: true,
            enabled: false,
            publishing: false,
            pricePublishing: false,
            pricePreviewAt: null,
            priceUpdatedAt: null,
            priceError: null,
            checkedAt: null,
            previewAt: null,
          },
        });
      console.info("[afterAuth] Complete", {
        elapsedMs: Math.round(performance.now() - started),
      });
    },
  },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
