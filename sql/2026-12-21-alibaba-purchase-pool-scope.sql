begin;
set local lock_timeout='3s';
alter table public.alibaba_sync_runs add column if not exists query_scope text not null default 'all';
create or replace function public.start_alibaba_pool_sync(p_actor uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_run uuid; v_role text; v_limit integer;
begin
  -- NULL is reserved for the private SQL cron job. HTTP callers cannot select it.
  if p_actor is not null then
    select logistics_role into v_role from public.alibaba_logistics_users
    where user_id=p_actor and enabled and logistics_role in ('owner','admin','buyer');
    if not found then raise exception 'Forbidden' using errcode='42501'; end if;
  end if;
  if not public.alibaba_sync_mode_enabled(p_actor) then raise exception 'Sync paused' using errcode='55000'; end if;
  select record_limit into v_limit from public.alibaba_sync_control where id;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('alibaba-sync-run',0)) then
    raise exception 'Sync busy' using errcode='55P03';
  end if;
  select id into v_run from public.alibaba_sync_runs where state='running';
  if v_run is not null then
    if exists(select 1 from public.alibaba_sync_runs where id=v_run and
      (record_limit is distinct from v_limit or actor_id is distinct from p_actor or actor_role is distinct from v_role or query_scope <> 'purchase_pool')) then
      raise exception 'Existing run uses another synchronization scope' using errcode='55P03';
    end if;
    -- Buyers may not inspect another user's run; owner/admin/cron can reuse it.
    if p_actor is not null and v_role='buyer' and not exists(select 1 from public.alibaba_sync_runs where id=v_run and actor_id=p_actor) then
      raise exception 'Another synchronization is running' using errcode='55P03';
    end if;
    perform public.dispatch_alibaba_sync(v_run);
    return jsonb_build_object('protocol',2,'runId',v_run,'state',(select state from public.alibaba_sync_runs where id=v_run),'recordLimit',(select record_limit from public.alibaba_sync_runs where id=v_run));
  end if;
  insert into public.alibaba_sync_runs(actor_id,record_limit,actor_role,query_scope) values(p_actor,v_limit,v_role,'purchase_pool') returning id into v_run;
  insert into public.alibaba_sync_jobs(run_id,record_id,link_version)
  select v_run,l.purchase_record_id,l.version
  from public.alibaba_purchase_links l
  join public.purchase_records p on p.id=l.purchase_record_id
  join public.alibaba_purchase_access a on a.purchase_record_id=l.purchase_record_id and a.account_code=l.account_code
  join public.alibaba_logistics_users u on u.user_id=a.user_id and u.account_code=a.account_code and u.enabled
  join auth.users au on au.id=u.user_id and au.deleted_at is null
  left join public.purchase_logistics_summaries s on s.purchase_record_id=l.purchase_record_id and s.link_version=l.version
  where cardinality(l.order_ids)>0 and cardinality(l.order_ids)<=3
    and p.pool_status = 'submitted_to_pool' and p.status<>'cancelled'
    and p.assigned_buyer_name=u.buyer_name and lower(trim(p.assigned_buyer_email))=lower(trim(au.email))
    and (p_actor is null or v_role in ('owner','admin') or a.user_id=p_actor)
    and public.alibaba_approved_fulfillment_context(l.purchase_record_id,l.version) is distinct from 'buyer_pickup'
    and (p_actor is not null or not public.alibaba_courier_retry_blocked(l.purchase_record_id,l.version))
    -- Manual refresh includes signed courier records, but not confirmed self-pickup.
    -- Cron stops querying current signed snapshots; failed/unknown records retry.
    and (p_actor is not null or (not (coalesce(s.status,'unknown') in ('signed','returned_signed') and s.signed_at is not null)
      ))
  order by l.purchase_record_id limit v_limit;
  perform public.dispatch_alibaba_sync(v_run);
  return jsonb_build_object('protocol',2,'runId',v_run,'state',(select state from public.alibaba_sync_runs where id=v_run),'recordLimit',v_limit);
end $$;

create or replace function public.start_alibaba_pool_sync_v2(p_actor uuid,p_expected_limit integer default 5) returns jsonb
language plpgsql security definer set search_path='' as $$ declare v_limit integer; begin
 if p_actor is null then raise exception 'Actor required' using errcode='42501'; end if;
 select record_limit into v_limit from public.alibaba_sync_control where id for share;
 if v_limit is distinct from p_expected_limit then raise exception 'Sync mode changed' using errcode='22023'; end if;
 return public.start_alibaba_pool_sync(p_actor);
end $$;
create or replace function public.alibaba_pool_sync_progress_v2(p_actor uuid,p_run uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ begin
 if not exists(select 1 from public.alibaba_sync_runs where id=p_run and query_scope='purchase_pool') then
 raise exception 'Wrong synchronization scope' using errcode='42501'; end if;
 return public.alibaba_sync_progress_v2(p_actor,p_run);
end $$;
revoke all on function public.start_alibaba_pool_sync(uuid), public.start_alibaba_pool_sync_v2(uuid,integer), public.alibaba_pool_sync_progress_v2(uuid,uuid) from public,anon,authenticated;
grant execute on function public.start_alibaba_pool_sync_v2(uuid,integer), public.alibaba_pool_sync_progress_v2(uuid,uuid) to service_role;
-- Prevent the global entry point from reusing a running pool-only batch.
do $migration$ declare v_sql text; v_old text := 'actor_role is distinct from v_role)'; begin
 v_sql := pg_get_functiondef('public.start_alibaba_sync(uuid)'::regprocedure);
 if strpos(v_sql,v_old)=0 then raise exception 'Unexpected global start function; migration aborted'; end if;
 v_sql := replace(v_sql,v_old,'actor_role is distinct from v_role or query_scope <> ''all'')');
 execute v_sql;
end $migration$;
commit;
