-- Apply after 2026-12-17-haichuan-provisional.sql. No historical backfill.
begin;
create or replace function public.hc_order_snapshot(i public.haichuan_inbound_items,p public.purchase_records)
returns public.haichuan_inbound_items language plpgsql stable set search_path='' as $$
declare
  q numeric:=coalesce((to_jsonb(p)->>'manual_purchase_total_quantity')::numeric,p.confirmed_purchase_quantity,p.purchase_quantity);
  c numeric:=p.total_cbm;
  boxes numeric:=coalesce(p.carton_count,i.declared_carton_count);
  units numeric:=coalesce(p.units_per_carton,i.declared_units_per_carton);
  tail numeric:=coalesce(p.tail_quantity,i.declared_tail_quantity);
begin
  -- A mixed order has multiple independently valued lines. Keep its existing allocation.
  if coalesce(p.is_mixed,false) or coalesce(jsonb_array_length(p.mixed_groups),0)>0
     or jsonb_array_length(i.product_details)>1 then return i; end if;
  if upper(trim(p.sku)) is distinct from upper(trim(i.sku)) or boxes<>trunc(boxes)
     or least(boxes,units,tail)<0 then
    raise exception '购货单 SKU 或包装与待入仓记录不符，请先核对';
  end if;
  i.purchase_total_quantity:=coalesce(q,0);
  i.declared_total_cbm:=coalesce(c,0);
  i.unit_cbm:=coalesce(c/nullif(q,0),0);
  i.declared_carton_count:=boxes;
  i.declared_units_per_carton:=units;
  i.declared_tail_quantity:=tail;
  if p.carton_count is not null then
    i.declared_total_carton_count:=boxes+case when tail>0 then 1 else 0 end;
  end if;
  if jsonb_array_length(i.product_details)=1 then
    i.product_details:=jsonb_build_array((i.product_details->0)||jsonb_build_object(
      'quantity',q,'unitCbm',i.unit_cbm,'totalCbm',c));
  end if;
  return i;
end;
$$;
revoke all on function public.hc_order_snapshot(public.haichuan_inbound_items,public.purchase_records) from public,anon,authenticated;

create or replace function public.hc_claim_preview(p_inbound_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if public.is_admin() is not true then raise exception '仅管理员可认领'; end if;
  select to_jsonb(public.hc_order_snapshot(i,p)) into strict result
  from public.haichuan_inbound_items i join public.purchase_records p on p.id=i.purchase_record_id
  where i.id=p_inbound_id and i.status='pending_receipt' and p.pool_status='submitted_to_pool';
  return result;
end;
$$;
revoke all on function public.hc_claim_preview(text) from public,anon;
grant execute on function public.hc_claim_preview(text) to authenticated;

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
  i:=public.hc_order_snapshot(i,v_source);
  if p_quantities ? '_order' and p_quantities->'_order' is distinct from
     jsonb_build_array(i.purchase_total_quantity,i.declared_total_cbm,i.declared_total_carton_count,
                       i.declared_units_per_carton,i.declared_tail_quantity) then
    raise exception '购货单已变化，请刷新后重新核对';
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
  update public.haichuan_inbound_items set
    purchase_total_quantity=i.purchase_total_quantity,declared_total_cbm=i.declared_total_cbm,
    unit_cbm=i.unit_cbm,declared_carton_count=i.declared_carton_count,
    declared_total_carton_count=i.declared_total_carton_count,declared_units_per_carton=i.declared_units_per_carton,
    declared_tail_quantity=i.declared_tail_quantity,product_details=i.product_details,updated_at=now()
  where id=i.id;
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
  if v_lot.initial_product_quantity is distinct from i.purchase_total_quantity
    or v_lot.initial_cbm is distinct from i.declared_total_cbm then
    raise exception '入仓数量或立方与购货单不符，已取消认领';
  end if;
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
    where r.claimed_at is null and r.inbound_id is null
      and i.status='pending_receipt' and coalesce(i.actual_received_carton_count,0)=0
      and upper(trim(p.sku))=r.barcode and p.pool_status='submitted_to_pool'
      and not coalesce(p.is_mixed,false) and coalesce(jsonb_array_length(p.mixed_groups),0)=0
      and jsonb_array_length(i.product_details)<=1
      and coalesce(p.tail_quantity,i.declared_tail_quantity)=0
      and coalesce(p.carton_count,i.declared_total_carton_count)=r.cartons
      and coalesce(p.units_per_carton,i.declared_units_per_carton)>0
      and coalesce(p.units_per_carton,i.declared_units_per_carton)*r.cartons=
        coalesce((to_jsonb(p)->>'manual_purchase_total_quantity')::numeric,p.confirmed_purchase_quantity,p.purchase_quantity)
      and p.total_cbm>0 and nullif(trim(i.product_name),'') is not null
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
commit;
