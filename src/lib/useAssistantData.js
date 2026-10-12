import {useState,useEffect} from 'react';
import {supabase} from './supabase';
export async function allRows(table,order='created_at') {let result=[];for(let offset=0;;offset+=1000){const {data,error}=await supabase.from(table).select('*').order(order,{ascending:false}).order('id',{ascending:false}).range(offset,offset+999);if(error)throw error;result.push(...data);if(data.length<1000)return result;}}
export default function useAssistantData(userId,version,onNotice){
 const [data,setData]=useState({bank:[],matches:[],documents:[]});
 useEffect(()=>{if(!userId)return;let active=true;
 const load=()=>Promise.all([allRows('bank_transactions','posted_on'),allRows('documents'),(async()=>{let rows=[];for(let offset=0;;offset+=1000){const {data,error}=await supabase.from('bank_matches').select('*').order('bank_transaction_id').order('transaction_id').range(offset,offset+999);if(error)throw error;rows.push(...data);if(data.length<1000)return rows;}})()]).then(([bank,documents,matches])=>{if(active)setData({bank,documents,matches});}).catch(e=>{if(active)onNotice('Could not refresh your review inbox: '+e.message);});
 load();const timer=setInterval(load,60000);return()=>{active=false;clearInterval(timer);};},[userId,version]);return data;
}
