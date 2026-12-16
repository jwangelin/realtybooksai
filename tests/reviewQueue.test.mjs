import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewQueue} from '../src/lib/reviewQueue.js';
const data={
 bank:[{id:1,account_id:'card'},{id:2,account_id:'bank'},{id:3,account_id:'card',review_status:'ignored'},{id:4,account_id:'bank',review_status:'removed'},{id:5,account_id:'card'},{id:6,account_id:'bank',needs_review:true}],
 matches:[{bank_transaction_id:5},{bank_transaction_id:6}],
 documents:[{kind:'receipt',status:'ready'},{kind:'statement'},{status:'approved'}]
};
test('account review scopes bank rows, preserves flagged changes and keeps documents in All accounts',()=>{
 const all=reviewQueue(data),card=reviewQueue(data,'card'),bank=reviewQueue(data,'bank');
 assert.deepEqual(all.open.map(x=>x.id),[1,2,6]);
 assert.equal(all.docs.length,1);
 assert.equal(card.docs.length,0);
 assert.deepEqual(card.open.map(x=>x.id),[1]);
 assert.deepEqual(bank.open.map(x=>x.id),[2,6]);
 assert.equal(bank.counts.get('card'),1);
 assert.equal(card.counts.get('bank'),2);
 assert.equal(card.total,3);
 assert.equal(reviewQueue(data,'empty').open.length,0);
});
