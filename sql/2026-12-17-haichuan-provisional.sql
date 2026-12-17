-- Apply after partial receipts and rejection history. One transaction.
begin;

create table if not exists public.hc_receipts (
  id text primary key check (id like 'tmp-_%'),
  barcode text not null check (barcode <> ''),
  raw_barcode text not null,
  cartons integer not null check (cartons > 0),
  remaining integer not null check (remaining between 0 and cartons),
  reserved integer not null default 0 check (reserved between 0 and remaining),
  photos text[] not null default '{}',
  note text not null default '',
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  claimed_at timestamptz,
  claimed_by uuid,
  inbound_id text unique references public.haichuan_inbound_items(id),
  auto_claim boolean not null default false
);
create index if not exists hc_open_barcode on public.hc_receipts(barcode) where claimed_at is null;

create table if not exists public.hc_allocations (
  id text primary key default ('tmp-' || gen_random_uuid()) check (id like 'tmp-_%'),
  receipt_id text not null references public.hc_receipts(id),
  batch_id text not null references public.haichuan_loading_batches(id),
  requested integer not null check (requested > 0),
  approved integer check (approved >= 0),
  note text not null default '',
  unique(batch_id, receipt_id)
);
create index if not exists hc_allocations_receipt on public.hc_allocations(receipt_id);

alter table public.hc_receipts enable row level security;
alter table public.hc_allocations enable row level security;
revoke all on public.hc_receipts, public.hc_allocations from public, anon, authenticated;
grant select on public.hc_receipts, public.hc_allocations to authenticated;
drop policy if exists hc_read on public.hc_receipts;
create policy hc_read on public.hc_receipts for select to authenticated
  using (public.is_admin() or public.is_haichuan_logistics());
drop policy if exists hc_read on public.hc_allocations;
create policy hc_read on public.hc_allocations for select to authenticated
  using (public.is_admin() or public.is_haichuan_logistics());

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('hc-photos','hc-photos',false,12582912,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists hc_photo_read on storage.objects;
create policy hc_photo_read on storage.objects for select to authenticated using (
  bucket_id='hc-photos' and (public.is_admin() or public.is_haichuan_logistics())
);
drop policy if exists hc_photo_upload on storage.objects;
create policy hc_photo_upload on storage.objects for insert to authenticated with check (
  bucket_id='hc-photos' and split_part(name,'/',1)=auth.uid()::text
  and (public.is_admin() or public.is_haichuan_logistics())
);

create or replace function public.hc_can_receive(p_barcode text)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (public.is_admin() or public.is_haichuan_logistics()) is true
    and not exists(select from public.haichuan_inbound_items i
      where i.status='pending_receipt' and (upper(btrim(i.sku))=upper(btrim(p_barcode))
        or exists(select from jsonb_array_elements(i.product_details) d
          where upper(btrim(d->>'sku'))=upper(btrim(p_barcode)))));
$$;
revoke all on function public.hc_can_receive(text) from public,anon;
grant execute on function public.hc_can_receive(text) to authenticated;

create or replace function public.hc_receive(
  p_id text,p_barcode text,p_cartons integer,p_photos text[],p_note text
) returns text language plpgsql security definer set search_path='' as $$
declare
  code text := upper(regexp_replace(p_barcode,'^[[:space:]]+|[[:space:]]+$','','g'));
begin
  if auth.uid() is null or (public.is_admin() or public.is_haichuan_logistics()) is not true
    then raise exception '无权暂收'; end if;
  if coalesce(code,'')='' or coalesce(p_cartons,0)<1 then raise exception '请输入条码及正整数件数'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id, 1));
  if exists(select from public.hc_receipts where id=p_id) then
    if exists(select from public.hc_receipts where id=p_id and created_by=auth.uid()
      and barcode=code and cartons=p_cartons and photos=coalesce(p_photos,'{}') and note=coalesce(p_note,''))
      then return p_id; end if;
    raise exception '暂收单号已使用';
  end if;
  if public.hc_can_receive(code) is not true then raise exception '已有匹配待入仓记录，请刷新核对'; end if;
  if exists(select from unnest(p_photos) as f(path) where not exists (
    select from storage.objects where bucket_id='hc-photos' and name=f.path
      and split_part(name,'/',1)=auth.uid()::text
  )) then raise exception '请确认照片已上传'; end if;
  insert into public.hc_receipts(id,barcode,raw_barcode,cartons,remaining,photos,note)
  values(p_id,code,p_barcode,p_cartons,p_cartons,coalesce(p_photos,'{}'),coalesce(p_note,''));
  return p_id;
