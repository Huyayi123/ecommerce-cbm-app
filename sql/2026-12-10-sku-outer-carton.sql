begin;
alter table public.sku_items
  add column if not exists outer_carton_length_cm numeric,
  add column if not exists outer_carton_width_cm numeric,
  add column if not exists outer_carton_height_cm numeric;

-- Preserve existing dedicated values; migrate the former notes encoding once.
with legacy as (
  select id, regexp_match(notes, '\[大箱尺寸cm:([0-9]+(?:\.[0-9]+)?),([0-9]+(?:\.[0-9]+)?),([0-9]+(?:\.[0-9]+)?)\]') as dims
  from public.sku_items
)
update public.sku_items as sku
set outer_carton_length_cm = coalesce(sku.outer_carton_length_cm, legacy.dims[1]::numeric),
    outer_carton_width_cm = coalesce(sku.outer_carton_width_cm, legacy.dims[2]::numeric),
    outer_carton_height_cm = coalesce(sku.outer_carton_height_cm, legacy.dims[3]::numeric),
    notes = btrim(regexp_replace(sku.notes, '\[大箱尺寸cm:[0-9.]+,[0-9.]+,[0-9.]+\]', '', 'g'))
from legacy where sku.id = legacy.id and legacy.dims is not null;
comment on column public.sku_items.outer_carton_length_cm is '整箱长（cm），独立于现有CBM尺寸';
comment on column public.sku_items.outer_carton_width_cm is '整箱宽（cm）';
comment on column public.sku_items.outer_carton_height_cm is '整箱高（cm）';
notify pgrst, 'reload schema';
commit;
