import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,randomBytes} from 'node:crypto';
import {syncConnection} from '../plaidApi.mjs';
import {importStart,fromDate,displayDate} from '../src/lib/importStart.js';
import {rowsFromCsv} from '../src/lib/bankImport.js';
const owner={user_metadata:{bank_import_start_one:'2026-12-01',bank_import_start_two:'2026-12-02'}};
test('statement cutoff includes the first day and can be cleared',()=>{
 const rows=rowsFromCsv('Date,Description,Amount\n11/30/2026,Earlier,-1\n12/01/2026,First,-2\n12/02/2026,Later,-3');
 assert.deepEqual(fromDate(rows,importStart(owner,'one')).map(r=>r.posted_on),['2026-12-01','2026-12-02']);
 assert.equal(fromDate(rows,importStart(owner,'three')).length,3);
 assert.equal(fromDate(rows,'2027-01-01').length,0);
 assert.equal(displayDate(importStart(owner,'one')),'December 1, 2026');
 assert.throws(()=>importStart({user_metadata:{bank_import_start_one:'2026-02-30'}},'one'));
});
test('bank sync filters before saving and advances the cursor across accounts',async t=>{
 const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const encrypted=Buffer.concat([cipher.update('fake'),cipher.final()]);
 const old=process.env.BANK_TOKEN_ENCRYPTION_KEY;
 process.env.BANK_TOKEN_ENCRYPTION_KEY=key.toString('hex');
 t.after(()=>{if(old===undefined)delete process.env.BANK_TOKEN_ENCRYPTION_KEY;else process.env.BANK_TOKEN_ENCRYPTION_KEY=old;});
 for(const id of ['one','two','three']){
  const locked={id,account_id:id,user_id:'owner',plaid_account_id:id,token_iv:iv.toString('base64'),token_ciphertext:encrypted.toString('base64'),token_tag:cipher.getAuthTag().toString('base64')};
  const row=date=>({account_id:id,amount:1,date,transaction_id:date});
  t.mock.method(globalThis,'fetch',async()=>Response.json({added:[row('2026-11-30'),row('2026-12-01')],modified:[row('2026-12-02')],removed:[],next_cursor:'next'}));
  let saved;
  const db={from(){return this},update(){return this},eq(){return this},or(){return this},select(){return this},maybeSingle(){return {data:locked}},auth:{admin:{getUserById(uid){assert.equal(uid,'owner');return {data:{user:owner}}}}},rpc(name,args){saved=args;return {}}};
  const result=await syncConnection(db,locked);
  const skip={one:1,two:2,three:0}[id];
  assert.equal(result.skipped,skip);
  assert.deepEqual(saved.p_rows.map(x=>x.posted_on),['2026-11-30','2026-12-01','2026-12-02'].slice(skip));
  assert.equal(saved.p_cursor,'next');
  t.mock.restoreAll();
 }
});
