// Explicitly selected approved wording, separate from model generation and evidence.
export function selectMessagingReferences(ids,rows){
 if(!Array.isArray(ids)||ids.length>10||ids.some(x=>typeof x!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)))throw Error("invalid_message_ids");
 const wanted=[...new Set(ids.map(x=>x.toLowerCase()))];
 if(!Array.isArray(rows)||rows.length!==wanted.length)throw Error("messaging_reference_unavailable");
 return wanted.map(id=>{
  const row=rows.find(r=>r.id===id);
  if(!row||row.status!=="approved"||row.wording_locked!==true||typeof row.exact_text!=="string"||!row.exact_text.trim())throw Error("messaging_reference_unavailable");
  return {id:row.id,reference_type:"approved_user_authored_statement",claim_type:row.claim_type,verification_status:row.verification_status,exact_text:row.exact_text,caption_exact:row.caption_exact??null,source_url:row.source_url??null,source_reference:row.source_reference??null,language_code:row.language_code,updated_at:row.updated_at,evidence_of_completion:false};
 });
}
