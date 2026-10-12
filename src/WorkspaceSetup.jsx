import React,{useState} from 'react';
import {Building2,Landmark,Check} from 'lucide-react';
import {supabase} from './lib/supabase';
import {roleLabels} from './lib/bookkeeping';
export default function WorkspaceSetup({profile,userId,onSaved,onNotice,demo=false}) {
 const [busy,setBusy]=useState(false);
 async function choose(profession){setBusy(true);try{if(!demo){const {error}=await supabase.from('workspace_profiles').upsert({user_id:userId,profession,onboarding_complete:true,updated_at:new Date().toISOString()});if(error)throw error;}onSaved(profession);}catch(e){onNotice(e.message);}finally{setBusy(false);}}
 return <section className="panel workspace-setup"><div><span className="eyebrow">MADE FOR YOUR WORK</span><h2>{profile?.onboarding_complete?'Your workspace':'What kind of work do you do?'}</h2><p>We’ll tailor categories and shortcuts. You can change this anytime.</p></div><div className="profession-options">{Object.entries(roleLabels).map(([value,label])=><button key={value} disabled={busy} className={'profession '+(profile?.profession===value?'selected':'')} onClick={()=>choose(value)}>{value==='loan_officer'?<Landmark size={20}/>:<Building2 size={20}/>}<strong>{label}</strong>{profile?.profession===value&&<Check size={17}/>}</button>)}</div></section>;
}
