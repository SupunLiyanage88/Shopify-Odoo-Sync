import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);
  await db.$transaction(async (tx) => {
    await tx.syncSettings.updateMany({
      where: { shop },
      data: { installed: false, enabled: false, publishing: false },
    });
    await tx.session.deleteMany({ where: { shop } });
  });

  return new Response();
};
