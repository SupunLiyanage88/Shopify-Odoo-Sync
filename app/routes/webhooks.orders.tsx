import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  handleOrderEvent,
  publicError,
  recordReview,
  SyncError,
} from "../sync/jobs.server";
export async function action({
  request,
}: ActionFunctionArgs): Promise<Response> {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const receipt = request.headers.get("X-Shopify-Webhook-Id");
  if (!receipt) return new Response("Missing delivery ID", { status: 400 });
  try {
    await handleOrderEvent(shop, receipt, topic, payload);
  } catch (error) {
    if (!(error instanceof SyncError))
      throw new Response("Unable to save event", { status: 503 });
    if (shop !== process.env.ALLOWED_SHOP)
      return new Response("Wrong store", { status: 403 });
    await recordReview(
      shop,
      `invalid:${receipt}`,
      "unknown",
      [{ sku: null }],
      publicError(error),
    );
    await db.webhookReceipt.upsert({
      where: { shop_receiptId: { shop, receiptId: receipt } },
      create: { shop, receiptId: receipt },
      update: {},
    });
  }
  return new Response(null, { status: 200 });
}
