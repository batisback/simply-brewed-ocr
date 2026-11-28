-- Simply Brewed – Phase 2 database schema (PostgreSQL / Supabase)
-- DRAFT for review. Money is stored as integer centavos (bigint).
-- Key controls enforced by the database itself:
--   * one ACTIVE report and one ACTIVE deposit slip per branch + shift date + shift
--     (partial unique indexes; rejected photos are not "active" and do not consume the slot)
--   * the same slip image / bank reference cannot be active on two shifts
--   * staff can only see and submit for their authorised branches (row level security)
--   * financial rows cannot be deleted; changes go through admin functions and are audited

create extension if not exists pgcrypto;

-- ── Reference data ────────────────────────────────────────────────────────────
create table branches (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,              -- e.g. 'T3'
  name        text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table shifts (
  id          smallint primary key,
  code        text not null unique,              -- 'AM', 'PM'
  name        text not null,
  starts_at   time,
  ends_at     time
);

create table banks (
  id          text primary key,                  -- 'BDO', 'SECURITY_BANK'
  name        text not null,
  rules_calibrated boolean not null default false
);

create table bank_accounts (
  id             uuid primary key default gen_random_uuid(),
  bank_id        text not null references banks(id),
  account_number text not null,                  -- restricted: admins only (see RLS)
  account_holder text not null,
  active         boolean not null default true,
  unique (bank_id, account_number)
);

create table branch_bank_accounts (             -- authorised destination accounts per branch
  branch_id       uuid not null references branches(id),
  bank_account_id uuid not null references bank_accounts(id),
  shift_weekdays  smallint[],                     -- weekday of the SHIFT (0=Sun..6=Sat); null = every day
                                                  -- e.g. Fri {5} -> BDO; Sat-Thu {6,0,1,2,3,4} -> Security Bank
  valid_from      date not null default current_date,
  valid_to        date,
  primary key (branch_id, bank_account_id, valid_from)
);

create table bank_formats (                     -- deposit slip formats edited in the app; every version kept
  id          bigint generated always as identity primary key,
  bank_id     text not null references banks(id),
  rules       jsonb not null,                   -- detect / validationBlock / primary / secondary / confirmations
  calibrated  boolean not null default false,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  active      boolean not null default true
);
create unique index one_active_format_per_bank on bank_formats (bank_id) where active;

create table deposit_schedules (                -- configurable deadlines (null branch = default)
  id                 uuid primary key default gen_random_uuid(),
  branch_id          uuid references branches(id),
  shift_id           smallint references shifts(id),
  business_days_after smallint not null default 1,
  cutoff_time        time not null default '15:00',
  closed_weekdays    smallint[] not null default '{0}',  -- 0 = Sunday
  unique nulls not distinct (branch_id, shift_id)
);

create table bank_holidays (
  holiday_date date not null,
  branch_id    uuid references branches(id),     -- null = nationwide
  description  text,
  unique nulls not distinct (holiday_date, branch_id)
);

-- ── Users (linked to Supabase auth.users) ────────────────────────────────────
-- Initially one login per cart (role 'staff') plus named admin/reviewer logins;
-- individual staff logins can be added later without schema changes.
create type user_role as enum ('staff', 'supervisor', 'admin', 'auditor');

create table profiles (
  user_id    uuid primary key references auth.users(id),
  full_name  text not null,
  role       user_role not null default 'staff',
  active     boolean not null default true
);

create table user_branches (
  user_id   uuid not null references profiles(user_id),
  branch_id uuid not null references branches(id),
  primary key (user_id, branch_id)
);

-- ── Shift financial record: exactly one per branch + date + shift ────────────
create type recon_status as enum (
  'awaiting_eos_report', 'awaiting_deposit_slip', 'matched', 'amount_discrepancy',
  'incorrect_bank_account', 'ocr_verification_required', 'duplicate_submission_detected',
  'overdue_deposit', 'manually_reviewed', 'correction_required');

create table shift_records (
  id                     uuid primary key default gen_random_uuid(),
  branch_id              uuid not null references branches(id),
  shift_date             date not null,
  shift_id               smallint not null references shifts(id),
  expected_deposit       bigint,          -- centavos, from the active EOS report
  actual_deposit         bigint,          -- centavos, from the active deposit slip
  difference             bigint generated always as (actual_deposit - expected_deposit) stored,
  status                 recon_status not null default 'awaiting_eos_report',
  deposit_deadline       timestamptz,
  status_updated_at      timestamptz not null default now(),
  created_at             timestamptz not null default now(),
  unique (branch_id, shift_date, shift_id)       -- created with INSERT ... ON CONFLICT DO NOTHING
);

-- ── Submissions (every photo, including rejected ones) ───────────────────────
create type submission_state as enum ('rejected', 'needs_review', 'accepted', 'superseded');

create table eos_reports (
  id               uuid primary key default gen_random_uuid(),
  shift_record_id  uuid not null references shift_records(id),
  submitted_by     uuid not null references profiles(user_id),
  submitted_at     timestamptz not null default now(),   -- server time, never client time
  state            submission_state not null,
  cash_sales       bigint,
  gcash_sales      bigint,
  meal_stubs       bigint,
  other_payments   bigint,
  expenses         bigint,
  total_sales      bigint,
  cashbox_balance  bigint,
  expected_deposit bigint,
  image_path       text not null,                -- private storage object
  image_sha256     text not null,
  raw_ocr          jsonb not null,               -- original Vision response, never modified
  extraction       jsonb not null,               -- parser output incl. issues
  superseded_by    uuid references eos_reports(id)
);
create unique index one_active_eos_per_shift on eos_reports (shift_record_id)
  where state in ('accepted', 'needs_review');

create table deposit_slips (
  id                   uuid primary key default gen_random_uuid(),
  shift_record_id      uuid not null references shift_records(id),
  submitted_by         uuid not null references profiles(user_id),
  submitted_at         timestamptz not null default now(),
  state                submission_state not null,
  bank_id              text references banks(id),
  deposit_amount       bigint,
  bank_deposit_date    date,
  bank_deposit_time    time,
  destination_account  text,
  bank_account_id      uuid references bank_accounts(id),
  transaction_ref      text,
  image_path           text not null,
  image_sha256         text not null,
  image_dhash          bit(64),
  raw_ocr              jsonb not null,
  extraction           jsonb not null,
  superseded_by        uuid references deposit_slips(id)
);
create unique index one_active_slip_per_shift on deposit_slips (shift_record_id)
  where state in ('accepted', 'needs_review');
create unique index slip_image_used_once on deposit_slips (image_sha256)
  where state in ('accepted', 'needs_review');
create unique index slip_reference_used_once on deposit_slips (bank_id, transaction_ref)
  where transaction_ref is not null and state in ('accepted', 'needs_review');
create unique index slip_validation_used_once on deposit_slips (bank_id, bank_deposit_date, bank_deposit_time, deposit_amount)
  where bank_deposit_time is not null and state in ('accepted', 'needs_review');
-- Combined deposits are not allowed (decided 28 Nov 2026): one slip per shift.

-- ── Audit trail (append-only) ────────────────────────────────────────────────
create table audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  user_id      uuid,
  action       text not null,              -- insert / update / correction / review / export
  table_name   text not null,
  record_id    uuid,
  old_value    jsonb,
  new_value    jsonb,
  reason       text
);

