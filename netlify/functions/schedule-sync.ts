export default async function scheduleSync(
  _request: Request,
  {
    deploy,
    site,
  }: {
    deploy: { context: string; published: boolean };
    site: { url: string };
  },
): Promise<Response> {
  if (deploy.context !== "production" || !deploy.published)
    return new Response(null, { status: 204 });

  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response(null, { status: 204 });
  if (secret.length < 32) throw new Error("Configure a strong CRON_SECRET.");

  const response = await fetch(
    new URL("/.netlify/functions/sync-background", site.url),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      redirect: "error",
    },
  );
  if (response.status !== 202)
    throw new Error(`Netlify sync dispatch returned ${response.status}.`);

  return new Response(null, { status: 204 });
}
