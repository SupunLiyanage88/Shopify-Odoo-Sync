-- Only the server-side database owner accesses these tables; no browser policies.
ALTER TABLE public."SyncSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SyncJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."WebhookReceipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ProductReview" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InventoryPublish" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."WorkerLease" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Session" ENABLE ROW LEVEL SECURITY;
