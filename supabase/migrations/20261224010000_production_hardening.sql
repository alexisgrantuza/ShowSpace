-- Production hardening for multi-user SaaS use.
--
-- 1. All prototype reads go through the ShowSpace API, which enforces
--    visibility, ownership, expiry, and revocation server-side. The earlier
--    anon/authenticated SELECT grant + policies exposed rows (including
--    legacy inline HTML and storage keys) directly through PostgREST when the
--    public anon key was used, bypassing /p/:id 404 semantics. Remove that
--    direct access; the hosted API uses service_role, which bypasses RLS.
-- 2. Add indexes used by OAuth DCR rate limiting and cleanup.

revoke all on table public.showspace_prototypes from anon, authenticated;

drop policy if exists showspace_prototypes_public_read on public.showspace_prototypes;
drop policy if exists showspace_prototypes_workspace_read on public.showspace_prototypes;
drop policy if exists showspace_prototypes_owner_read on public.showspace_prototypes;

grant all on table public.showspace_prototypes to service_role;

create index if not exists showspace_oauth_clients_created_at_idx
  on public.showspace_oauth_clients (created_at);

create index if not exists showspace_oauth_codes_client_idx
  on public.showspace_oauth_codes (client_id);
