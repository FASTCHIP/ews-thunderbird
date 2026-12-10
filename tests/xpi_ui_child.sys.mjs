// Test fixture only. Inspect the shipped options UI via its document; no external URLs or secrets.
export class EwsReaderQaChild extends JSWindowActorChild {
 receiveMessage(m){const d=this.document;const el=k=>d.getElementById(k);if(m.name==='snapshot'){return {loaded:!!el('boxes'),boxes:el('boxes')?.textContent||'',mode:el('mode')?.textContent||'',endpoint:el('endpoint')?.value||'',auth:el('auth')?.value||'',disabled:!!el('settings')?.disabled,message:el('message')?.textContent||''};}if(m.name==='save'){el('endpoint').value=m.data.endpoint;el('domains').value=m.data.domains;el('auth').value='basic';el('save').click();return true;}throw Error('unknown fixture command');}
}
