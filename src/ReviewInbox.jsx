import {reviewQueue} from './lib/reviewQueue';
import React,{useEffect,useState} from 'react';
import {CheckCircle2,Sparkles,ArrowRight,Receipt} from 'lucide-react';
import {supabase} from './lib/supabase';
import {api,rpc} from './lib/api';
import {categoriesFor,money,suggestCategory,suggestMatches} from './lib/bookkeeping';
function BankReview({row,ledger,matches,role,onSaved,onNotice,onCommission,onAccount,demo}) {
 const initial=suggestCategory(row,ledger,role);
 const [suggestion,setSuggestion]=useState(initial),[category,setCategory]=useState(initial.category),[purpose,setPurpose]=useState(''),[busy,setBusy]=useState(false),[confirmSeparate,setConfirmSeparate]=useState(false);
 const candidates=suggestMatches(row,ledger,matches),kind=Number(row.amount_cents)>0?'income':'expense';
 const options=categoriesFor(role)[kind];
 useEffect(()=>{const next=suggestCategory(row,ledger,role);setSuggestion(next);setCategory(next.category);},[role,row.id]);
 async function run(action){setBusy(true);try{await action();onSaved();}catch(e){onNotice(e.message);}finally{setBusy(false);}}
 async function match(candidate){await run(()=>rpc('match_bank_entries',{p_bank_id:row.id,p_entry_ids:candidate.entries.map(x=>x.id)}));}
 async function record(){if(category==='Commission income'){onCommission(row);return;}await run(()=>rpc('record_bank_entry',{p_bank_id:row.id,p_category:category,p_description:row.description,p_property:'',p_purpose:purpose}));}
 async function askAI(){setBusy(true);try{const result=await api('/api/assistant/category',{bank_id:row.id});setSuggestion(result);setCategory(options.includes(result.category)?result.category:initial.category);}catch(e){onNotice(e.message);}finally{setBusy(false);}}
 return <article className="review-card"><div className="review-card-head"><div><strong>{row.description}</strong><small>{row.posted_on} · {row.account_name}</small></div><strong className={kind}>{money(row.amount_cents)}</strong></div>
 {row.needs_review?<div className="notice-card"><p>{row.review_note}</p>{row.pending_update?.amount_cents!=null&&<p>New amount: {money(row.pending_update.amount_cents)}</p>}<p>Accepting a bank change clears its match so you can compare it again. Book entries are kept.</p><button className="button subtle" disabled={busy||demo} onClick={()=>run(()=>rpc('review_bank_change',{p_bank_id:row.id}))}>Accept bank change</button><button className="link-button" onClick={()=>onAccount(row.account_id)}>Open account / statements</button></div>:<>
 {candidates.length>0&&<div className="match-suggestions"><strong>{candidates.length===1?'Possible match in your books':'Choose the correct match'}</strong>{candidates.map((x,i)=><div key={i}><p>{x.entries.map(e=>e.description).join(' + ')}</p><small>{x.reason}</small><button disabled={busy||demo} className="button primary" onClick={()=>match(x)}>Confirm match</button></div>)}</div>}
 <div className="category-suggestion"><small>{suggestion.source} · {suggestion.confidence} confidence</small><p>{suggestion.reason}</p><label>Category<select value={category} onChange={e=>setCategory(e.target.value)}>{options.map(x=><option key={x}>{x}</option>)}</select></label>{kind==='expense'&&<label>Business purpose<input value={purpose} onChange={e=>setPurpose(e.target.value)} placeholder="What was this for?"/></label>}</div>
 {candidates.length>0&&<label className="check-label"><input type="checkbox" checked={confirmSeparate} onChange={e=>setConfirmSeparate(e.target.checked)}/> This is a different transaction from the suggested matches.</label>}
 <div className="review-actions"><button className="button primary" disabled={busy||demo||(candidates.length>0&&!confirmSeparate)||(kind==='expense'&&!purpose.trim())} onClick={record}>{busy?'Working…':category==='Commission income'?'Record commission':kind==='income'?'Approve as income':'Approve as expense'}</button>{kind==='income'&&category!=='Commission income'&&<button className="button subtle" disabled={busy||demo} onClick={()=>onCommission(row)}>Record commission</button>}<button className="button subtle" disabled={busy||demo} onClick={askAI}><Sparkles size={15}/> Ask AI</button><select aria-label="Transfer or personal money" defaultValue="" disabled={busy||demo} onChange={e=>{const type=e.target.value;e.target.value='';if(type)run(()=>rpc('record_nonbusiness_entry',{p_bank_id:row.id,p_type:type}));}}><option value="">Transfer or personal money…</option><option>Transfer between accounts</option><option>Personal / owner money</option></select><button className="link-button" onClick={()=>onAccount(row.account_id)}>More options <ArrowRight size={13}/></button></div></>}
 </article>;
}
export default function ReviewInbox({accountId,onSelectAccount,bank=[],ledger=[],matches=[],documents=[],accounts=[],role,onNotice,onSaved,onDocuments,onCommission,onAccount,demo}) {
 const selected=accounts.find(a=>a.id===accountId);
 const {open,docs,counts,total}=reviewQueue({bank,matches,documents},selected?.id);
 const [visible,setVisible]=useState(20);
 function changeAccount(id){setVisible(20);onSelectAccount(id);}
 const bankLabel=open.length===1?'1 bank item':open.length+' bank items';
 return <><div className="page-heading"><div><span className="eyebrow">A FEW SMALL STEPS</span><h1>Review your books</h1>
 <p aria-live="polite">{selected?`${selected.name} · ${bankLabel} to review`:`${bankLabel} and ${docs.length} ${docs.length===1?'document':'documents'} to review`}</p></div><button className="button subtle" onClick={onDocuments}><Receipt size={16}/> Add receipt</button></div>
 <div className="review-account"><label htmlFor="review-account">Account</label>
 <select id="review-account" value={selected?.id||''} onChange={event=>changeAccount(event.target.value)}>
   <option value="">All accounts ({total})</option>
   {accounts.map(a=><option key={a.id} value={a.id}>{a.name} ({counts.get(a.id)||0})</option>)}
 </select>
 {selected&&<button className="link-button" onClick={()=>changeAccount('')}>Show all accounts</button>}</div>
 {docs.length>0&&<section className="panel review-docs"><div><h2>{docs.length} documents ready to review</h2><p>Check extracted details and connect receipts to existing entries.</p></div><button className="button primary" onClick={onDocuments}>Review documents</button></section>}
 <div className="review-grid">{open.slice(0,visible).map(row=><BankReview key={row.id} row={{...row,account_name:accounts.find(x=>x.id===row.account_id)?.name||'Account'}} ledger={ledger} matches={matches} role={role} onNotice={onNotice} onSaved={onSaved} onCommission={onCommission} onAccount={onAccount} demo={demo}/>)}</div>{open.length>visible&&<button className="button subtle" onClick={()=>setVisible(n=>n+20)}>Show more</button>}
 {!open.length&&!docs.length&&<section className="panel empty-panel"><CheckCircle2 size={36}/><h2>{selected?'All reviewed for '+selected.name:'All reviewed'}</h2><p>{selected?'No bank items need review for this account.':'New bank activity and uploaded documents will appear here. Complete monthly statements in Accounts.'}</p><button className="button primary" onClick={()=>onAccount(selected?.id||accounts[0]?.id)}>Open accounts</button></section>}</>;
}