create or replace function audit_row() returns trigger language plpgsql security definer as $$
begin
  insert into audit_log (user_id, action, table_name, record_id, old_value, new_value, reason)
  values (auth.uid(), lower(tg_op), tg_table_name,
          case when tg_table_name = 'bank_formats' then null else coalesce(new.id, old.id)::text::uuid end,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          current_setting('app.change_reason', true));
  return coalesce(new, old);
end $$;

create trigger audit_shift_records  after insert or update or delete on shift_records  for each row execute function audit_row();
create trigger audit_eos_reports    after insert or update or delete on eos_reports    for each row execute function audit_row();
create trigger audit_deposit_slips  after insert or update or delete on deposit_slips  for each row execute function audit_row();
create trigger audit_bank_accounts  after insert or update or delete on bank_accounts  for each row execute function audit_row();
create trigger audit_bank_formats   after insert or update or delete on bank_formats   for each row execute function audit_row();

-- No one deletes financial rows or audit entries (corrections supersede instead).
create or replace function forbid_delete() returns trigger language plpgsql as $$
begin raise exception 'Deleting % rows is not allowed', tg_table_name; end $$;
create trigger no_delete_eos   before delete on eos_reports   for each row execute function forbid_delete();
create trigger no_delete_slips before delete on deposit_slips for each row execute function forbid_delete();
create trigger no_delete_recs  before delete on shift_records for each row execute function forbid_delete();
create trigger no_change_audit before update or delete on audit_log for each row execute function forbid_delete();

-- ── Row level security (sketch) ──────────────────────────────────────────────
-- Staff write nothing directly: submissions are inserted by the processing Edge
-- Function (service role) after it checks the user's branch authorisation.
alter table shift_records  enable row level security;
alter table eos_reports    enable row level security;
alter table deposit_slips  enable row level security;
alter table bank_accounts  enable row level security;
alter table audit_log      enable row level security;

create or replace function is_admin() returns boolean language sql stable as $$
  select exists (select 1 from profiles where user_id = auth.uid() and active and role in ('admin', 'auditor'));
$$;
create or replace function can_see_branch(b uuid) returns boolean language sql stable as $$
  select is_admin() or exists (select 1 from user_branches ub join profiles p using (user_id)
                               where ub.user_id = auth.uid() and ub.branch_id = b and p.active);
$$;

create policy read_records on shift_records for select using (can_see_branch(branch_id));
create policy read_eos on eos_reports for select using (
  exists (select 1 from shift_records r where r.id = shift_record_id and can_see_branch(r.branch_id)));
create policy read_slips on deposit_slips for select using (
  exists (select 1 from shift_records r where r.id = shift_record_id and can_see_branch(r.branch_id)));
create policy admin_accounts on bank_accounts for select using (is_admin());
create policy admin_audit on audit_log for select using (is_admin());
-- Storage: private bucket 'documents', path '<branch_code>/<shift_date>/<uuid>.jpg';
-- read access via short-lived signed URLs generated after the same branch check.
