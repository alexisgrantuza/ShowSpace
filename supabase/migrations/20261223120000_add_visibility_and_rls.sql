-- Phase 2: prototype visibility, sharing defaults, and read policies.
--
-- D-2: single owner + signed-in viewers. "workspace" means any signed-in
-- ShowSpace user; there is no separate team membership table.
-- D-5: new prototypes default to private. Existing prototypes are backfilled
-- to public_link so review links published before this migration keep working.

alter table public.showspace_prototypes
  add column if not exists visibility text;

update public.showspace_prototypes
set visibility = 'public_link'
where visibility is null;

alter table public.showspace_prototypes
  alter column visibility set default 'private',
  alter column visibility set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'showspace_prototypes_visibility_check'
      and conrelid = 'public.showspace_prototypes'::regclass
  ) then
    alter table public.showspace_prototypes
      add constraint showspace_prototypes_visibility_check
      check (visibility in ('private', 'workspace', 'public_link'));
  end if;
end $$;

create index if not exists showspace_prototypes_visibility_created_idx
  on public.showspace_prototypes (visibility, created_at desc)
  where revoked_at is null;

-- The hosted API uses service_role, which bypasses RLS. These policies cover
-- direct PostgREST access with the public anon key or a signed-in Supabase JWT:
--   * anon reads active, unexpired public_link rows only;
--   * authenticated users additionally read active workspace rows and their own
--     rows (any visibility);
--   * writes stay server-only (no insert/update/delete grants).
revoke all on table public.showspace_prototypes from anon, authenticated;
grant select on table public.showspace_prototypes to anon, authenticated;

drop policy if exists showspace_prototypes_public_read on public.showspace_prototypes;
create policy showspace_prototypes_public_read
  on public.showspace_prototypes
  for select
  to anon, authenticated
  using (
    revoked_at is null
    and (expires_at is null or expires_at > now())
    and visibility = 'public_link'
  );

drop policy if exists showspace_prototypes_workspace_read on public.showspace_prototypes;
create policy showspace_prototypes_workspace_read
  on public.showspace_prototypes
  for select
  to authenticated
  using (
    revoked_at is null
    and (expires_at is null or expires_at > now())
    and visibility = 'workspace'
  );

drop policy if exists showspace_prototypes_owner_read on public.showspace_prototypes;
create policy showspace_prototypes_owner_read
  on public.showspace_prototypes
  for select
  to authenticated
  using (owner_id = (select auth.uid()));

-- API tokens remain server-only: no anon/authenticated grants or policies.
