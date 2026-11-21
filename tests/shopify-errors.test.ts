import { expect, test, vi } from "vitest";
import { GraphqlQueryError, HttpResponseError } from "@shopify/shopify-api";
import { SessionNotFoundError } from "@shopify/shopify-app-react-router/server";
import { loadLocations } from "../app/sync/shopify.server";
import { shop } from "./fixtures";

const { admin, graphql } = vi.hoisted(() => ({
  admin: vi.fn(),
  graphql: vi.fn(),
}));
vi.mock("../app/shopify.server", () => ({
  unauthenticated: { admin },
}));

test("Shopify GraphQL rejections retain the API explanation", async () => {
  admin.mockResolvedValue({ admin: { graphql } });
  graphql.mockRejectedValue(new GraphqlQueryError({
    message: "Access denied for locations field. Required access: read_locations.",
    response: {},
  }));
  await expect(loadLocations(shop)).rejects.toThrow(/read_locations/);
});

test("missing offline sessions ask the merchant to reopen the app", async () => {
  admin.mockRejectedValue(new SessionNotFoundError("Missing session"));
  await expect(loadLocations(shop)).rejects.toThrow(/open.*Shopify.*reauthorize/i);
});

test("rejected tokens are identified without exposing response credentials", async () => {
  admin.mockResolvedValue({ admin: { graphql } });
  graphql.mockRejectedValue(new HttpResponseError({
    message: "secret-token",
    code: 401,
    statusText: "Unauthorized",
    body: { token: "secret-token" },
  }));
  await expect(loadLocations(shop)).rejects.toThrow(/authorization.*reauthorize/i);
});

test("unknown errors keep credentials private and preserve retry behavior", async () => {
  admin.mockRejectedValue(new Error("secret-token"));
  await expect(loadLocations(shop)).rejects.toMatchObject({
    message: "Shopify API connection failed; retry or review uncertain inventory writes.",
    transient: true,
  });
});
