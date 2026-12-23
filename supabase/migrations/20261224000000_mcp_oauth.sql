-- MCP OAuth bridge (R-2a..R-2e).
--
-- ShowSpace is the OAuth 2.1 authorization server for its own /mcp resource.
-- Supabase Auth stays the login/consent identity; these tables hold only
-- hashed codes/tokens (SHA-256), short-lived authorization codes, and the
-- per-user grants shown in the token manager.
--
-- All four tables are server-only: RLS is enabled, anon/authenticated have no
-- direct access, and the hosted API uses service_role (which bypasses RLS).

create table if not exists public.showspace_oauth_clients (
  client_id text primary key,
  client_name text not null,
  redirect_uris jsonb not null,
  token_endpoint_auth_method text not null default 'none'
    check (token_endpoint_auth_method = 'none'),
  grant_types jsonb not null default '["authorization_code","refresh_token"]'::jsonb,
  response_types jsonb not null default '["code"]'::jsonb,
  scope text not null default 'mcp:tools',
  client_uri text,
  logo_uri text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.showspace_oauth_grants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null,
  client_name text,
  scope text not null default 'mcp:tools',
  resource text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create index if not exists showspace_oauth_grants_owner_created_idx
  on public.showspace_oauth_grants (owner_id, created_at desc);

create index if not exists showspace_oauth_grants_client_idx
  on public.showspace_oauth_grants (client_id);

create index if not exists showspace_oauth_grants_expires_idx
  on public.showspace_oauth_grants (expires_at);

create table if not exists public.showspace_oauth_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  client_id text not null,
  client_name text,
  redirect_uri text not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  scope text not null default 'mcp:tools',
  resource text not null,
  code_challenge text not null,
  code_challenge_method text not null default 'S256'
    check (code_challenge_method = 'S256'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists showspace_oauth_codes_owner_idx
  on public.showspace_oauth_codes (owner_id);

create index if not exists showspace_oauth_codes_expires_idx
  on public.showspace_oauth_codes (expires_at);

create index if not exists showspace_oauth_codes_used_idx
  on public.showspace_oauth_codes (used_at);

create table if not exists public.showspace_oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null references public.showspace_oauth_grants (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null,
  token_hash text not null unique,
  token_type text not null check (token_type in ('access', 'refresh')),
  scope text not null default 'mcp:tools',
  resource text not null,
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists showspace_oauth_tokens_grant_idx
  on public.showspace_oauth_tokens (grant_id);

create index if not exists showspace_oauth_tokens_owner_idx
  on public.showspace_oauth_tokens (owner_id);

create index if not exists showspace_oauth_tokens_expires_idx
  on public.showspace_oauth_tokens (expires_at);

create index if not exists showspace_oauth_tokens_revoked_idx
  on public.showspace_oauth_tokens (revoked_at);

alter table public.showspace_oauth_clients enable row level security;
alter table public.showspace_oauth_grants enable row level security;
alter table public.showspace_oauth_codes enable row level security;
alter table public.showspace_oauth_tokens enable row level security;

revoke all on table public.showspace_oauth_clients from anon, authenticated;
revoke all on table public.showspace_oauth_grants from anon, authenticated;
revoke all on table public.showspace_oauth_codes from anon, authenticated;
revoke all on table public.showspace_oauth_tokens from anon, authenticated;

grant all on table public.showspace_oauth_clients to service_role;
grant all on table public.showspace_oauth_grants to service_role;
grant all on table public.showspace_oauth_codes to service_role;
grant all on table public.showspace_oauth_tokens to service_role;

-- Audit entries created by OAuth token issuance/rotation use actor_type 'oauth'
-- with the grant id as actor_id.
alter table public.showspace_audit_log
  drop constraint if exists showspace_audit_log_actor_type_check;

alter table public.showspace_audit_log
  add constraint showspace_audit_log_actor_type_check
  check (actor_type in ('session', 'token', 'oauth', 'system'));
