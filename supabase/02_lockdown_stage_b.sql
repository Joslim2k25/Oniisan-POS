-- Stage B: close the open access. RUN ONLY AFTER every POS / kitchen device
-- is signed in with the store account and the new loyalty page is live.
-- After this, the public key alone can only read the menu and use the loyalty page.

do $$
declare r record;
begin
  -- Drop every old "open to everyone" policy (staff keep access via "staff all").
  for r in
    select tablename, policyname from pg_policies
     where schemaname = 'public'
       and policyname in ('allow all', 'Allow public enroll', 'Allow public lookup',
                          'Allow public update', 'Allow public insert', 'Allow public select',
                          'audit insert only')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- Customer digital menu (menu.html) still reads products and categories.
create policy "public menu read" on public.products   for select to anon using (true);
create policy "public menu read" on public.categories for select to anon using (true);

-- PIN / void functions: signed-in staff only.
revoke execute on function
  public.dismiss_void_request(bigint, text), public.has_pos_pin(uuid), public.pending_void_requests(),
  public.request_void(uuid, text, text), public.reserve_or_numbers(integer),
  public.verify_employee_pin(uuid, text), public.verify_manager_pin(text, uuid),
  public.verify_pos_pin(uuid, text), public.void_transaction(uuid, text, text, text, text)
from public, anon;

alter function public.guard_void_change() set search_path = public;