end;
$$;

-- Keep the previous browser usable during rollout, but never allow it to omit temporary stock.
do $m$
begin
  if to_regprocedure('public.hc_regular_submit(text,date,text,jsonb)') is null then
    alter function public.submit_haichuan_loading_batch(text,date,text,jsonb) rename to hc_regular_submit;
    alter function public.review_haichuan_loading_batch(text,date,text,jsonb,boolean,text) rename to hc_regular_review;
  end if;
end $m$;
revoke execute on function public.hc_regular_submit(text,date,text,jsonb),
  public.hc_regular_review(text,date,text,jsonb,boolean,text) from public, anon, authenticated;

create or replace function public.hc_submit(
  p_batch_id text,p_container_date date,p_note text,p_items jsonb
) returns text language plpgsql security definer set search_path='' as $$
declare
  b public.haichuan_loading_batches%rowtype;
  regular jsonb;
  item jsonb;
  qty integer;
begin
  if auth.uid() is null or (public.is_admin() or public.is_haichuan_logistics()) is not true
    then raise exception '无权申报'; end if;
  if coalesce(btrim(p_batch_id),'')='' or p_batch_id like 'tmp-%' or p_container_date is null
    or coalesce(jsonb_array_length(p_items),0)=0 then raise exception '请核对批次编号、装柜日期及明细'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_batch_id, 2));
  select * into b from public.haichuan_loading_batches where id=p_batch_id for update;
  if found then
    if b.created_by=auth.uid() and b.status in ('submitted','approved') then return p_batch_id; end if;
    raise exception '批次已存在，请新建装柜批次';
  end if;
  if jsonb_array_length(p_items)<>(select count(distinct value->>'warehouseLotId') from jsonb_array_elements(p_items))
    then raise exception '库存编号为空或重复'; end if;
  select jsonb_agg(value order by value->>'warehouseLotId') into regular from jsonb_array_elements(p_items)
    where value->>'warehouseLotId' not like 'tmp-%';
  if regular is not null then
    perform public.hc_regular_submit(p_batch_id,p_container_date,p_note,regular);
  else
    insert into public.haichuan_loading_batches(id,container_date,logistics_user_id,logistics_email,status,created_by,submitted_at,note)
    values(p_batch_id,p_container_date,auth.uid(),coalesce(auth.jwt()->>'email',''),'submitted',auth.uid(),now(),coalesce(p_note,''));
  end if;
  for item in select value from jsonb_array_elements(p_items)
    where value->>'warehouseLotId' like 'tmp-%' order by value->>'warehouseLotId'
  loop
    qty := (item->>'requestedCartonCount')::integer;
    update public.hc_receipts set reserved=reserved+qty
      where id=item->>'warehouseLotId' and claimed_at is null and reserved=0 and qty between 1 and remaining;
    if not found then raise exception '暂收库存已变化，请刷新核对'; end if;
    insert into public.hc_allocations(receipt_id,batch_id,requested,note)
      values(item->>'warehouseLotId',p_batch_id,qty,coalesce(item->>'note',''));
  end loop;
  return p_batch_id;
end;
$$;

create or replace function public.hc_review(
  p_batch_id text,p_container_date date,p_note text,p_items jsonb,p_approve boolean,p_rejection_reason text default ''
) returns text language plpgsql security definer set search_path='' as $$
declare
  state text;
  regular jsonb;
  a public.hc_allocations%rowtype;
  item jsonb;
  qty integer;
  unmatched integer;
