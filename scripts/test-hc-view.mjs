import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
const server=await createServer({server:{middlewareMode:true,hmr:false},optimizeDeps:{noDiscovery:true},appType:'custom'});
try {
 globalThis.location=new URL('https://test.invalid/');
 const { HaichuanWorkflowPage }=await server.ssrLoadModule('/src/pages/HaichuanWorkflowPage.tsx');
 const r={id:'tmp-a',barcode:'00123',cartons:20,remaining:3,reserved:0,created_at:'2026-12-14T19:00:00Z',photos:[]};
 const data={receipts:[r],inboundItems:[],warehouseLots:[],loadingBatches:[{id:'b',status:'approved',items:[]}],
   allocations:[{id:'tmp-b',receipt_id:r.id,batch_id:'b',requested:17,approved:17}]};
 const render=role=>renderToStaticMarkup(createElement(HaichuanWorkflowPage,{profile:{role},profiles:[],data}));
 assert.match(render('logistics'),/剩货扫码/);
 assert.match(render('admin'),/待认领货物/);
 location.search='?hcPhoto=tmp-a';
 const admin=render('admin');
 for(const value of ['00123','已装柜 17 件','在仓可用 3 件','2026-12-15','人工认领','超过24小时']) assert.ok(admin.includes(value),value);
 assert.doesNotMatch(render('logistics'),/人工认领/);
 console.log('Haichuan receipt view and permissions render OK');
}finally{await server.close()}
