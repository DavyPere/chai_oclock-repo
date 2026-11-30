// Source-scoped factual reporting context; no audience, campaign strategy, or persuasion scoring.
export function buildReportingContext({sourceRefs, corrections=[], preferences=[]}) {
  if(!Array.isArray(sourceRefs)||sourceRefs.length===0||sourceRefs.some(x=>typeof x!=="string"||!x.trim())) throw Error("source_refs_required");
  const refs=[...new Set(sourceRefs.map(x=>x.trim()))];
  const allowed={language:["en","sw"],length:["brief","standard"],date_format:["iso","day_month_year"],source_attribution:["inline","end"],paragraph_format:["single","multiple"],accessibility:["plain_language","standard"],factual_precision:["explicit_uncertainty"]};
  const format={};
  for(const p of preferences){
    if(!p||p.confirmed!==true||!Object.prototype.hasOwnProperty.call(allowed,p.key)||!allowed[p.key].includes(p.value))continue;
    if(Object.prototype.hasOwnProperty.call(format,p.key)&&format[p.key]!==p.value)throw Error("conflicting_confirmed_preferences");
    format[p.key]=p.value;
  }
  const verifiedCorrections=[];
  for(const c of corrections){
    if(!c||c.kind!=="factual_correction"||c.verified!==true||!refs.includes(c.source_ref))continue;
    if(typeof c.field!=="string"||!["date","time","location","name","quantity","status","attribution"].includes(c.field)||typeof c.corrected_value!=="string"||!c.corrected_value.trim()||c.corrected_value.length>500||typeof c.record_id!=="string"||!c.record_id.trim())continue;
    const existing=verifiedCorrections.find(x=>x.source_ref===c.source_ref&&x.field===c.field&&x.record_id===c.record_id);
    if(existing&&existing.corrected_value!==c.corrected_value)throw Error("conflicting_verified_corrections");
    if(!existing)verifiedCorrections.push({record_id:c.record_id,source_ref:c.source_ref,field:c.field,corrected_value:c.corrected_value.trim()});
  }
  return {source_refs:refs,format,verified_corrections:verifiedCorrections,requires_human_review:true};
}