begin
  if auth.uid() is null or public.is_admin() is not true then raise exception '只有管理员可以审核'; end if;
  if p_approve is null then raise exception '请选择审核结果'; end if;
  select status into state from public.haichuan_loading_batches where id=p_batch_id for update;
  if not found then raise exception '批次不存在'; end if;
  if (state='approved' and p_approve) or (state='rejected' and not p_approve) then return p_batch_id; end if;
  if state<>'submitted' then raise exception '批次不在待审状态'; end if;
  select coalesce(jsonb_agg(value) filter(where value->>'id' not like 'tmp-%'),'[]'),
    count(*) filter(where value->>'id' like 'tmp-%')
    into regular,unmatched from jsonb_array_elements(p_items);
  if coalesce(jsonb_array_length(p_items),0)<>(select count(distinct value->>'id') from jsonb_array_elements(p_items))
    then raise exception '审核编号为空或重复'; end if;

  -- Update temporary quantities first so status triggers see the final split.
  for a in select * from public.hc_allocations where batch_id=p_batch_id order by receipt_id for update
  loop
    select value into item from jsonb_array_elements(p_items) where value->>'id'=a.id;
    if found then unmatched := unmatched-1;
    elsif p_approve then raise exception '缺少暂收审核明细'; end if;
    qty := coalesce((item->>'approvedCartonCount')::integer,a.requested);
    update public.hc_receipts set reserved=reserved-a.requested,
      remaining=remaining-case when p_approve then qty else 0 end
      where id=a.receipt_id and claimed_at is null and reserved>=a.requested and qty>=0
        and (not p_approve or qty<=remaining-reserved+a.requested);
    if not found then raise exception '暂收审核件数或库存异常'; end if;
    update public.hc_allocations set approved=qty,note=coalesce(item->>'note',note) where id=a.id;
  end loop;
  if unmatched<>0 then raise exception '暂收审核明细与批次不符'; end if;
  return public.hc_regular_review(p_batch_id,p_container_date,p_note,regular,p_approve,p_rejection_reason);
end;
$$;

revoke all on function public.hc_receive(text,text,integer,text[],text),
  public.hc_submit(text,date,text,jsonb), public.hc_review(text,date,text,jsonb,boolean,text) from public,anon;
grant execute on function public.hc_receive(text,text,integer,text[],text),
  public.hc_submit(text,date,text,jsonb), public.hc_review(text,date,text,jsonb,boolean,text) to authenticated;

create or replace function public.submit_haichuan_loading_batch(p_batch_id text,p_container_date date,p_note text,p_items jsonb)
returns text language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.hc_receipts where claimed_at is null and remaining>0) then
    raise exception '存在暂收货物，请刷新到新版后重新核对';
  end if;
  return public.hc_submit(p_batch_id,p_container_date,p_note,p_items);
end;
$$;
create or replace function public.review_haichuan_loading_batch(p_batch_id text,p_container_date date,p_note text,p_items jsonb,p_approve boolean,p_rejection_reason text default '')
returns text language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.hc_allocations where batch_id=p_batch_id) then
    raise exception '该批次含暂收货物，请刷新到新版后审核';
  end if;
  return public.hc_review(p_batch_id,p_container_date,p_note,p_items,p_approve,p_rejection_reason);
end;
$$;
revoke all on function public.submit_haichuan_loading_batch(text,date,text,jsonb),
  public.review_haichuan_loading_batch(text,date,text,jsonb,boolean,text) from public,anon;
grant execute on function public.submit_haichuan_loading_batch(text,date,text,jsonb),
  public.review_haichuan_loading_batch(text,date,text,jsonb,boolean,text) to authenticated;
do $m$
begin
  if exists(select from pg_publication where pubname='supabase_realtime' and not puballtables) then
    if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='hc_receipts') then
      alter publication supabase_realtime add table public.hc_receipts;
    end if;
    if not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='hc_allocations') then
      alter publication supabase_realtime add table public.hc_allocations;
    end if;
  end if;
end $m$;

-- Required by record_haichuan_receipt on fresh databases.
alter table public.purchase_pools add column if not exists records jsonb not null default '[]'::jsonb;
alter table public.purchase_records add column if not exists manual_total_carton_count numeric;
alter table public.hc_receipts add column if not exists intent_signature text;

create or replace function public.hc_claim(p_receipt_id text,p_inbound_id text,p_quantities jsonb default '{}')
returns text language plpgsql security definer set search_path=public as $$
declare
  r public.hc_receipts%rowtype;
  i public.haichuan_inbound_items%rowtype;
  v_source public.purchase_records%rowtype;
  v_lot public.haichuan_warehouse_lots%rowtype;
  a record;
  v_cartons int;
  v_quantity numeric;
  v_source_quantity numeric;
  v_cbm numeric;
  v_record_id text;
  lot_id text;
  standard_pack boolean;
  signature text;
  mixed boolean;
  left_qty numeric;
  left_cbm numeric;
  left_boxes int;
