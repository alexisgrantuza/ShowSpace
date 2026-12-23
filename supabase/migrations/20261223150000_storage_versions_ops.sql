-- Phases 3-5: Storage-backed HTML, versions, tokens lifecycle, audit trail,
-- usage events for quotas/rate limits, and the private prototype bucket.
--
-- D-4: HTML moves out of the Postgres row into a private Supabase Storage
-- bucket. New rows keep metadata + storage_key; legacy inline html rows stay
-- readable until migrated (see scripts/migrate-html-to-storage.mjs).
-- D-7: quotas/rate limits are computed from active rows and usage events.
-- D-8: cleanup purges revoked/expired rows and Storage objects; token actions
-- and prototype mutations are recorded in showspace_audit_log.

alter table public.showspace_prototypes
  alter column html drop not null;

alter table public.showspace_prototypes
  add column if not exists storage_key text,
  add column if not exists content_sha256 text,
  add column if not exists content_bytes integer,
  add column if not exists version integer not null default 1,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists idempotency_key text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'showspace_prototypes_content_sha256_check'
      and conrelid = 'public.showspace_prototypes'::regclass
  ) then
    alter table public.showspace_prototypes
      add constraint showspace_prototypes_content_sha256_check
      check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'showspace_prototypes_content_bytes_check'
      and conrelid = 'public.showspace_prototypes'::regclass
  ) then
    alter table public.showspace_prototypes
      add constraint showspace_prototypes_content_bytes_check
      check (content_bytes is null or content_bytes >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'showspace_prototypes_version_check'
      and conrelid = 'public.showspace_prototypes'::regclass
  ) then
    alter table public.showspace_prototypes
      add constraint showspace_prototypes_version_check
      check (version >= 1);
  end if;
end $$;

create index if not exists showspace_prototypes_owner_updated_idx
  on public.showspace_prototypes (owner_id, updated_at desc)
  where revoked_at is null;

create unique index if not exists showspace_prototypes_owner_idempotency_idx
  on public.showspace_prototypes (owner_id, idempotency_key)
  where idempotency_key is not null and revoked_at is null;

create index if not exists showspace_prototypes_content_lookup_idx
  on public.showspace_prototypes (owner_id, content_sha256, created_at desc)
  where revoked_at is null;

alter table public.showspace_api_tokens
  add column if not exists last_used_at timestamptz,
  add column if not exists expires_at timestamptz;

create table if not exists public.showspace_prototype_versions (
  id uuid primary key default gen_random_uuid(),
  prototype_id uuid not null references public.showspace_prototypes (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  version integer not null check (version >= 1),
  storage_key text not null,
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  content_bytes integer not null check (content_bytes >= 0),
  created_at timestamptz not null default now(),
  unique (prototype_id, version)
);

create index if not exists showspace_prototype_versions_owner_created_idx
  on public.showspace_prototype_versions (owner_id, created_at desc);

create table if not exists public.showspace_audit_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  prototype_id uuid references public.showspace_prototypes (id) on delete set null,
  action text not null check (action in ('publish', 'update', 'revoke', 'token.create', 'token.revoke')),
  actor_type text not null default 'session' check (actor_type in ('session', 'token', 'system')),
  actor_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists showspace_audit_log_owner_created_idx
  on public.showspace_audit_log (owner_id, created_at desc);

create index if not exists showspace_audit_log_prototype_idx
  on public.showspace_audit_log (prototype_id);

create table if not exists public.showspace_usage_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action in ('publish', 'update')),
  bytes integer not null default 0 check (bytes >= 0),
  created_at timestamptz not null default now()
);

create index if not exists showspace_usage_events_owner_created_idx
  on public.showspace_usage_events (owner_id, created_at desc);

create index if not exists showspace_usage_events_created_idx
  on public.showspace_usage_events (created_at);

-- New operational tables are server-only. The hosted API uses service_role,
-- which bypasses RLS; anon/authenticated get no direct access.
alter table public.showspace_prototype_versions enable row level security;
alter table public.showspace_audit_log enable row level security;
alter table public.showspace_usage_events enable row level security;

revoke all on table public.showspace_prototype_versions from anon, authenticated;
revoke all on table public.showspace_audit_log from anon, authenticated;
revoke all on table public.showspace_usage_events from anon, authenticated;

grant all on table public.showspace_prototype_versions to service_role;
grant all on table public.showspace_audit_log to service_role;
grant all on table public.showspace_usage_events to service_role;

-- Private Storage bucket for prototype HTML (max 2 MB per object, S-2).
-- No storage.objects policies are added for anon/authenticated, so only the
-- server-side service_role key can read/write objects in this bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'showspace-prototypes',
  'showspace-prototypes',
  false,
  2097152,
  array['text/html']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
