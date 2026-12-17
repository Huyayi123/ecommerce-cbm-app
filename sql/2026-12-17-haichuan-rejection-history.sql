-- Preserve the original submission and review even after warehouse lot deletion.
alter table public.haichuan_loading_batches add column if not exists rejected_items jsonb;

create or replace function public.archive_haichuan_rejection()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'rejected' then
    raise exception '已退回批次不可覆盖，请新建批次提交';
  end if;
  if new.status = 'rejected' then
    select jsonb_agg(to_jsonb(i) order by i.created_at, i.id)
    into new.rejected_items
    from public.haichuan_loading_items i where i.batch_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists archive_haichuan_rejection on public.haichuan_loading_batches;
update public.haichuan_loading_batches b
set rejected_items = (select jsonb_agg(to_jsonb(i) order by i.created_at, i.id)
  from public.haichuan_loading_items i where i.batch_id = b.id)
where b.status = 'rejected' and b.rejected_items is null;

create trigger archive_haichuan_rejection before update on public.haichuan_loading_batches
for each row execute function public.archive_haichuan_rejection();
