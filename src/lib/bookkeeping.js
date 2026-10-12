export const commonExpenses = ['Marketing & advertising','Lead generation','Software & subscriptions','Licensing & continuing education','Auto & transportation','Client gifts','Office supplies','Phone & internet','Insurance','Professional services','Business meals','Travel','Bank & payment fees','Other expense'];
export const roleLabels = {realtor:'Realtor',loan_officer:'Loan officer',both:'Realtor & loan officer'};
export function categoriesFor(role='realtor') {
  return {
    income: [...(role !== 'loan_officer' ? ['Revenue share','Referral fees','Consulting / BPO income'] : []), ...(role !== 'realtor' ? ['Origination fees','Processing fees'] : []), 'Bonus income','Reimbursements','Other income'],
    expense: [...(role !== 'loan_officer' ? ['Brokerage splits','Broker fees','MLS & association dues','Staging & photography','Desk fees'] : []), ...(role !== 'realtor' ? ['NMLS & licensing','Loan processing costs','Credit report fees'] : []), ...commonExpenses]
  };
}
export const allCategories = {income:[...new Set([...categoriesFor('both').income,'Commission income'])],expense:categoriesFor('both').expense};
export const money = cents => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((cents || 0)/100);
export const signed = entry => (['income','transfer_in'].includes(entry.kind) ? 1 : -1) * Number(entry.amount_cents);
export const localDate = () => new Date().toLocaleDateString('en-CA');
export function cents(value) { const n=Number(value); return value === '' || value == null || !Number.isFinite(n) ? null : Math.round(n*100); }
export const normalizeMerchant = text => String(text || '').toLowerCase().replace(/\b(pos|debit|purchase|payment|card|online)\b/g,'').replace(/\d+/g,'').replace(/[^a-z ]/g,' ').replace(/\s+/g,' ').trim();
const rules = [
  [/\b(zillow|realtor com|realtor\.com|boldleads|lendingtree)\b/,'Lead generation'],
  [/\b(mls|nar|bnar|association of realtors)\b/,'MLS & association dues'],
  [/\b(nmls)\b/,'NMLS & licensing'],
  [/\b(photography|photographer|staging|matterport)\b/,'Staging & photography'],
  [/\b(canva|adobe|docusign|zoom|dropbox|follow up boss|salesforce)\b/,'Software & subscriptions'],
  [/\b(facebook|meta ads|google ads|printing|signs)\b/,'Marketing & advertising'],
  [/\b(verizon|t mobile|comcast|spectrum|at&t)\b/,'Phone & internet'],
  [/\b(bank fee|service charge|wire fee)\b/,'Bank & payment fees']
];
export function suggestCategory(row,history=[],role='realtor') {
  const kind=Number(row.amount_cents)>0?'income':'expense';
  const allowed=categoriesFor(role)[kind];
  const merchant=normalizeMerchant(row.description || row.contact);
  const past=history.filter(x=>x.kind===kind && normalizeMerchant(x.contact || x.description)===merchant && allowed.includes(x.category));
  const votes=new Map(); past.forEach(x=>votes.set(x.category,(votes.get(x.category)||0)+1));
  const ordered=[...votes].sort((a,b)=>b[1]-a[1]);
  if(merchant && ordered.length && (ordered.length===1 || ordered[0][1]>ordered[1][1])) return {category:ordered[0][0],confidence:past.length>=2?'high':'medium',reason:`You previously used ${ordered[0][0]} for this merchant.`,source:'Your previous choices'};
  if(kind==='expense') for(const [pattern,category] of rules) if(pattern.test(String(row.description).toLowerCase()) && allowed.includes(category)) return {category,confidence:'medium',reason:'The merchant description suggests this category. Check its business purpose.',source:'Merchant rule'};
  return {category:kind==='income'?'Other income':'Other expense',confidence:'low',reason:kind==='income'?'Confirm whether this is income, a commission, or a transfer.':'Choose a category and confirm this was a business expense.',source:'Needs your input'};
}
export function suggestMatches(bank,ledger,matches=[]) {
  const used=new Set(matches.map(x=>x.transaction_id));
  const candidates=ledger.filter(x=>x.account_id===bank.account_id && !used.has(x.id) && Math.abs(new Date(x.occurred_on)-new Date(bank.posted_on))<=14*86400000);
  const groups=new Map();
  for(const entry of candidates) { const key=entry.commission_group_id || entry.id; groups.set(key,[...(groups.get(key)||[]),entry]); }
  return [...groups.values()].filter(group=>group.reduce((n,x)=>n+signed(x),0)===Number(bank.amount_cents)).map(entries=>({entries,reason:entries.length>1?'Gross commission minus its recorded split and fees equals this deposit.':'Same account and amount, within 14 days.'}));
}
export function reconciliationSummary(bank,ledger,matches,range) {
  const period=bank.filter(x=>x.posted_on>=range.start && x.posted_on<=range.end && x.review_status!=='ignored' && x.review_status!=='removed');
  const byId=new Map(ledger.map(x=>[x.id,x]));
  const matchedAmount=b=>matches.filter(x=>x.bank_transaction_id===b.id).reduce((n,x)=>n+(byId.has(x.transaction_id)?signed(byId.get(x.transaction_id)):0),0);
  const unmatched=period.filter(x=>matchedAmount(x)!==Number(x.amount_cents));
  const cleared=period.reduce((n,x)=>n+matchedAmount(x),0);
  const beginning=cents(range.beginning),ending=cents(range.ending);
  const changes=bank.filter(x=>x.needs_review && x.posted_on>=range.start && x.posted_on<=range.end);
  const difference=beginning===null||ending===null?null:beginning+cleared-ending;
  return {period,unmatched,cleared,changes,difference,ready:!!range.start&&range.start<=range.end&&beginning!==null&&ending!==null&&difference===0&&!unmatched.length&&!changes.length};
}
