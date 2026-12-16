export function reviewQueue({bank=[],matches=[],documents=[]},accountId='') {
  const matched=new Set(matches.map(m=>m.bank_transaction_id));
  const counts=new Map(),open=[];
  let total=0;
  for(const row of bank){
    if(!row.needs_review && (['ignored','removed'].includes(row.review_status)||matched.has(row.id)))continue;
    total++;
    counts.set(row.account_id,(counts.get(row.account_id)||0)+1);
    if(!accountId||row.account_id===accountId)open.push(row);
  }
  // Pending documents have no account until approved.
  const docs=accountId?[]:documents.filter(d=>d.status!=='approved'&&d.kind!=='statement');
  return {open,docs,counts,total};
}
