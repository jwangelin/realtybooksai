import test from 'node:test';
import assert from 'node:assert/strict';
import {suggestCategory,suggestMatches,reconciliationSummary,categoriesFor,signed} from '../src/lib/bookkeeping.js';
import {validateExtraction} from '../assistanceApi.mjs';
test('commission deposit matches its whole group, not gross income alone',()=>{
 const bank={account_id:'a',posted_on:'2026-10-11',amount_cents:730000};
 const ledger=[{id:'1',account_id:'a',occurred_on:'2026-10-10',commission_group_id:'g',kind:'income',amount_cents:1000000},{id:'2',account_id:'a',occurred_on:'2026-10-10',commission_group_id:'g',kind:'expense',amount_cents:250000},{id:'3',account_id:'a',occurred_on:'2026-10-10',commission_group_id:'g',kind:'expense',amount_cents:20000}];
 assert.equal(suggestMatches(bank,ledger).length,1);assert.equal(suggestMatches(bank,ledger)[0].entries.length,3);
 assert.equal(suggestMatches({...bank,amount_cents:1000000},ledger).length,0);
 assert.equal(suggestMatches({...bank,account_id:'other'},ledger).length,0);
 assert.equal(suggestMatches(bank,ledger,[{transaction_id:'1'}]).length,0);
});
test('ambiguous equal amounts remain separate choices',()=>{const b={account_id:'a',posted_on:'2026-10-11',amount_cents:-9900};const rows=['1','2'].map(id=>({id,account_id:'a',occurred_on:'2026-10-11',kind:'expense',amount_cents:9900}));assert.equal(suggestMatches(b,rows).length,2);});
test('merchant history wins over generic rules, tied history needs review',()=>{const row={amount_cents:-2000,description:'Canva'};assert.equal(suggestCategory(row).category,'Software & subscriptions');const history=[{kind:'expense',contact:'Canva',category:'Marketing & advertising'}];assert.equal(suggestCategory(row,history).category,'Marketing & advertising');assert.equal(suggestCategory({amount_cents:-20,description:'Unknown'}).confidence,'low');});
test('expense choices remain role-specific and income choices use the requested order',()=>{assert.ok(categoriesFor('loan_officer').expense.includes('NMLS & licensing'));assert.ok(!categoriesFor('loan_officer').expense.includes('MLS & association dues'));for(const role of ['realtor','loan_officer','both']){
 assert.deepEqual(categoriesFor(role).income,['Revenue share','Referral fees','Consulting','Bonus income','Reimbursements','Commission income','Other income']);
}});
test('reconciliation requires actual balances, exact matches, and no bank changes',()=>{const b=[{id:'b',posted_on:'2026-10-11',amount_cents:100,review_status:'active'}];const l=[{id:'t',kind:'income',amount_cents:100}];const m=[{bank_transaction_id:'b',transaction_id:'t'}];const range={start:'2026-10-01',end:'2026-10-31',beginning:'0',ending:'1'};assert.equal(reconciliationSummary(b,l,m,range).ready,true);assert.equal(reconciliationSummary(b,l,[],range).ready,false);assert.equal(reconciliationSummary(b,l,m,{...range,beginning:''}).ready,false);assert.equal(reconciliationSummary([{...b[0],needs_review:true}],l,m,range).ready,false);assert.equal(signed({kind:'transfer_in',amount_cents:500}),500);});
test('AI extraction flags unbalanced commissions and rejects unsafe amounts',()=>{const x={confidence:'high',rows:[],warnings:[],gross_cents:10000,split_cents:1000,fees_cents:500,net_cents:9000};assert.equal(validateExtraction(x,'commission').warnings.length,1);assert.throws(()=>validateExtraction({...x,amount_cents:1.5},'receipt'));});
