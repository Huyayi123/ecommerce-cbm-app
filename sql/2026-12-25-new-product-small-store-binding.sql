begin;

create table public.new_product_small_store_offers (
  id uuid primary key default gen_random_uuid(),
  store_key text not null check (store_key in ('megavalue', 'keepfit', 'patpaw', 'lifon')),
  sku text not null check (sku <> '' and sku = trim(sku)),
  product_name text,
  offer_created_at timestamptz,
  unique (store_key, sku)
);

create table public.new_product_small_store_bindings (
  id uuid primary key default gen_random_uuid(),
  purchase_id text not null references public.purchase_records(id),
  offer_id uuid not null references public.new_product_small_store_offers(id),
  bound_at timestamptz not null default now(),
  bound_by uuid not null default auth.uid(),
  revoked_at timestamptz,
  revoked_by uuid,
  check ((revoked_at is null) = (revoked_by is null))
);

create unique index new_product_small_store_active_offer
  on public.new_product_small_store_bindings(offer_id) where revoked_at is null;
create index new_product_small_store_active_purchase
  on public.new_product_small_store_bindings(purchase_id) where revoked_at is null;

alter table public.new_product_small_store_offers enable row level security;
alter table public.new_product_small_store_bindings enable row level security;
revoke all on public.new_product_small_store_offers, public.new_product_small_store_bindings from anon, authenticated;
grant select on public.new_product_small_store_offers, public.new_product_small_store_bindings to authenticated;
grant insert (purchase_id, offer_id) on public.new_product_small_store_bindings to authenticated;
grant select, insert, update on public.new_product_small_store_offers to service_role;

create policy small_offer_read on public.new_product_small_store_offers
  for select to authenticated using (public.is_editor());
create policy small_binding_read on public.new_product_small_store_bindings
  for select to authenticated using (
    public.is_editor() and exists (select 1 from public.purchase_records p where p.id = purchase_id)
  );
create policy small_binding_create on public.new_product_small_store_bindings
  for insert to authenticated with check (
    public.is_editor() and bound_by = auth.uid() and revoked_at is null
    and exists (
      select 1 from public.purchase_records p where p.id = purchase_id
        and lower(p.sku) ~ '^new[0-9]{5}$'
        and coalesce(p.logistics_source_record_id, '') = '' and p.status <> 'cancelled'
    )
  );

create function public.revoke_new_product_small_store_binding(binding_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_editor(), false) then
    raise exception 'Permission denied' using errcode = '42501';
  end if;
  update public.new_product_small_store_bindings
    set revoked_at = now(), revoked_by = auth.uid()
    where id = binding_id and revoked_at is null and (bound_by = auth.uid() or public.is_admin());
  if not found then
    raise exception 'Active binding unavailable' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.revoke_new_product_small_store_binding(uuid) from public, anon;
grant execute on function public.revoke_new_product_small_store_binding(uuid) to authenticated;

commit;
