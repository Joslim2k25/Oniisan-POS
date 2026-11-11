-- Applied to the live database on 2026-11-11 (migration reserve_or_numbers_allow_100).
-- Allow a tablet to reserve up to 100 OR numbers at once (was 20), so the POS can keep
-- charging for a full day when the database is unreachable. Logic is otherwise unchanged.
CREATE OR REPLACE FUNCTION public.reserve_or_numbers(p_count integer DEFAULT 1)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_max int; v_last int; v_first int;
begin
  if p_count is null or p_count < 1 or p_count > 100 then p_count := 1; end if;
  select last into v_last from or_counter where id = 1 for update;
  select coalesce(max(substring(or_num from 4)::int), 0) into v_max from transactions where or_num ~ '^OR-[0-9]{4,}$' and substring(or_num from 4)::int >= 2000;
  v_first := greatest(coalesce(v_last,0), v_max) + 1;
  update or_counter set last = v_first + p_count - 1 where id = 1;
  return json_build_object('first', v_first, 'count', p_count);
end $function$;
