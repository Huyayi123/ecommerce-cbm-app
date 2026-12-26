begin;

alter table public.new_product_small_store_offers
  add column image_url text,
  add column is_not_buyable boolean not null default false;

create function public.sync_new_product_not_buyable_offers(p_store_key text, p_offers jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_store_key is null or p_store_key not in ('megavalue', 'keepfit', 'patpaw', 'lifon')
    or jsonb_typeof(p_offers) is distinct from 'array' then
    raise exception 'Invalid small store offer snapshot';
  end if;
  insert into public.new_product_small_store_offers
    (store_key, sku, product_name, offer_created_at, image_url, is_not_buyable)
    select p_store_key, offer.sku, offer.product_name, offer.offer_created_at, offer.image_url, true
    from jsonb_to_recordset(p_offers) as offer(sku text, product_name text, offer_created_at timestamptz, image_url text)
    on conflict (store_key, sku) do update
      set product_name = excluded.product_name,
        offer_created_at = excluded.offer_created_at,
        image_url = excluded.image_url,
        is_not_buyable = true;

  update public.new_product_small_store_offers as stored
    set is_not_buyable = false
    where stored.store_key = p_store_key and stored.is_not_buyable
      and not exists (select 1 from jsonb_to_recordset(p_offers) as offer(sku text) where offer.sku = stored.sku);
end;
$$;
revoke all on function public.sync_new_product_not_buyable_offers(text, jsonb) from public, anon, authenticated;
grant execute on function public.sync_new_product_not_buyable_offers(text, jsonb) to service_role;

commit;
