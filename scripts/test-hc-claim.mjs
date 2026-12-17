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
const temporary = (remaining,reserved) => check("select remaining,reserved from hc_receipts where id='tmp-a'",[{remaining,reserved}]);
await receive('a');
await receive('a');
await submit('a',10,17);
await submit('a',10,17);
await temporary(20,17);
await review(10,false,17);
await temporary(20,0);
await submit('a',11,17);
await review(11,true,17);
await review(11,true,17);
await submit('a',12,2);
await review(12,true,2);
await temporary(1,0);
await purchase('a');
await exec(`insert into purchase_pools(id,name,records) values ('pool','pool','[{"id":"p-a"},{"id":"keep"}]')`);
await assert.rejects(exec(`select hc_claim('tmp-a','i-a',jsonb_build_object(id,201))
  from hc_allocations where batch_id='b12'`),/产品数量/);
await check("select claimed_at from hc_receipts where id='tmp-a'",[{claimed_at:null}]);
await check("select id from haichuan_warehouse_lots",[]);
await check("select id from purchase_records where status='in_transit'",[]);
await check("select jsonb_array_length(records) as n from purchase_pools",[{n:2}]);
await claim('a','claimed');
await claim('a','claimed');
await stock('a',1);
await check('select records from purchase_pools',[{records:[{id:'keep'}]}]);
await check(`select logistics_batch_id as batch,carton_count::int as cartons,purchase_quantity::int as qty,
  total_cbm::float8 as cbm,container_date::text as day from purchase_records
  where status='in_transit' and logistics_source_record_id='p-a' order by batch`,
  [{batch:'b11',cartons:17,qty:170,cbm:1.7,day:'2026-12-11'},
   {batch:'b12',cartons:2,qty:20,cbm:0.2,day:'2026-12-12'}]);
await check("select pool_status from purchase_records where id='p-a'",[{pool_status:'haichuan_warehouse'}]);
await check("select received_carton_count from haichuan_receipt_events where inbound_item_id='i-a'",[{received_carton_count:20}]);
console.log('rejection, retries and two containers OK');
await receive('b');
await submit('b',13,8);
await purchase('b');
await claim('b','pending');
await assert.rejects(exec("select record_haichuan_receipt('i-b',20,'complete','','test')"),/认领意向/);
await review(13,true,6);
await stock('b',14);
await receive('c');
await submit('c',14,20);
await purchase('c');
await claim('c','pending');
await review(14,false,20);
await stock('c',20);
console.log('deferred approval and rejection OK');
await receive('d');
await purchase('d');
await receive('e');
await purchase('e');
await purchase('f','e');
await check('select hc_auto_claim() as n',[{n:1}]);
await check('select hc_auto_claim() as n',[{n:0}]);
await stock('d',20);
await check("select barcode,auto_claim from hc_receipts where id='tmp-d'",[{barcode:'00D',auto_claim:true}]);
await check("select inbound_id from hc_receipts where id='tmp-e'",[{inbound_id:null}]);
console.log('unique and ambiguous auto matching OK');
await receive('g');
await exec(`select hc_submit('mix',current_date,'',jsonb_build_array(
  jsonb_build_object('warehouseLotId',id,'requestedCartonCount',3),
  jsonb_build_object('warehouseLotId','tmp-g','requestedCartonCount',16)))
  from haichuan_warehouse_lots where inbound_item_id='i-d'`);
await assert.rejects(exec("select hc_review('mix',current_date,'','[]',true,'')"),/缺少暂收/);
await check("select reserved from hc_receipts where id='tmp-g'",[{reserved:16}]);
await exec(`select hc_review('mix',current_date,'',jsonb_agg(jsonb_build_object('id',id)),true,'')
  from (select id from haichuan_loading_items where batch_id='mix'
  union all select id from hc_allocations where batch_id='mix') t`);
await stock('d',17);
await check("select remaining,reserved from hc_receipts where id='tmp-g'",[{remaining:4,reserved:0}]);
await receive('h');
await submit('h',15,10);
await purchase('h');
await claim('h','pending');
await exec("update haichuan_inbound_items set sku='different' where id='i-h'");
await review(15,false,10);
await check("select reserved,remaining,inbound_id from hc_receipts where id='tmp-h'",[{reserved:0,remaining:20,inbound_id:null}]);
await exec(`update haichuan_inbound_items set product_details='[{"sku":"SUB"}]' where id='i-e'`);
await assert.rejects(exec("select hc_receive('tmp-sub','sub',1,'{}','')"),/已有匹配/);
await receive('tail');
await submit('tail',16,1);
await review(16,true,1);
await purchase('tail');
await exec("update haichuan_inbound_items set declared_tail_quantity=3,purchase_total_quantity=193 where id='i-tail'");
await exec("select hc_claim('tmp-tail','i-tail',jsonb_build_object(id,3)) from hc_allocations where batch_id='b16'");
await check("select manual_total_carton_count::int as boxes,carton_count::int as full,tail_quantity::int as tail from purchase_records where logistics_batch_id='b16'",[{boxes:1,full:0,tail:3}]);
await exec("update profiles set role='logistics',logistics_provider_type='haichuan'");
await receive('l');
await assert.rejects(exec("select hc_claim('tmp-e','i-e','{}')"),/管理员/);
await assert.rejects(exec("select hc_review('mix',current_date,'','[]',true,'')"),/管理员/);
await exec("update profiles set role='viewer'");
await assert.rejects(receive('v'),/无权/);
console.log('mixed shipment, stale intent, secondary barcode and role guards OK');
} catch(e) {
 console.error(e.message,e.where,e.detail,e.query?.slice(Math.max(0,e.position-65),Number(e.position)+80));process.exitCode=1;
} finally { await db.close() }
