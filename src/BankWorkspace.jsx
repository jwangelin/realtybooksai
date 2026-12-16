import ImportSettings from './ImportSettings';
import {dateKey,importStart,fromDate,displayDate} from './lib/importStart';
import React, {useEffect, useMemo, useState} from 'react';
import {FileUp, Link2, RefreshCw} from 'lucide-react';
import {supabase} from './lib/supabase';
import {api,rpc,uploadDocument} from './lib/api';
import {suggestMatches,normalizeMerchant} from './lib/bookkeeping';
import {rowFingerprint, rowsFromCsv, rowsFromPdf} from './lib/bankImport';

const money = cents => new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'}).format((cents || 0) / 100);
const signed = entry => (['income','transfer_in'].includes(entry.kind) ? 1 : -1) * entry.amount_cents;
const today = () => new Date().toISOString().slice(0, 10);
const startOfMonth = () => `${today().slice(0, 7)}-01`;

export default function BankWorkspace({start,account, ledger, userId, onNotice,onSaved=()=>{},onReview=()=>{}}) {
  const [date,setDate]=useState(start);
  useEffect(()=>setDate(start),[start]);

  async function saveDate(){
    if(date===start)return;
    const data={[dateKey(account.id)]:date||null};
    importStart({user_metadata:data},account.id);
    const {error}=await supabase.auth.updateUser({data});
    if(error)throw error;
  }

  async function saveSetting(){
    setBusy(true);
    try{await saveDate();onNotice('Import date saved for '+account.name+'.');}
    catch(error){onNotice(error.message);}
    finally{setBusy(false);}
  }

  const [statementDocument,setStatementDocument]=useState(null);
  const [readingEnabled,setReadingEnabled]=useState(false);
  const [statementWarnings,setStatementWarnings]=useState([]);
  const [statementReadError,setStatementReadError]=useState('');
  const [bank, setBank] = useState([]);
  const [matches, setMatches] = useState([]);
  const [history, setHistory] = useState([]);
  const [preview, setPreview] = useState([]);
  const [source, setSource] = useState('csv');
  const [selectedBank, setSelectedBank] = useState(null);
  const [selectedLedger, setSelectedLedger] = useState([]);
  const [range, setRange] = useState({start: startOfMonth(), end: today(), beginning: '', ending: ''});
  const [busy, setBusy] = useState(false);
  const [plaidEnabled, setPlaidEnabled] = useState(false);
  const [plaidStatus, setPlaidStatus] = useState(null);
  const [pendingToken, setPendingToken] = useState('');
  const [plaidAccounts, setPlaidAccounts] = useState([]);
  const [plaidAccountId, setPlaidAccountId] = useState('');
  const [institutionName, setInstitutionName] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      supabase.from('bank_transactions').select('*').eq('account_id', account.id).order('posted_on', {ascending: false}),
      supabase.from('bank_matches').select('bank_transaction_id,transaction_id'),
      supabase.from('reconciliations').select('*').eq('account_id', account.id).order('statement_end', {ascending: false})
    ]).then(([transactions, links, reconciliations]) => {
      if (!active) return;
      const error = transactions.error || links.error || reconciliations.error;
      if (error) onNotice(error.message);
      else { setBank(transactions.data || []); setMatches(links.data || []); setHistory(reconciliations.data || []); }
    });
    return () => { active = false; };
  }, [account.id, version,ledger]);

  useEffect(() => {
    let active = true;
    fetch('/api/assistant/config').then(r=>r.json()).then(x=>active&&setReadingEnabled(x.enabled)).catch(()=>{});
    fetch('/api/plaid/config').then(response => response.json()).then(config => {
      if (!active) return;
      setPlaidEnabled(config.enabled);
      if (config.enabled) plaidRequest('/api/plaid/status', {account_id: account.id}).then(status => active && setPlaidStatus(status)).catch(error => onNotice(error.message));
    }).catch(() => {});
    return () => { active = false; };
  }, [account.id]);

  async function plaidRequest(path, body) {
    const {data: {session}} = await supabase.auth.getSession();
    if (!session) throw Error('Sign in again to connect a bank.');
    const response = await fetch(path, {method: 'POST', headers: {'content-type': 'application/json', authorization: `Bearer ${session.access_token}`}, body: JSON.stringify(body)});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Bank request failed.');
    return result;
  }

  async function loadPlaid() {
    if (window.Plaid) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
      script.onload = resolve;
      script.onerror = () => reject(Error('Could not load Plaid Link.'));
      document.head.appendChild(script);
    });
  }

  async function launchPlaid(linkToken, redirect = false, updateMode = false) {
    await loadPlaid();
    const handler = window.Plaid.create({
      token: linkToken,
      ...(redirect ? {receivedRedirectUri: window.location.href} : {}),
      onSuccess: (publicToken, metadata) => {
        sessionStorage.removeItem('realtybooks_plaid_link_token');
        sessionStorage.removeItem('realtybooks_plaid_account');
        if (window.location.search.includes('oauth_state_id')) window.history.replaceState({}, '', window.location.pathname);
        const repairing=updateMode||sessionStorage.getItem('realtybooks_plaid_update')==='true';sessionStorage.removeItem('realtybooks_plaid_update');if(repairing){syncPlaid();return;}
        setPendingToken(publicToken);
        setPlaidAccounts(metadata.accounts || []);
        setPlaidAccountId(metadata.accounts?.[0]?.id || '');
        setInstitutionName(metadata.institution?.name || '');
      },
      onExit: (error) => { if (error) onNotice(error.display_message || 'Bank connection was cancelled.'); }
    });
    handler.open();
  }

  useEffect(() => {
    if (!plaidEnabled || !window.location.search.includes('oauth_state_id')) return;
    if (sessionStorage.getItem('realtybooks_plaid_account') !== account.id) return;
    const token = sessionStorage.getItem('realtybooks_plaid_link_token');
    if (token) launchPlaid(token, true).catch(error => onNotice(error.message));
  }, [plaidEnabled, account.id]);

  async function connectPlaid(updateMode=false) {
    setBusy(true);
    try {
      await saveDate();
      const {link_token} = await plaidRequest('/api/plaid/link-token', {account_id: account.id,update:updateMode===true});
      sessionStorage.setItem('realtybooks_plaid_update',String(updateMode===true));
      sessionStorage.setItem('realtybooks_plaid_link_token', link_token);
      sessionStorage.setItem('realtybooks_plaid_account', account.id);
      await launchPlaid(link_token,false,updateMode===true);
    } catch (error) { onNotice(error.message); }
    finally { setBusy(false); }
  }

  async function finishPlaid() {
    if (!pendingToken || !plaidAccountId) return;
    setBusy(true);
    try {
      await saveDate();
      await plaidRequest('/api/plaid/exchange', {account_id: account.id, public_token: pendingToken, plaid_account_id: plaidAccountId, institution_name: institutionName});
      setPendingToken(''); setPlaidAccounts([]);
      setPlaidStatus({connected: true, institution_name: institutionName});
      await syncPlaid();
    } catch (error) { onNotice(error.message); }
    finally { setBusy(false); }
  }

  async function syncPlaid() {
    setBusy(true);
    try {
      const result = await plaidRequest('/api/plaid/sync', {account_id: account.id});
      setVersion(value => value + 1);onSaved();setPlaidStatus(current=>({...current,last_synced_at:result.last_synced_at,last_sync_error:null}));
      onNotice(`Bank sync complete. ${result.imported} transaction rows received.${result.skipped?' Skipped '+result.skipped+' earlier rows.':''}`);
    } catch (error) { onNotice(error.message); }
    finally { setBusy(false); }
  }

  const bookRows = useMemo(() => ledger.filter(row => row.account_id === account.id), [ledger, account.id]);
  const usedIds = new Set(matches.map(match => match.transaction_id));
  const chosen = bank.find(row => row.id === selectedBank);
  const existing = matches.filter(match => match.bank_transaction_id === selectedBank)
    .map(match => bookRows.find(row => row.id === match.transaction_id)).filter(Boolean);
  const existingTotal = existing.reduce((sum, row) => sum + signed(row), 0);
  const pickedTotal = selectedLedger.reduce((sum, id) => sum + signed(bookRows.find(row => row.id === id)), 0);
  const eligible = bookRows.filter(row => !usedIds.has(row.id) && (!chosen || Math.abs(new Date(row.occurred_on) - new Date(chosen.posted_on)) <= 45 * 86400000));
  const periodBank = bank.filter(row => row.posted_on >= range.start && row.posted_on <= range.end && !['removed','ignored'].includes(row.review_status));
  const unmatched = periodBank.filter(row => matches.filter(link => link.bank_transaction_id === row.id)
    .reduce((sum, link) => sum + signed(bookRows.find(entry => entry.id === link.transaction_id) || {kind: 'income', amount_cents: 0}), 0) !== row.amount_cents);
  const clearedTotal = periodBank.reduce((sum, row) => sum + matches.filter(link => link.bank_transaction_id === row.id)
    .reduce((part, link) => part + signed(bookRows.find(entry => entry.id === link.transaction_id) || {kind: 'income', amount_cents: 0}), 0), 0);
  const outstanding = bookRows.filter(row => row.occurred_on >= range.start && row.occurred_on <= range.end && !usedIds.has(row.id));
  const beginning = Math.round(Number(range.beginning) * 100);
  const ending = Math.round(Number(range.ending) * 100);
  const difference = beginning + clearedTotal - ending;
  const ready = range.start <= range.end && range.beginning !== '' && range.ending !== '' && Number.isSafeInteger(beginning) && Number.isSafeInteger(ending) && unmatched.length === 0 && difference === 0 && !periodBank.some(row=>row.needs_review);

  async function openFile(event) {
    const file=event.target.files?.[0];if(!file)return;setBusy(true);setPreview([]);setStatementWarnings([]);setStatementReadError('');
    try {
      const kind=file.name.toLowerCase().endsWith('.csv')?'csv':'pdf';let parsed;
      if(kind==='pdf' && readingEnabled){
        const uploaded=await uploadDocument(file,'statement',userId);setStatementDocument(uploaded);
        const doc=uploaded.extracted?uploaded:await api('/api/assistant/extract',{document_id:uploaded.id});
        const x=doc.extracted;setStatementDocument(doc);setStatementWarnings(x.warnings||[]);
        if(x.statement_start&&x.statement_end)setRange({start:x.statement_start,end:x.statement_end,beginning:x.beginning_balance_cents==null?'':String(x.beginning_balance_cents/100),ending:x.ending_balance_cents==null?'':String(x.ending_balance_cents/100)});
        parsed=x.rows.map((r,i)=>({posted_on:r.date,description:r.description,amount_cents:r.amount_cents,line:i+1}));
      } else {
        parsed=kind==='pdf'?await rowsFromPdf(file):rowsFromCsv(await file.text());setStatementDocument(null);
      }
      if(!parsed.length)throw Error('No transaction rows were found. Enter the statement balances and review any bank activity already synced.');
      const total=parsed.length;
      parsed=fromDate(parsed,start);
      if(total>parsed.length){
        const message=`Skipped ${total-parsed.length} rows before ${displayDate(start)}.`;
        setStatementWarnings(current=>[...current,message]);
        if(!parsed.length){onNotice(message);return;}
      }
      const consumed=new Set();
      parsed=parsed.map(row=>{const duplicate=bank.find(x=>!consumed.has(x.id)&&x.review_status!=='removed'&&x.review_status!=='ignored'&&x.posted_on===row.posted_on&&Number(x.amount_cents)===row.amount_cents&&normalizeMerchant(x.description)===normalizeMerchant(row.description));if(duplicate)consumed.add(duplicate.id);return {...row,skip:!!duplicate,duplicate:!!duplicate};});
      setSource(kind);setPreview(parsed);onNotice('Review the statement amounts and any duplicates before importing.');
    }catch(error){setStatementReadError(error.message);onNotice(error.message);}finally{setBusy(false);event.target.value='';}
  }

  async function importRows() {
    setBusy(true);
    try {
      const invalid = preview.filter(row=>!row.skip).find(row => !row.posted_on || !row.description.trim() || !Number.isSafeInteger(row.amount_cents) || row.amount_cents === 0);
      if (invalid) throw Error('Correct every date, description, and amount before importing.');
      const {data,error:authError}=await supabase.auth.getUser();
      if(authError||data.user?.id!==userId)throw Error('Sign in again before importing.');
      const cutoff=importStart(data.user,account.id);
      if(cutoff && preview.some(row=>!row.skip && row.posted_on<cutoff))
        throw Error('Uncheck rows before '+displayDate(cutoff)+' or change the import date.');
      const payload = await Promise.all(preview.filter(row=>!row.skip).map(async row => ({
        user_id: userId, account_id: account.id, source,
        external_id: await rowFingerprint(row), posted_on: row.posted_on,
        description: row.description.trim(), amount_cents: row.amount_cents
      })));
      if(!payload.length){setPreview([]);onNotice('All rows were already imported. Review the statement balances below.');return;}
      const {error} = await supabase.from('bank_transactions').upsert(payload, {onConflict: 'user_id,account_id,source,external_id', ignoreDuplicates: true});
      if (error) throw error;
      setPreview([]); setVersion(value => value + 1);onSaved(); onNotice('Statement rows imported. Existing duplicates were skipped.');
    } catch (error) { onNotice(error.message); }
    finally { setBusy(false); }
  }

  async function matchEntries() {
    if (!chosen || !selectedLedger.length || existingTotal + pickedTotal !== chosen.amount_cents) return;
    setBusy(true);
    try {await rpc('match_bank_entries',{p_bank_id:chosen.id,p_entry_ids:[...existing.map(x=>x.id),...selectedLedger]});setSelectedLedger([]);setSelectedBank(null);setVersion(v=>v+1);onSaved();onNotice('Bank activity matched to your books.');}catch(error){onNotice(error.message);}finally{setBusy(false);}
  }

  async function removeMatches() {
    if (!chosen) return;
    setBusy(true);
    const {error} = await supabase.from('bank_matches').delete().eq('bank_transaction_id', chosen.id);
    setBusy(false);
    if (error) onNotice(error.message);
    else { setSelectedLedger([]); setVersion(value => value + 1); onNotice('Match cleared.'); }
  }

  async function reconcile() {
    if (!ready) return;
    setBusy(true);
    try {await rpc('finish_reconciliation',{p_account_id:account.id,p_start:range.start,p_end:range.end,p_beginning:beginning,p_ending:ending,p_document_id:statementDocument?.id||null});setVersion(v=>v+1);onSaved();onNotice('Your books match this statement. The period is now complete.');}catch(error){onNotice(error.message);}finally{setBusy(false);}
  }

  const picker=<ImportSettings start={start} date={date} setDate={setDate} save={saveSetting} busy={busy || preview.length>0} pending={!!pendingToken}/>;
  return <div className="bank-workspace"><div className="reconciliation-steps"><span className="active">1. Bring in activity</span><span className={!unmatched.length?'active':''}>2. Review & match</span><span className={ready?'active':''}>3. Balance the statement</span></div>
    <section className="panel bank-section">
      <div className="panel-head"><div><h2>Bank statement for {account.name}</h2><p>Import activity, then match each bank line with the entries already in your books.</p></div></div>
      {!pendingToken&&picker}
      <div className="plaid-controls"><button className="button primary" disabled={!plaidEnabled || busy || !!pendingToken || plaidStatus?.connected} onClick={()=>connectPlaid(false)}>Connect with Plaid</button>{plaidStatus?.connected && <><span>Connected: {plaidStatus.institution_name || 'Bank'}</span><button className="button subtle" disabled={busy||date!==start} onClick={syncPlaid}>Sync now</button>{plaidStatus.last_sync_error&&<button className="button subtle" disabled={busy} onClick={()=>connectPlaid(true)}>Reconnect bank</button>}</>}{plaidStatus?.connected&&<span>Automatic updates every 6 hours · Last updated {plaidStatus.last_synced_at?new Date(plaidStatus.last_synced_at).toLocaleString():'Waiting for first update'}{plaidStatus.environment==='sandbox'?' · Test bank connection':''}{plaidStatus.last_sync_error?' · Update needs attention':''}</span>}{!plaidEnabled && <span>Plaid connection is being configured. Statement import is available now.</span>}</div>
      {pendingToken && <>{picker}<div className="plaid-select"><label>Bank account to connect<select value={plaidAccountId} onChange={event => setPlaidAccountId(event.target.value)}>{plaidAccounts.map(item => <option key={item.id} value={item.id}>{item.name} {item.mask ? `••${item.mask}` : ''}</option>)}</select></label><button className="button primary" disabled={busy || !plaidAccountId} onClick={finishPlaid}>Use this account</button></div></>}
      <label className="button subtle bank-file"><FileUp size={17}/> Import statement CSV or PDF<input type="file" accept=".csv,.pdf,text/csv,application/pdf" onChange={openFile} disabled={busy||date!==start||!!pendingToken}/></label>
      <p className="muted">PDF imports work for text-based statements. Review every extracted amount and its sign before importing; scanned PDFs need a CSV export.</p>
      {preview.length > 0 && <div className="bank-preview"><h3>Review imported rows</h3><div className="bank-table-scroll"><table><thead><tr><th>Date</th><th>Description</th><th>Amount (deposits +, withdrawals −)</th><th/><th>Include</th></tr></thead><tbody>{preview.map((row, index) => <tr key={index}><td><input type="date" min={start||undefined} value={row.posted_on || ''} onChange={event => setPreview(current => current.map((entry, i) => i === index ? {...entry, posted_on: event.target.value} : entry))}/></td><td><input value={row.description} onChange={event => setPreview(current => current.map((entry, i) => i === index ? {...entry, description: event.target.value} : entry))}/></td><td><input type="number" step="0.01" value={row.amount_cents / 100} onChange={event => setPreview(current => current.map((entry, i) => i === index ? {...entry, amount_cents: Math.round(Number(event.target.value) * 100)} : entry))}/></td><td><button className="link-button" onClick={() => setPreview(current => current.filter((_, i) => i !== index))}>Remove</button></td><td><label><input type="checkbox" checked={!row.skip} onChange={event=>setPreview(rows=>rows.map((r,i)=>i===index?{...r,skip:!event.target.checked}:r))}/>{row.duplicate?'Already imported?':'Include'}</label></td></tr>)}</tbody></table></div><div className="bank-actions"><button className="button subtle" onClick={() => setPreview([])}>Cancel</button><button className="button primary" disabled={busy} onClick={importRows}>Import {preview.filter(x=>!x.skip).length} rows</button></div></div>}
      {statementReadError&&<p role="alert" className="warning-text">{statementReadError}</p>}{statementWarnings.map((x,i)=><p className="warning-text" key={i}>{x}</p>)}<div className="bank-actions"><button className="button primary" onClick={onReview}>Review categories & suggested matches</button></div><div className="bank-table-scroll"><table><thead><tr><th>Bank date</th><th>Bank description</th><th>Amount</th><th>Match</th></tr></thead><tbody>{bank.filter(row=>!['ignored','removed'].includes(row.review_status)).map(row => { const linked = matches.filter(match => match.bank_transaction_id === row.id).map(match => bookRows.find(entry => entry.id === match.transaction_id)).filter(Boolean); const matched = linked.reduce((sum, entry) => sum + signed(entry), 0); return <tr key={row.id}><td>{row.posted_on}</td><td>{row.description}</td><td className="numeric">{money(row.amount_cents)}</td><td>{row.needs_review&&<span className="warning-text">Bank changed · </span>}<button className="link-button" disabled={row.needs_review} onClick={() => { setSelectedBank(row.id); setSelectedLedger([]); }}>{matched === row.amount_cents ? `Matched (${linked.length})` : <><Link2 size={14}/> Match entries</>}</button></td></tr>; })}</tbody></table>{!bank.length && <p className="muted">Import a bank statement to begin matching.</p>}</div>
    </section>

    {chosen && <section className="panel bank-section"><h2>Match {money(chosen.amount_cents)} · {chosen.description}</h2><p>Choose one or more book entries. Their signed total must equal this bank amount. A net commission deposit can match its gross income, broker split, and broker fees together.</p>{suggestMatches(chosen,bookRows,matches).map((candidate,i)=><div className="notice-card" key={i}><p>{candidate.entries.map(x=>x.description).join(' + ')}</p><small>{candidate.reason}</small><button className="button subtle" onClick={()=>setSelectedLedger(candidate.entries.map(x=>x.id))}>Use suggested match</button></div>)}<div className="match-amount"><span>Selected: <strong>{money(existingTotal + pickedTotal)}</strong></span><span>Remaining: <strong>{money(chosen.amount_cents - existingTotal - pickedTotal)}</strong></span></div>{existing.map(entry => <p className="matched-entry" key={entry.id}>✓ {entry.occurred_on} · {entry.description} · {money(signed(entry))}</p>)}<div className="match-options">{eligible.map(entry => <label key={entry.id}><input type="checkbox" checked={selectedLedger.includes(entry.id)} onChange={event => setSelectedLedger(current => event.target.checked ? [...current, entry.id] : current.filter(id => id !== entry.id))}/><span>{entry.occurred_on} · {entry.description}</span><strong>{money(signed(entry))}</strong></label>)}{!eligible.length && <p className="muted">No unmatched book entries within 45 days. Record the missing income or expense first, then return here.</p>}</div><div className="bank-actions"><button className="button subtle" onClick={() => setSelectedBank(null)}>Close</button>{existing.length > 0 && <button className="button subtle" disabled={busy} onClick={removeMatches}>Clear match</button>}<button className="button primary" disabled={busy || !selectedLedger.length || existingTotal + pickedTotal !== chosen.amount_cents} onClick={matchEntries}>Confirm match</button></div></section>}

    <section className="panel bank-section"><div className="panel-head"><div><h2>Month-end reconciliation</h2><p>Enter the beginning and ending balances shown on your bank statement.</p></div><RefreshCw size={18}/></div><div className="reconcile-grid"><label>Statement start<input type="date" value={range.start} onChange={event => setRange(value => ({...value, start: event.target.value}))}/></label><label>Statement end<input type="date" value={range.end} onChange={event => setRange(value => ({...value, end: event.target.value}))}/></label><label>Beginning balance<input type="number" step="0.01" value={range.beginning} onChange={event => setRange(value => ({...value, beginning: event.target.value}))} placeholder="0.00"/></label><label>Ending balance<input type="number" step="0.01" value={range.ending} onChange={event => setRange(value => ({...value, ending: event.target.value}))} placeholder="0.00"/></label></div><div className="reconcile-summary"><div><span>Cleared book activity</span><strong>{money(clearedTotal)}</strong></div><div><span>Calculated ending balance</span><strong>{range.beginning === '' ? '—' : money(beginning + clearedTotal)}</strong></div><div><span>Difference from statement</span><strong>{range.ending === '' || range.beginning === '' ? '—' : money(difference)}</strong></div><div><span>Unmatched bank rows</span><strong>{unmatched.length}</strong></div><div><span>Book entries not cleared by bank</span><strong>{outstanding.length}</strong></div></div><p><button className="link-button" onClick={onReview}>{unmatched.length} unmatched items — review these first</button></p><p className="muted">Outstanding book entries are shown for review. They do not affect the statement’s cleared balance until matched.</p><button className="button primary" disabled={!ready || busy || history.some(item => item.statement_start === range.start && item.statement_end === range.end)} onClick={reconcile}>Finish reconciliation</button>{history.length > 0 && <div className="reconcile-history"><h3>Completed statements</h3>{history.map(item => <div key={item.id}><p>{item.statement_start} to {item.statement_end} · Ending balance {money(item.ending_balance_cents)}</p><button className="button subtle" onClick={()=>setRange({start:new Date(new Date(item.statement_end+'T12:00:00').getTime()+86400000).toISOString().slice(0,10),end:today(),beginning:String(item.ending_balance_cents/100),ending:''})}>Continue next statement</button> <button className="link-button" disabled={busy} onClick={async()=>{if(!window.confirm('Reopen this statement for corrections? Your changes will be recorded in the history.'))return;try{await rpc('reopen_statement',{p_id:item.id});setVersion(v=>v+1);onSaved();onNotice('Statement reopened.');}catch(e){onNotice(e.message);}}}>Reopen for corrections</button></div>)}</div>}</section>
  </div>;
}
