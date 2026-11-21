export function testDatabaseUrl() {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? "");
  if (
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    throw new Error(
      "Set TEST_DATABASE_URL to a local PostgreSQL database before running tests.",
    );

  url.searchParams.set("schema", "timyinc_connector_test");
  return url.href;
}
