import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { PGlite } = createRequire(import.meta.url)(process.env.PGLITE_PATH || '@electric-sql/pglite');
const db = new PGlite();
const sql = file => readFileSync(file,'utf8');
const exec = query => db.exec(query);
const rows = async query => (await db.query(query)).rows;
const user = '10000000-0000-4000-8000-000000000001';
try {
await exec(`create publication supabase_realtime; create role authenticated; create role anon; create role service_role;
create schema auth; create schema storage;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
insert into auth.users values ('${user}','test@example.com');
create function auth.uid() returns uuid language sql as $$ select '${user}'::uuid $$;
create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid,bucket_id text,name text,owner uuid,owner_id text);
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;`);
const base=sql('supabase.sql').replace('create extension if not exists pgcrypto;','');
const split=base.indexOf('create table if not exists public.repricing_products');
await exec(base.slice(0,split));
await exec(base.slice(split));
await exec(sql('sql/2026-10-13-haichuan-partial-receipts.sql'));
await exec(`insert into profiles(id,email,role) values ('${user}','test@example.com','admin')`);
for (let i=0;i<2;i++) {
  await exec(sql('sql/2026-12-17-haichuan-provisional.sql'));
}

const check = async (query, expected) => assert.deepEqual(await rows(query),expected);
const receive = id => exec(`select hc_receive('tmp-${id}',' 00${id} ',20,'{}','')`);
const purchase = (id,sku=id) => exec(`
  insert into purchase_records(id,sku,pool_status,purchase_quantity,unit_cbm,units_per_carton)
    values ('p-${id}','00${sku}','submitted_to_pool',200,0.01,10);
  insert into haichuan_inbound_items(id,purchase_record_id,sku,internal_code,product_name,
    declared_total_carton_count,declared_units_per_carton,purchase_total_quantity,unit_cbm,declared_total_cbm)
    values ('i-${id}','p-${id}','00${sku}','code','item',20,10,200,0.01,2)`);
const submit = (id,b,n) => exec(`select hc_submit('b${b}','2026-12-${b}','',
  '[{"warehouseLotId":"tmp-${id}","requestedCartonCount":${n}}]')`);
const review = (b,approve,n) => exec(`select hc_review('b${b}','2026-12-${b}','',
  jsonb_build_array(jsonb_build_object('id',id,'approvedCartonCount',${n})),${approve},'check')
  from hc_allocations where batch_id='b${b}'`);
const claim = (id,state) => check(`select hc_claim('tmp-${id}','i-${id}','{}') as result`,[{result:state}]);
const stock = (id,n) => check(`select remaining_carton_count as cartons, remaining_product_quantity::int as qty,
  remaining_cbm::float8 as cbm from haichuan_warehouse_lots where inbound_item_id='i-${id}'`,
  [{cartons:n,qty:n*10,cbm:n/10}]);

for (let i=0;i<2;i++) await exec(sql('sql/2026-12-21-hc-order-sync.sql'));
async function setup(id) {
  await receive(id);
  await purchase(id);
  await exec(`update purchase_records set confirmed_purchase_quantity=200,total_cbm=2,carton_count=20 where id='p-${id}';
    update haichuan_inbound_items set purchase_total_quantity=0,declared_total_cbm=0,declared_units_per_carton=0 where id='i-${id}'`);
}
await setup('a');
await check("select hc_claim_preview('i-a')->>'purchase_total_quantity' as qty",[{qty:'200'}]);
await assert.rejects(exec("select hc_claim('tmp-a','i-a','{\"_order\":[100,2,20,10,0]}')"),/购货单已变化/);
await claim('a','claimed');
await stock('a',20);
await exec("select update_haichuan_warehouse_quantity('hc-lot-i-a',0)");
await claim('a','claimed');
await check("select remaining_product_quantity::int q from haichuan_warehouse_lots where inbound_item_id='i-a'",[{q:0}]);
await setup('b');
await submit('b',19,10);
await exec('select hc_auto_claim()');
await check("select inbound_id,claimed_at from hc_receipts where id='tmp-b'",[{inbound_id:'i-b',claimed_at:null}]);
await review(19,true,8);
await stock('b',12);
await check("select approved_product_quantity::int q,approved_cbm::float8 c from haichuan_loading_items where batch_id='b19'",[{q:80,c:0.8}]);
await setup('c');
await submit('c',20,20);
await claim('c','pending');
await review(20,false,20);
await stock('c',20);
await setup('d');
await exec('select hc_auto_claim()');
await stock('d',20);
await exec("select hc_receive('tmp-03809','9902792581600',3,'{}','')");
for (const id of ['first','second']) {
  await purchase(id);
  await exec(`update purchase_records set sku='9902792581600',purchase_quantity=60,
    confirmed_purchase_quantity=60,total_cbm=${id==='first'?0.4115:0.3066},units_per_carton=20,carton_count=3 where id='p-${id}';
    update haichuan_inbound_items set sku='9902792581600',purchase_total_quantity=0,declared_total_cbm=0,
      product_details='[{"quantity":0,"totalCbm":0}]' where id='i-${id}'`);
}
await check('select hc_auto_claim() n',[{n:0}]);
await check(`select hc_claim('tmp-03809','i-second','{"_order":[60,0.3066,3,20,0]}') result`,[{result:'claimed'}]);
await check(`select remaining_product_quantity::int q,remaining_cbm::float8 c,
    (product_details->0->>'quantity')::numeric::int detail from haichuan_warehouse_lots
    where inbound_item_id='i-second'`,[{q:60,c:0.3066,detail:60}]);
await check("select purchase_total_quantity::int q from haichuan_inbound_items where id='i-first'",[{q:0}]);
console.log('Order sync passed');
} catch(e){console.log(e.message,e.where);process.exitCode=1}finally{await db.close()}
