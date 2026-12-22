create table if not exists public.showspace_prototypes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  project text not null default 'Codex project' check (char_length(project) <= 120),
  description text not null default '' check (char_length(description) <= 500),
  html text not null check (octet_length(html) between 1 and 307200),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz
);

create index if not exists showspace_prototypes_owner_created_idx
  on public.showspace_prototypes (owner_id, created_at desc)
  where revoked_at is null;

create table if not exists public.showspace_api_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null default 'Codex' check (char_length(label) between 1 and 80),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists showspace_api_tokens_owner_created_idx
  on public.showspace_api_tokens (owner_id, created_at desc)
  where revoked_at is null;

alter table public.showspace_prototypes enable row level security;
alter table public.showspace_api_tokens enable row level security;

revoke all on table public.showspace_prototypes from anon, authenticated;
revoke all on table public.showspace_api_tokens from anon, authenticated;
grant all on table public.showspace_prototypes to service_role;
grant all on table public.showspace_api_tokens to service_role;