begin
  if public.is_admin() is not true then raise exception '仅管理员可认领'; end if;
  select * into strict r from public.hc_receipts where id=p_receipt_id for update;
  if r.inbound_id is not null and r.inbound_id is distinct from p_inbound_id then
    raise exception '暂收单已关联其他采购单';
  end if;
  if r.claimed_at is not null then return 'claimed'; end if;
  select * into strict i from public.haichuan_inbound_items where id=p_inbound_id for update;
  select * into strict v_source from public.purchase_records where id=i.purchase_record_id for update;
  if i.status <> 'pending_receipt' or coalesce(i.actual_received_carton_count,0)<>0
     or exists(select from public.haichuan_warehouse_lots where inbound_item_id=i.id)
     or exists(select from public.haichuan_receipt_events where inbound_item_id=i.id)
     or v_source.pool_status is distinct from 'submitted_to_pool' then
    raise exception '采购单已收货或状态已改变，请刷新';
  end if;
  if i.purchase_total_quantity<=0 or i.declared_total_cbm<=0
    or nullif(trim(i.internal_code),'') is null or nullif(trim(i.product_name),'') is null
    or nullif(trim(i.sku),'') is null then raise exception '请先补齐采购资料、数量和立方'; end if;
  mixed := coalesce(v_source.is_mixed,false) or jsonb_array_length(i.product_details)>1
    or coalesce(jsonb_array_length(v_source.mixed_groups),0)>0;
  standard_pack := not mixed and i.declared_tail_quantity=0 and i.declared_total_carton_count=r.cartons
    and i.declared_units_per_carton*r.cartons=i.purchase_total_quantity;
  signature:=md5(jsonb_build_array(i.sku,i.internal_code,i.purchase_record_id,i.purchase_total_quantity,
    i.declared_total_cbm,i.declared_total_carton_count,i.declared_units_per_carton,i.declared_tail_quantity,
    i.product_details,v_source.sku,v_source.purchase_quantity,v_source.confirmed_purchase_quantity,
    v_source.mixed_groups,v_source.is_mixed,v_source.total_cbm)::text);
  if r.inbound_id is not null and (not standard_pack or r.intent_signature is distinct from signature) then
    raise exception '采购资料已变化，请重新认领';
  end if;
  if r.reserved>0 then
    if not standard_pack then raise exception '包装有差异，请审核完成后人工认领'; end if;
    update public.hc_receipts set inbound_id=i.id,intent_signature=signature,claimed_by=coalesce(claimed_by,auth.uid()) where id=r.id;
    return 'pending';
  end if;

  update public.hc_receipts set inbound_id=i.id,claimed_at=now(),claimed_by=coalesce(claimed_by,auth.uid())
    where id=r.id;
  lot_id := public.record_haichuan_receipt(i.id,r.cartons,'complete',r.note,'claim-'||gen_random_uuid());
  select * into strict v_lot from public.haichuan_warehouse_lots
    where id=lot_id and inbound_item_id=i.id for update;
  update public.haichuan_receipt_events set created_at=r.created_at,created_by=r.created_by
    where warehouse_lot_id=lot_id;
  update public.haichuan_inbound_items set received_at=r.created_at,received_by=r.created_by where id=i.id;
  left_boxes:=r.cartons;
  left_qty:=v_lot.initial_product_quantity;
  left_cbm:=v_lot.initial_cbm;
  for a in select x.*,b.container_date,b.submitted_at from public.hc_allocations x
    join public.haichuan_loading_batches b on b.id=x.batch_id
    where x.receipt_id=r.id and b.status='approved' and x.approved>0 order by b.container_date,x.id
  loop
    v_cartons:=a.approved;
    if mixed and v_cartons<>r.cartons then raise exception '混装商品不可拆分，请先核对采购明细'; end if;
    v_quantity:=coalesce((p_quantities->>a.id)::numeric,
      case when left_boxes=v_cartons then left_qty when standard_pack then v_cartons*i.declared_units_per_carton end);
    if v_quantity is null or v_quantity<=0 or v_quantity>left_qty or v_quantity<>round(v_quantity,4)
      then raise exception '请核对各柜分配的产品数量'; end if;
    v_cbm:=case when v_quantity=left_qty then left_cbm
      else round(v_lot.initial_cbm*v_quantity/v_lot.initial_product_quantity,8) end;
    left_qty:=left_qty-v_quantity;
    left_cbm:=left_cbm-v_cbm;
    left_boxes:=left_boxes-v_cartons;
    insert into public.haichuan_loading_items(
      id,batch_id,warehouse_lot_id,purchase_record_id,internal_code,sku,product_name,
      requested_carton_count,suggested_product_quantity,suggested_cbm,is_estimated,product_details,
      warehouse_version,note,created_at,approved_carton_count,approved_product_quantity,approved_cbm)
    values ('claim-'||a.id,a.batch_id,lot_id,i.purchase_record_id,i.internal_code,i.sku,i.product_name,
      a.requested,v_quantity,v_cbm,false,public.scale_haichuan_product_details(i.product_details,v_quantity),
      v_lot.version,coalesce(a.note,''),coalesce(a.submitted_at,now()),v_cartons,v_quantity,v_cbm);
    v_record_id:='hc-transit-claim-'||a.id;
      v_source_quantity := greatest(v_lot.initial_product_quantity, 1);
      insert into public.purchase_records (
        id, internal_code, manufacturer_name, sku, product_name, english_name, image_url,
        freight_cost, shop_name, buyer_name, assigned_buyer_name, assigned_buyer_email, monthly_sales,
        is_confirmed, purchase_quantity, confirmed_purchase_quantity, purchase_price, total_amount,
        purchase_date, purchase_pool_id, purchase_pool_name, purchase_pool_date, pool_status,
        purchase_batch_id, purchase_batch_name, purchase_batch_date, estimated_arrival_date, status,
        unit_cbm, total_cbm, loading_type, container_date, total_weight_kg,
        manual_total_carton_count, carton_count, units_per_carton, tail_quantity, is_mixed, mixed_groups,
        logistics_total_cbm, logistics_batch_id, logistics_confirmation_status, logistics_source_record_id,
        note, created_at, updated_at
      ) values (
        v_record_id, v_source.internal_code, v_source.manufacturer_name, v_source.sku, v_source.product_name,
        v_source.english_name, v_source.image_url,
        coalesce(v_source.freight_cost, 0) * v_quantity / v_source_quantity,
        v_source.shop_name, v_source.buyer_name, v_source.assigned_buyer_name, v_source.assigned_buyer_email, v_source.monthly_sales,
        true,
        case when jsonb_array_length(coalesce(v_source.mixed_groups, '[]'::jsonb)) > 0
          then coalesce(v_source.confirmed_purchase_quantity, v_source.purchase_quantity, 0)
          else v_quantity end,
        case when jsonb_array_length(coalesce(v_source.mixed_groups, '[]'::jsonb)) > 0
          then coalesce(v_source.confirmed_purchase_quantity, v_source.purchase_quantity, 0)
          else v_quantity end,
        v_source.purchase_price,
        coalesce(v_source.total_amount, 0) * v_quantity / v_source_quantity,
        v_source.purchase_date, v_source.purchase_pool_id, v_source.purchase_pool_name, v_source.purchase_pool_date,
        'sent_to_inventory', v_source.purchase_batch_id, v_source.purchase_batch_name, v_source.purchase_batch_date,
        v_source.estimated_arrival_date, 'in_transit', v_source.unit_cbm, v_cbm, '海川',
        a.container_date, v_source.total_weight_kg,
        v_cartons, v_cartons - case when i.declared_units_per_carton>0 and mod(v_quantity,i.declared_units_per_carton)>0 then 1 else 0 end, i.declared_units_per_carton, case when i.declared_units_per_carton>0 then mod(v_quantity,i.declared_units_per_carton) else 0 end, v_source.is_mixed, v_source.mixed_groups,
        v_cbm, a.batch_id, 'approved', v_source.id,
        trim(concat_ws('；', nullif(v_source.note, ''), '海川装柜审核确认')), now(), now()
      );
  end loop;
  if left_boxes<>r.remaining or (left_boxes=0 and (left_qty<>0 or left_cbm<>0))
     or (left_boxes>0 and (left_qty<=0 or left_cbm<=0)) then
    raise exception '装柜与留仓分配不平，请核对件数、产品数量和尾箱';
  end if;
  update public.haichuan_warehouse_lots set remaining_carton_count=left_boxes,
    remaining_product_quantity=left_qty,remaining_cbm=left_cbm,
    has_packing_variance=not standard_pack or left_qty<>left_boxes*i.declared_units_per_carton,
    status=public.haichuan_lot_status(left_boxes,0),created_at=r.created_at,
    version=version+1,updated_at=now() where id=lot_id;
  return 'claimed';
