import React from 'react';
import {displayDate} from './lib/importStart';

export default function ImportSettings({start,date,setDate,busy,save,pending}) {
  return <div className="import-settings">
    <div><h3>Import dates</h3>
      <p>{date&&date.length===10?'Include activity posted on or after '+displayDate(date)+'.':'Include all available activity.'} This applies only to this account’s bank syncs and statement imports.</p>
      <small>{pending?'Your date will be saved when you use this account.':'Existing transactions stay unchanged. To add older activity after moving the date back, upload a statement.'}</small>
    </div>
    <label>Import from<input type="date" min="0001-01-01" max="9999-12-31" value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/></label>
    {!pending&&<button type="button" className="button subtle" disabled={busy||date===start} onClick={save}>{date?'Save date':'Remove date limit'}</button>}
  </div>;
}
