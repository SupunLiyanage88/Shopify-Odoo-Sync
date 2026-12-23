import { vi } from "vitest";
import db from "../app/db.server";
import { enqueuePaidOrder, getWorkerOwner } from "../app/sync/jobs.server";
type MoveValues = {
  uom_id?: number;
  product_id: number;
  product_uom: number;
  product_uom_qty: number;
  location_id: number;
  location_dest_id: number;
  company_id: number;
};
type FakeMove = Omit<
  MoveValues,
  | "product_id"
  | "product_uom"
  | "location_id"
  | "location_dest_id"
  | "company_id"
> & {
  id: number;
  state: string;
  quantity: number;
  picked: boolean;
  product_id: [number, string];
  product_uom: [number, string];
  location_id: [number, string];
  location_dest_id: [number, string];
  company_id: [number, string];
  move_line_ids: number[];
};
type FakePicking = {
  id: number;
  name: string;
  state: string;
  origin: string;
  company_id: [number, string];
  location_id: [number, string];
  location_dest_id: [number, string];
  picking_type_id: [number, string];
  move_ids: number[];
  moves: FakeMove[];
};
type Args = {
  domain?: [string, string, unknown][];
  ids?: number[];
  vals_list?: {
    origin: string;
    company_id: number;
    location_id: number;
    location_dest_id: number;
    picking_type_id: number;
    move_ids: [number, number, MoveValues][];
  }[];
  vals?: Record<string, unknown>;
  context?: Record<string, unknown>;
};
export const shop = "test.myshopify.com";
export const mapping = {
  warehouseId: 1,
  companyId: 1,
  operationId: 2,
  sourceId: 3,
  destinationId: 4,
  locationId: "gid://shopify/Location/5",
};
export const paid = {
  orderId: "101",
  paidAt: new Date(),
  lines: [
    {
      variantId: "gid://shopify/ProductVariant/9",
      sku: "SKU-1",
      quantity: 2,
      inventoryTracked: true,
    },
  ],
};
export async function activate() {
  await db.workerLease.upsert({
    where: { id: "sync" },
    create: {
      id: "sync",
      owner: getWorkerOwner(),
      expiresAt: new Date(Date.now() + 600000),
    },
    update: {
      owner: getWorkerOwner(),
      expiresAt: new Date(Date.now() + 600000),
    },
  });
  await db.syncSettings.create({
    data: {
      shop,
      enabled: true,
      publishing: true,
      mapping,
      activatedAt: new Date(paid.paidAt.getTime() - 10000),
      checkedAt: new Date(),
      previewAt: new Date(),
    },
  });
  return (await enqueuePaidOrder(shop, "paid-101", paid))!;
}
export function fakeOdoo() {
  vi.stubEnv("ODOO_URL", "https://test.odoo.com");
  vi.stubEnv("ODOO_API_KEY", "secret-key");
  const state = {
    stock: 10,
    salesPrice: 23,
    reserved: 0,
    insufficient: false,
    tracking: "none" as string | false,
    optionalTracking: false,
    onlineUom: false,
    matches: 1,
    productSku: "SKU-1",
    extraProducts: [] as {
      id: number;
      default_code: string;
      free_qty?: number;
      tracking?: string;
    }[],
    beforeRequest: undefined as
      undefined | ((model: string, method: string) => Promise<void>),
    unit: 1,
    kit: false,
    wizard: false,
    loseCreate: false,
    loseValidate: false,
    rejectValidate: false,
    createForbidden: false,
    denyMetadataRead: false,
    lineSource: undefined as number | undefined,
    redirectOnPick: false,
    onStockRead: undefined as undefined | (() => Promise<void>),
    creates: 0,
    validates: 0,
    pickings: [] as FakePicking[],
    calls: [] as { model: string; method: string; args: Args }[],
  };
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const [model, method] = new URL(url).pathname.split("/").slice(-2);
    const args = JSON.parse(String(init?.body)) as Args;
    state.calls.push({ model, method, args });
    await state.beforeRequest?.(model, method);
    let result: unknown = true;
    if (model === "ir.model.data") {
      if (state.denyMetadataRead)
        return Response.json({ error: "Access denied" }, { status: 403 });
      result = [{ res_id: 1 }];
    } else if (model === "uom.uom" && method === "get_external_id")
      result = {
        [state.unit]:
          state.unit === 1 ? "uom.product_uom_unit" : "uom.product_uom_dozen",
      };
    else if (model === "stock.warehouse")
      result = [
        {
          id: 1,
          name: "Warehouse",
          company_id: [1, "Company"],
          lot_stock_id: [3, "Stock"],
          out_type_id: [2, "Deliveries"],
          delivery_steps: "ship_only",
        },
      ];
    else if (model === "stock.picking.type")
      result = [
        {
          id: 2,
          code: "outgoing",
          company_id: [1, "Company"],
          warehouse_id: [1, "Warehouse"],
          default_location_src_id: [3, "Stock"],
          default_location_dest_id: [4, "Customers"],
        },
      ];
    else if (model === "stock.location")
      result =
        method === "search_read"
          ? [
              { id: 3, usage: "internal", company_id: [1, "Company"] },
              { id: 7, usage: "internal", company_id: [1, "Company"] },
            ]
          : [
              { id: 3, usage: "internal", company_id: [1, "Company"] },
              { id: 4, usage: "customer", company_id: false },
            ];
    else if (model === "res.company" && method === "read")
      result = [{ id: 1, currency_id: [1, "USD"] }];
    else if (model === "res.currency" && method === "read")
      result = [{ id: 1, name: "USD" }];
    else if (model === "product.product" && method === "fields_get")
      result = {
        is_kits: { type: "boolean" },
        tracking: {
          type: "selection",
          required: !state.optionalTracking,
          selection: state.optionalTracking
            ? [
                ["lot", "By Lots"],
                ["serial", "By Serial"],
              ]
            : [
                ["none", "By Quantity"],
                ["lot", "By Lots"],
                ["serial", "By Serial"],
              ],
        },
      };
    else if (model === "product.product") {
      if (method === "read" && state.onStockRead) await state.onStockRead();
      const products = Array.from({ length: state.matches }, (_, i) => ({
        id: 10 + i,
        name: "Item",
        default_code: state.productSku,
        active: true,
        company_id: [1, "Company"],
        is_storable: true,
        tracking: state.tracking,
        uom_id: [state.unit, "Units"],
        is_kits: state.kit,
        free_qty: state.stock - state.reserved,
        lst_price: state.salesPrice,
        currency_id: [1, "USD"],
      }));
      result = [
        ...products,
        ...state.extraProducts.map((p) => ({ ...products[0], ...p })),
      ];
    } else if (model === "stock.move" && method === "fields_get") {
      result = {
        [state.onlineUom ? "uom_id" : "product_uom"]: { type: "many2one" },
      };
    } else if (model === "stock.move.line" && method === "fields_get") {
      result = {
        [state.onlineUom ? "uom_id" : "product_uom_id"]: { type: "many2one" },
      };
    } else if (model === "stock.picking" && method === "create") {
      if (state.createForbidden)
        return Response.json({ error: "Forbidden" }, { status: 403 });
      const vals = args.vals_list![0];
      const allowedMoveFields = [
        "product_id",
        state.onlineUom ? "uom_id" : "product_uom",
        "product_uom_qty",
        "location_id",
        "location_dest_id",
        "company_id",
      ];
      if (
        vals.move_ids.some((c) =>
          Object.keys(c[2]).some((k) => !allowedMoveFields.includes(k)),
        )
      )
        return Response.json(
          { error: "Invalid stock.move field" },
          { status: 400 },
        );
      state.creates++;
      state.pickings.push({
        id: 41 + state.creates,
        name: "WH/OUT/" + (41 + state.creates),
        state: "draft",
        origin: vals.origin,
        company_id: [vals.company_id, "Company"],
        location_id: [vals.location_id, "Stock"],
        location_dest_id: [vals.location_dest_id, "Customer"],
        picking_type_id: [vals.picking_type_id, "Delivery"],
        move_ids: vals.move_ids.map((_, i) => 50 + i),
        moves: vals.move_ids.map((c, i) => ({
          ...c[2],
          id: 50 + i,
          state: "draft",
          quantity: 0,
          picked: false,
          product_id: [c[2].product_id, "Item"],
          product_uom: [c[2].uom_id ?? c[2].product_uom, "Units"],
          location_id: [c[2].location_id, "Stock"],
          location_dest_id: [c[2].location_dest_id, "Customers"],
          company_id: [c[2].company_id, "Company"],
          move_line_ids: [],
        })),
      });
      if (state.loseCreate) {
        state.loseCreate = false;
        throw new Error("Response lost secret-key");
      }
      result = [41 + state.creates];
    } else if (
      model === "stock.picking" &&
      ["read", "search_read"].includes(method)
    )
      result = state.pickings
        .filter((p) =>
          method === "read"
            ? args.ids?.includes(p.id)
            : args.domain?.[0][2] === p.origin,
        )
        .map((p) => ({
          id: p.id,
          name: p.name,
          state: p.state,
          origin: p.origin,
          company_id: p.company_id,
          location_id: p.location_id,
          location_dest_id: p.location_dest_id,
          picking_type_id: p.picking_type_id,
          move_ids: p.move_ids,
        }));
    else if (model === "stock.picking" && method === "action_confirm") {
      state.pickings.at(-1)!.state = "confirmed";
      state.pickings.at(-1)!.moves.forEach((m) => {
        m.state = "confirmed";
      });
    } else if (model === "stock.picking" && method === "action_assign") {
      const p = state.pickings.at(-1)!;
      p.state = state.insufficient ? "confirmed" : "assigned";
      p.moves.forEach((m, i) => {
        m.state = p.state;
        m.quantity = state.insufficient
          ? Math.max(0, m.product_uom_qty - 1)
          : m.product_uom_qty;
        m.move_line_ids = [100 + i];
      });
    } else if (model === "stock.move" && method === "read")
      result = state.pickings
        .at(-1)!
        .moves.map((m) =>
          state.onlineUom
            ? { ...m, product_uom: undefined, uom_id: m.product_uom }
            : m,
        );
    else if (model === "stock.move.line" && method === "read")
      result = state.pickings.at(-1)!.moves.flatMap((m) =>
        m.move_line_ids.map((id) => ({
          id,
          move_id: [m.id, "Move"],
          product_id: m.product_id,
          [state.onlineUom ? "uom_id" : "product_uom_id"]: m.product_uom,
          quantity: m.quantity,
          company_id: m.company_id,
          location_id: [state.lineSource || m.location_id[0], "Stock"],
          location_dest_id: m.location_dest_id,
        })),
      );
    else if (model === "stock.move" && method === "write") {
      state.pickings
        .at(-1)!
        .moves.filter((m) => args.ids?.includes(m.id))
        .forEach((m) => Object.assign(m, args.vals));
      if (state.redirectOnPick) state.lineSource = 99;
    } else if (model === "stock.picking" && method === "button_validate") {
      if (state.rejectValidate)
        throw new Error("Validation response lost before outcome is known");
      if (state.wizard)
        result = {
          type: "ir.actions.act_window",
          res_model: "stock.backorder.confirmation",
        };
      else {
        state.validates++;
        state.pickings.at(-1)!.state = "done";
        state.pickings.at(-1)!.moves.forEach((m) => {
          m.state = "done";
          state.stock -= m.quantity;
        });
        if (state.loseValidate) {
          state.loseValidate = false;
          throw new Error("Lost response");
        }
      }
    } else throw new Error(`Unexpected Odoo request: ${model}/${method}`);
    return Response.json(result);
  };
  vi.stubGlobal("fetch", fetcher);
  return { state, fetcher };
}
