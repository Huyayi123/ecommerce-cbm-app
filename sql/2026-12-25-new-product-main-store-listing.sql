begin;

create table public.new_product_main_store_listings (
  id uuid primary key default gen_random_uuid(),
  purchase_id text not null references public.purchase_records(id),
  store_key text not null check (store_key in ('bestby', 'arfast', 'aicom')),
  sku text not null check (sku <> '' and sku = trim(sku) and length(sku) <= 160),
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  verified_at timestamptz,
  takealot_offer_id text,
  revoked_at timestamptz,
  revoked_by uuid,
  check ((verified_at is null) = (takealot_offer_id is null)),
  check ((revoked_at is null) = (revoked_by is null))
);

create unique index new_product_main_store_active_purchase
  on public.new_product_main_store_listings(purchase_id) where revoked_at is null;
create unique index new_product_main_store_active_sku
  on public.new_product_main_store_listings(store_key, sku) where revoked_at is null;

alter table public.new_product_main_store_listings enable row level security;
revoke all on public.new_product_main_store_listings from anon, authenticated;
grant select on public.new_product_main_store_listings to authenticated;
grant insert (purchase_id, store_key, sku) on public.new_product_main_store_listings to authenticated;
grant select on public.new_product_main_store_listings to service_role;
grant update (verified_at, takealot_offer_id) on public.new_product_main_store_listings to service_role;

create policy main_listing_read on public.new_product_main_store_listings
  for select to authenticated using (
    public.is_editor() and exists (select 1 from public.purchase_records p where p.id = purchase_id)
  );
create policy main_listing_create on public.new_product_main_store_listings
  for insert to authenticated with check (
    public.is_editor() and created_by = auth.uid() and revoked_at is null and verified_at is null
    and exists (
      select 1 from public.purchase_records p where p.id = purchase_id
        and lower(p.sku) ~ '^new[0-9]{5}$'
        and coalesce(p.logistics_source_record_id, '') = '' and p.status <> 'cancelled'
    )
  );

create function public.revoke_new_product_main_store_listing(listing_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_editor(), false) then
    raise exception 'Permission denied' using errcode = '42501';
  end if;
  update public.new_product_main_store_listings
    set revoked_at = now(), revoked_by = auth.uid()
    where id = listing_id and revoked_at is null and (created_by = auth.uid() or public.is_admin());
  if not found then
    raise exception 'Active listing unavailable' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.revoke_new_product_main_store_listing(uuid) from public, anon;
grant execute on function public.revoke_new_product_main_store_listing(uuid) to authenticated;

commit;