end;
$$;

create or replace function public.hc_auto_claim()
returns integer language plpgsql security definer set search_path=public as $$
declare
  candidate record;
  n integer:=0;
begin
  if public.is_admin() is not true then raise exception '仅管理员可自动认领'; end if;
  for candidate in
    select r.id,i.id as inbound,r.barcode from public.hc_receipts r
      join public.haichuan_inbound_items i on upper(trim(i.sku))=r.barcode
      join public.purchase_records p on p.id=i.purchase_record_id
    where r.claimed_at is null and r.inbound_id is null and r.reserved=0
      and i.status='pending_receipt' and coalesce(i.actual_received_carton_count,0)=0
      and upper(trim(p.sku))=r.barcode and p.pool_status='submitted_to_pool'
      and not coalesce(p.is_mixed,false) and coalesce(jsonb_array_length(p.mixed_groups),0)=0
      and jsonb_array_length(i.product_details)<=1 and i.declared_tail_quantity=0
      and i.declared_total_carton_count=r.cartons and i.purchase_total_quantity>0
      and i.declared_units_per_carton*r.cartons=i.purchase_total_quantity
      and i.declared_total_cbm>0 and nullif(trim(i.product_name),'') is not null
      and nullif(trim(i.internal_code),'') is not null
    order by r.id for update of r,i,p skip locked
  loop
    if (select count(*) from public.hc_receipts where barcode=candidate.barcode and claimed_at is null)=1
      and (select count(*) from public.haichuan_inbound_items where status='pending_receipt'
        and (upper(trim(sku))=candidate.barcode or exists (select from jsonb_array_elements(product_details) d where upper(trim(d->>'sku'))=candidate.barcode)))=1
      and not exists(select from public.hc_receipts where inbound_id=candidate.inbound)
      and not exists(select from public.haichuan_warehouse_lots where inbound_item_id=candidate.inbound)
      and not exists(select from public.haichuan_receipt_events where inbound_item_id=candidate.inbound)
    then
      perform public.hc_claim(candidate.id,candidate.inbound,'{}');
      update public.hc_receipts set auto_claim=true where id=candidate.id;
      n:=n+1;
    end if;
  end loop;
  return n;
