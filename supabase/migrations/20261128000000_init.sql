-- Simply Brewed – shift sales and deposit reconciliation
-- Money is stored as integer centavos (bigint). Business dates are Manila dates.
--
-- Controls enforced by the database itself:
--   * one ACTIVE report and one ACTIVE deposit slip per branch + shift date + shift
--   * the same slip image, bank reference, or bank validation (date+time+amount) cannot be active twice
--   * photos rejected for quality are kept but never occupy the shift slot
--   * staff (cart logins) only see their own branches; bank account numbers are admin-only
--   * submissions and shift records cannot be deleted; every change is written to audit_log

create extension if not exists pgcrypto;

-- ── People ───────────────────────────────────────────────────────────────────
create table public.profiles (
  user_id      uuid primary key references auth.users(id) on delete restrict,
  display_name text not null,
  role         text not null default 'cart' check (role in ('admin', 'reviewer', 'cart')),
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

create table public.branches (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique check (code ~ '^[A-Z0-9-]{1,12}$'),
  name       text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.user_branches (
  user_id   uuid not null references public.profiles(user_id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  primary key (user_id, branch_id)
);

create table public.shifts (
  code       text primary key check (code ~ '^[A-Z0-9]{1,6}$'),
  name       text not null,
  sort_order smallint not null default 0,
  active     boolean not null default true
);

-- ── Banks ────────────────────────────────────────────────────────────────────
create table public.bank_formats (            -- deposit slip formats, edited in the admin site
  id          text primary key check (id ~ '^[A-Z0-9_]{2,30}$'),
  name        text not null,
  rules       jsonb not null default '{}',     -- detect, validationBlock, primary, secondary, confirmations, requireCrossCheck
  calibrated  boolean not null default false,
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);

create table public.bank_format_versions (     -- every saved version, for audit and rollback
  id         bigint generated always as identity primary key,
  bank_id    text not null references public.bank_formats(id),
  name       text not null,
  rules      jsonb not null,
  calibrated boolean not null,
  saved_at   timestamptz not null default now(),
  saved_by   uuid
);

create table public.bank_accounts (            -- sensitive: admins only
  id             uuid primary key default gen_random_uuid(),
  bank_id        text not null references public.bank_formats(id),
  account_number text not null,
  holder         text not null,
  active         boolean not null default true,
  unique (bank_id, account_number)
);

create table public.account_assignments (      -- which account a branch deposits to, by SHIFT weekday
  id              uuid primary key default gen_random_uuid(),
  bank_account_id uuid not null references public.bank_accounts(id),
  branch_id       uuid references public.branches(id),   -- null = all branches
  shift_weekdays  smallint[] check (shift_weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),  -- 0=Sun; null = every day
  active          boolean not null default true
);

-- ── Settings ─────────────────────────────────────────────────────────────────
create table public.settings (                 -- eos, deposit, reconciliation, depositSchedule, imageQuality, duplicates, bankFormats, dateOrder
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.holidays (                 -- banks closed (deposit deadlines skip these)
  holiday_date date primary key,
  name         text not null
);

-- ── Shift records and submissions ───────────────────────────────────────────
create table public.shift_records (
  id              uuid primary key default gen_random_uuid(),
  branch_id       uuid not null references public.branches(id),
  shift_date      date not null,
  shift_code      text not null references public.shifts(code),
  expected_deposit bigint,
  actual_deposit   bigint,
  difference       bigint generated always as (actual_deposit - expected_deposit) stored,
  status          text not null default 'awaiting_deposit_slip',
  deadline        timestamptz,
  notes           jsonb not null default '[]',
  review_note     text,
  reviewed_by     uuid references public.profiles(user_id),
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (branch_id, shift_date, shift_code)
);
create index shift_records_date on public.shift_records (shift_date desc);
create index shift_records_status on public.shift_records (status);

create table public.submissions (              -- every photo, including rejected ones
  id             uuid primary key default gen_random_uuid(),
  record_id      uuid references public.shift_records(id),   -- null for photos rejected before linking
  doc_type       text not null check (doc_type in ('eos', 'deposit')),
  branch_id      uuid not null references public.branches(id),
  shift_date     date not null,
  shift_code     text not null references public.shifts(code),
  state          text not null check (state in ('accepted', 'review', 'rejected', 'duplicate', 'duplicate_attempt', 'superseded')),
  submitted_by   uuid not null references public.profiles(user_id),
  submitted_at   timestamptz not null default now(),   -- server time
  image_path     text,
  image_sha256   text,
  image_dhash    text,
  client_quality jsonb,
  ocr            jsonb,                  -- raw Vision response, never modified
  result         jsonb not null,         -- parsed values, issues, outcome
  amount         bigint,                 -- report: expected deposit; slip: validated amount
  bank_id        text,
  deposit_date   date,
  deposit_time   time,
  reference      text,
  fingerprints   text[] not null default '{}',
  superseded_by  uuid references public.profiles(user_id),
  superseded_at  timestamptz
);
create index submissions_record on public.submissions (record_id);
create index submissions_branch_date on public.submissions (branch_id, shift_date desc);
create index submissions_fingerprints on public.submissions using gin (fingerprints);
create unique index one_active_doc_per_shift on public.submissions (record_id, doc_type)
  where state in ('accepted', 'review');
create unique index slip_image_once on public.submissions (image_sha256)
  where doc_type = 'deposit' and state in ('accepted', 'review') and image_sha256 is not null;
create unique index slip_reference_once on public.submissions (bank_id, reference)
  where doc_type = 'deposit' and state in ('accepted', 'review') and reference is not null;
create unique index slip_validation_once on public.submissions (bank_id, deposit_date, deposit_time, amount)
  where doc_type = 'deposit' and state in ('accepted', 'review') and deposit_time is not null;

create table public.samples (                  -- photos uploaded in bulk for testing/calibration
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('eos', 'deposit')),
  label        text,
  bank_id      text,
  branch_id    uuid references public.branches(id),
  shift_date   date,
  shift_code   text,
  image_path   text,
  image_sha256 text,
  ocr          jsonb not null,
  result       jsonb not null,
  expected     jsonb,                    -- correct values entered by an admin (ground truth)
  uploaded_by  uuid references public.profiles(user_id),
  created_at   timestamptz not null default now()
);

-- ── Audit trail (append-only) ────────────────────────────────────────────────
create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  action     text not null,
  table_name text not null,
  row_key    text,
  old_value  jsonb,
  new_value  jsonb,
  reason     text
);

create or replace function public.audit_row() returns trigger language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
begin
  -- Keep audit rows small: never copy raw OCR into the log.
  o := o - 'ocr'; n := n - 'ocr';
  insert into public.audit_log (user_id, action, table_name, row_key, old_value, new_value, reason)
  values (auth.uid(), lower(tg_op), tg_table_name,
          coalesce(n->>'id', o->>'id', n->>'key', o->>'key', n->>'code', o->>'code', n->>'user_id', o->>'user_id', n->>'holiday_date', o->>'holiday_date'),
          o, n, nullif(current_setting('app.change_reason', true), ''));
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['profiles','branches','user_branches','shifts','bank_formats','bank_accounts','account_assignments','settings','holidays','shift_records','submissions','samples']
  loop
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I for each row execute function public.audit_row()', t);
  end loop;
end $$;

create or replace function public.forbid_delete() returns trigger language plpgsql as $$
begin raise exception 'Deleting % rows is not allowed', tg_table_name; end $$;
create trigger no_delete before delete on public.submissions   for each row execute function public.forbid_delete();
create trigger no_delete before delete on public.shift_records for each row execute function public.forbid_delete();
create trigger no_change before update or delete on public.audit_log for each row execute function public.forbid_delete();

-- Raw OCR and the original photo of a submission can never be altered.
create or replace function public.protect_originals() returns trigger language plpgsql as $$
begin
  if new.ocr is distinct from old.ocr or new.image_path is distinct from old.image_path
     or new.image_sha256 is distinct from old.image_sha256 or new.submitted_at is distinct from old.submitted_at
     or new.submitted_by is distinct from old.submitted_by then
    raise exception 'Original photo, OCR and submission details cannot be changed';
  end if;
  return new;
end $$;
create trigger protect_originals before update on public.submissions for each row execute function public.protect_originals();

-- Keep a version history of bank formats.
create or replace function public.stamp_bank_format() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger stamp_bank_format before insert or update on public.bank_formats for each row execute function public.stamp_bank_format();
create or replace function public.version_bank_format() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.bank_format_versions (bank_id, name, rules, calibrated, saved_by) values (new.id, new.name, new.rules, new.calibrated, auth.uid());
  return null;
end $$;
create trigger version_bank_format after insert or update on public.bank_formats for each row execute function public.version_bank_format();

-- ── Role helpers ─────────────────────────────────────────────────────────────
create or replace function public.my_role() returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where user_id = auth.uid() and active;
$$;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false);
$$;
create or replace function public.is_reviewer() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('admin', 'reviewer'), false);
$$;
create or replace function public.can_see_branch(b uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.is_reviewer() or exists (
    select 1 from public.user_branches ub join public.profiles p using (user_id)
    where ub.user_id = auth.uid() and ub.branch_id = b and p.active);
$$;

-- ── Row level security ───────────────────────────────────────────────────────
alter table public.profiles             enable row level security;
alter table public.branches             enable row level security;
alter table public.user_branches        enable row level security;
alter table public.shifts               enable row level security;
alter table public.bank_formats         enable row level security;
alter table public.bank_format_versions enable row level security;
alter table public.bank_accounts        enable row level security;
alter table public.account_assignments  enable row level security;
alter table public.settings             enable row level security;
alter table public.holidays             enable row level security;
alter table public.shift_records        enable row level security;
alter table public.submissions          enable row level security;
alter table public.samples              enable row level security;
alter table public.audit_log            enable row level security;

-- Everyone signed in can read the reference data the apps need.
create policy read_all on public.branches     for select to authenticated using (public.my_role() is not null);
create policy read_all on public.shifts       for select to authenticated using (public.my_role() is not null);
create policy read_all on public.bank_formats for select to authenticated using (public.my_role() is not null);
create policy read_all on public.settings     for select to authenticated using (public.my_role() is not null);
create policy read_all on public.holidays     for select to authenticated using (public.my_role() is not null);
-- Admins maintain them.
create policy admin_write on public.branches     for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.shifts       for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.bank_formats for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.settings     for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_write on public.holidays     for all to authenticated using (public.is_admin()) with check (public.is_admin());
-- Bank accounts and assignments: admins only (the Edge Function uses the service role).
create policy admin_all on public.bank_accounts       for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.account_assignments for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_read on public.bank_format_versions for select to authenticated using (public.is_reviewer());
create policy admin_read on public.audit_log            for select to authenticated using (public.is_admin());
-- Profiles and branch access.
create policy own_or_admin on public.profiles      for select to authenticated using (user_id = auth.uid() or public.is_reviewer());
create policy admin_write  on public.profiles      for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy own_or_admin on public.user_branches for select to authenticated using (user_id = auth.uid() or public.is_reviewer());
create policy admin_write  on public.user_branches for all    to authenticated using (public.is_admin()) with check (public.is_admin());
-- Financial records: read by branch; written only by the Edge Function (service role) and review_record().
create policy by_branch on public.shift_records for select to authenticated using (public.can_see_branch(branch_id));
create policy by_branch on public.submissions   for select to authenticated using (public.can_see_branch(branch_id));
create policy reviewers on public.samples       for all    to authenticated using (public.is_reviewer()) with check (public.is_reviewer());

-- ── Review by an administrator (with mandatory reason, audited) ─────────────
create or replace function public.review_record(p_record uuid, p_status text, p_note text,
                                                p_expected bigint default null, p_actual bigint default null)
returns public.shift_records language plpgsql security definer set search_path = public as $$
declare r public.shift_records;
begin
  if not public.is_reviewer() then raise exception 'Only reviewers can review records'; end if;
  if p_status not in ('manually_reviewed', 'correction_required') then raise exception 'Invalid review status'; end if;
  if coalesce(length(trim(p_note)), 0) < 3 then raise exception 'A reason is required'; end if;
  perform set_config('app.change_reason', p_note, true);
  update public.shift_records set
    status = p_status,
    expected_deposit = coalesce(p_expected, expected_deposit),
    actual_deposit = coalesce(p_actual, actual_deposit),
    review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
  where id = p_record returning * into r;
  if r.id is null then raise exception 'Record not found'; end if;
  return r;
end $$;
revoke all on function public.review_record from public, anon;
grant execute on function public.review_record to authenticated;

-- ── Private photo storage ────────────────────────────────────────────────────
insert into storage.buckets (id, name, public) values ('documents', 'documents', false)
on conflict (id) do nothing;
-- Uploads happen only through the Edge Function (service role). Reviewers can view photos.
create policy reviewers_read_documents on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.is_reviewer());
