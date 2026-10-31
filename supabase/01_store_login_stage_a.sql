-- Stage A: add store-login access ALONGSIDE the existing open policies.
-- Safe to run while the POS is live: nothing that works today stops working.

-- 1. Who counts as staff: Supabase Auth users listed here (one row per store device account).
create table if not exists public.store_members (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  label      text,
  created_at timestamptz not null default now()
);
alter table public.store_members enable row level security;
-- No policies on purpose: only is_staff() (security definer) reads it.

create or replace function public.is_staff()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.store_members where user_id = auth.uid());
$$;
revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- 2. Staff policy on every table the staff pages use.
do $$
declare t text;
begin
  foreach t in array array[
    'app_settings','cash_declarations','categories','daily_inventory_snapshot','daily_reports',
    'employee_schedules','employees','expense_audit','expenses','holidays','inventory',
    'inventory_transactions','loyalty_customers','loyalty_transactions','ot_approvals',
    'payroll','payroll_records','product_ingredients','products','sm_rental','time_records',
    'transactions'
    -- employee_sessions intentionally left out: it has no policy today (app calls to it
    -- already fail silently), and enabling it now could change login behaviour.
  ] loop
    execute format('drop policy if exists "staff all" on public.%I', t);
    execute format(
      'create policy "staff all" on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())', t);
  end loop;
end $$;

-- 3. Customer loyalty page: look up / sign up by phone without reading the whole table.
create or replace function public.loyalty_normalize_phone(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when x like '+63%' then '0' || substr(x, 4)
    when x like '63%' and length(x) = 12 then '0' || substr(x, 3)
    when x not like '0%' then '0' || x
    else x end
  from (select regexp_replace(coalesce(p, ''), '[\s\-]', '', 'g') as x) s;
$$;

create or replace function public.loyalty_lookup(p_phone text)
returns json
language plpgsql stable security definer
set search_path = public
as $$
declare
  ph text := public.loyalty_normalize_phone(p_phone);
  c  public.loyalty_customers;
begin
  select * into c from public.loyalty_customers
   where phone in (ph, substr(ph, 2), '+63' || substr(ph, 2), '63' || substr(ph, 2))
   order by created_at limit 1;
  if c.id is null then return null; end if;
  return json_build_object(
    'name', c.name, 'phone', c.phone, 'birthday', c.birthday,
    'rebate_earned', coalesce(c.rebate_earned, 0), 'rebate_used', coalesce(c.rebate_used, 0),
    'transactions', coalesce((
      select json_agg(json_build_object(
               'created_at', t.created_at, 'type', t.type,
               'rebate_earned', t.rebate_earned, 'rebate_redeemed', t.rebate_redeemed)
             order by t.created_at desc)
        from (select * from public.loyalty_transactions
               where customer_id = c.id order by created_at desc limit 20) t), '[]'::json));
end $$;

create or replace function public.loyalty_signup(p_name text, p_phone text, p_birthday date default null)
returns json
language plpgsql volatile security definer
set search_path = public
as $$
declare ph text := public.loyalty_normalize_phone(p_phone);
begin
  if coalesce(trim(p_name), '') = '' then
    return json_build_object('ok', false, 'error', 'name_required');
  end if;
  if ph !~ '^0[0-9]{10}$' then
    return json_build_object('ok', false, 'error', 'invalid_phone');
  end if;
  if exists (select 1 from public.loyalty_customers where phone = ph) then
    return json_build_object('ok', false, 'error', 'already_enrolled');
  end if;
  insert into public.loyalty_customers (name, phone, birthday, rebate_earned, rebate_used, total_spent)
  values (left(trim(p_name), 120), ph, p_birthday, 0, 0, 0);
  return json_build_object('ok', true);
end $$;

revoke all on function public.loyalty_lookup(text), public.loyalty_signup(text, text, date) from public;
grant execute on function public.loyalty_lookup(text), public.loyalty_signup(text, text, date) to anon, authenticated;

-- 4. Let signed-in staff call the existing PIN / void functions (anon keeps access until Stage B).
grant execute on function
  public.dismiss_void_request(bigint, text), public.has_pos_pin(uuid), public.pending_void_requests(),
  public.request_void(uuid, text, text), public.reserve_or_numbers(integer),
  public.verify_employee_pin(uuid, text), public.verify_manager_pin(text, uuid),
  public.verify_pos_pin(uuid, text), public.void_transaction(uuid, text, text, text, text)
to authenticated;
