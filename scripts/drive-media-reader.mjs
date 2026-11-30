// Server-side read-only media utility. Inject an authorized Google access token provider and fetch.
export function createDriveReader({rootId, getAccessToken, request, maxBytes=12*1024*1024}) {
  const folderMime="application/vnd.google-apps.folder";
  const accepted=new Set(["image/jpeg","image/png","image/webp"]);
  const fields="id,name,mimeType,parents,trashed,size,version,modifiedTime,capabilities(canDownload)";
  const idOk=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(id);
  if(!idOk(rootId)||typeof getAccessToken!=="function"||typeof request!=="function"||!Number.isSafeInteger(maxBytes)||maxBytes<1) throw Error("invalid_configuration");
  async function call(path,params={}) {
    const token=await getAccessToken();
    if(typeof token!=="string"||!token) throw Error("drive_not_authorized");
    const query=Object.entries(params).map(([k,v])=>encodeURIComponent(k)+"="+encodeURIComponent(v)).join("&");
    const response=await request("https://www.googleapis.com/drive/v3/"+path+(query?"?"+query:""),{method:"GET",headers:{Authorization:"Bearer "+token},redirect:"error"});
    if(!response.ok) throw Error("drive_request_failed_"+response.status);
    return response;
  }
  async function metadata(id) {
    if(!idOk(id)) throw Error("invalid_file_id");
    const file=await (await call("files/"+id,{fields,supportsAllDrives:"true"})).json();
    if(file.id!==id||file.trashed!==false) throw Error("file_unavailable");
    return file;
  }
  async function inFolder(file) {
    let current=file;const seen=new Set();
    for(let i=0;i<32;i++){
      if(seen.has(current.id)) throw Error("invalid_parent_chain");
      seen.add(current.id);
      if(current.id===rootId){
        if(current.mimeType!==folderMime) throw Error("invalid_root");
        return true;
      }
      if(!Array.isArray(current.parents)||current.parents.length!==1) throw Error("outside_image_library");
      current=await metadata(current.parents[0]);
      if(current.mimeType!==folderMime) throw Error("outside_image_library");
    }
    throw Error("parent_depth_exceeded");
  }
  async function list(folderId=rootId,pageToken){
    const folder=await metadata(folderId);
    if(folder.mimeType!==folderMime) throw Error("not_a_folder");
    await inFolder(folder);
    const result=await (await call("files",{q:"'"+folderId+"' in parents and trashed = false",fields:"nextPageToken,incompleteSearch,files("+fields+")",pageSize:"100",supportsAllDrives:"true",includeItemsFromAllDrives:"true",...(pageToken?{pageToken}:{})})).json();
    if(result.incompleteSearch) throw Error("incomplete_drive_search");
    return {files:(result.files??[]).filter(f=>f.trashed===false&&idOk(f.id)&&f.parents?.length===1&&f.parents[0]===folderId&&(f.mimeType===folderMime||accepted.has(f.mimeType))).map(f=>({id:f.id,name:f.name,mimeType:f.mimeType,size:f.size??null,modifiedTime:f.modifiedTime??null})),nextPageToken:result.nextPageToken??null};
  }
  function matchesMime(bytes,mime){
    if(mime==="image/jpeg") return bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
    if(mime==="image/png") return bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
    return bytes.length>=12&&[82,73,70,70].every((v,i)=>bytes[i]===v)&&[87,69,66,80].every((v,i)=>bytes[i+8]===v);
  }
  async function download(fileId){
    const before=await metadata(fileId);
    await inFolder(before);
    if(!accepted.has(before.mimeType)||before.capabilities?.canDownload!==true) throw Error("unsupported_or_unavailable_image");
    const size=Number(before.size);
    if(!Number.isSafeInteger(size)||size<1||size>maxBytes||typeof before.version!=="string") throw Error("invalid_image_size_or_version");
    const response=await call("files/"+fileId,{alt:"media",supportsAllDrives:"true"});
    const reader=response.body?.getReader();
    if(!reader) throw Error("missing_image_stream");
    const chunks=[];let total=0;
    try{
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        total+=value.byteLength;
        if(total>maxBytes||total>size){await reader.cancel();throw Error("image_size_exceeded");}
        chunks.push(value);
      }
    }finally{reader.releaseLock();}
    if(total!==size)throw Error("image_size_mismatch");
    const bytes=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    if(!matchesMime(bytes,before.mimeType))throw Error("invalid_image_signature");
    const after=await metadata(fileId);
    await inFolder(after);
    if(after.version!==before.version||after.size!==before.size||after.mimeType!==before.mimeType||after.capabilities?.canDownload!==true)throw Error("image_changed");
    return {id:fileId,name:after.name,mimeType:after.mimeType,version:after.version,bytes};
  }
  return {list,download};
}