end;
$$;

create or replace function public.hc_finish_claim()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  intent record;
begin
  for intent in select r.id,r.inbound_id from public.hc_receipts r
    join public.hc_allocations a on a.receipt_id=r.id
    where a.batch_id=new.id and r.inbound_id is not null and r.claimed_at is null and r.reserved=0
    order by r.id for update of r
  loop
    begin
      perform public.hc_claim(intent.id,intent.inbound_id,'{}');
    exception when others then
      -- A corrected order may no longer match. Preserve the physical review and allow re-selection.
      update public.hc_receipts set inbound_id=null, intent_signature=null, claimed_by=null,
        note=concat_ws('；',nullif(note,''),'自动转换未完成，请重新核对采购单 '||intent.inbound_id)
        where id=intent.id;
    end;
  end loop;
  return new;
end;
$$;
drop trigger if exists hc_finish_claim on public.haichuan_loading_batches;
create trigger hc_finish_claim after update of status on public.haichuan_loading_batches
for each row when (old.status='submitted' and new.status in ('approved','rejected'))
execute function public.hc_finish_claim();

create or replace function public.hc_guard_intent()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if exists(select from public.hc_receipts where inbound_id=old.id and claimed_at is null) then
    raise exception '该采购单已有暂收认领意向，请先完成装柜审核';
  end if;
  if not exists(select from public.hc_receipts where inbound_id=old.id and claimed_at is not null)
    and exists(select from public.hc_receipts r where r.claimed_at is null
      and (r.barcode=upper(trim(old.sku)) or exists(select from jsonb_array_elements(old.product_details) d
        where upper(trim(d->>'sku'))=r.barcode))) then
    raise exception '存在同码暂收记录，请先核对认领';
  end if;
  return new;
end;
$$;
drop trigger if exists hc_guard_intent on public.haichuan_inbound_items;
create trigger hc_guard_intent before update of status,actual_received_carton_count on public.haichuan_inbound_items
for each row execute function public.hc_guard_intent();

revoke all on function public.hc_claim(text,text,jsonb),public.hc_auto_claim(),
  public.hc_guard_intent(),public.hc_finish_claim() from public,anon,authenticated;
grant execute on function public.hc_claim(text,text,jsonb),public.hc_auto_claim() to authenticated;
commit;
