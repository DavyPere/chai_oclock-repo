import test from "node:test";
import assert from "node:assert/strict";
import {createDriveReader} from "./drive-media-reader.mjs";
function fixture(){
 const root="rootFolder123",child="childFolder123",image="imageFile123",outside="outsideImage123";
 const folderMime="application/vnd.google-apps.folder";
 const file=(id,parent,mimeType,extra={})=>({id,name:id,parents:parent?[parent]:[],mimeType,trashed:false,...extra});
 const files={[root]:file(root,null,folderMime),[child]:file(child,root,folderMime),[image]:file(image,child,"image/jpeg",{size:"4",version:"1",capabilities:{canDownload:true}}),[outside]:file(outside,"otherFolder123","image/jpeg",{size:"4",version:"1",capabilities:{canDownload:true}}),otherFolder123:file("otherFolder123",null,folderMime)};
 const state={mediaCalls:0,badSignature:false,changed:false,metaReads:0};
 const request=async(url,opts)=>{
   assert.equal(opts.method,"GET"); assert.equal(opts.headers.Authorization,"Bearer mock");
   const [path,q]=url.split("?");const id=path.split("/").pop();
   if(id==="files")return {ok:true,json:async()=>({files:[files[child],files[outside]],nextPageToken:"next"})};
   if(q.includes("alt=media")){
     state.mediaCalls++;let n=0;
     return {ok:true,body:{getReader:()=>({read:async()=>n++?{done:true}:{done:false,value:new Uint8Array(state.badSignature?[1,2,3,4]:[255,216,255,217])},cancel:async()=>{},releaseLock:()=>{}})}};
   }
   const f=files[id];return f?{ok:true,json:async()=>({...f,...(id===image&&state.changed&&++state.metaReads>1?{version:"2"}:{})})}:{ok:false,status:404};
 };
 return {root,child,image,outside,state,reader:createDriveReader({rootId:root,getAccessToken:async()=>"mock",request})};
}
test("scoped listing and pagination",async()=>{const f=fixture();const a=await f.reader.list();assert.equal(a.files.length,1);assert.equal(a.files[0].id,f.child);assert.equal(a.nextPageToken,"next");});
test("nested image download",async()=>{const f=fixture();const a=await f.reader.download(f.image);assert.equal(a.bytes.length,4);assert.equal(a.version,"1");});
test("outside file denied before download",async()=>{const f=fixture();await assert.rejects(()=>f.reader.download(f.outside),/outside_image_library/);assert.equal(f.state.mediaCalls,0);});
test("invalid image signature denied",async()=>{const f=fixture();f.state.badSignature=true;await assert.rejects(()=>f.reader.download(f.image),/invalid_image_signature/);});
test("changed file version denied",async()=>{const f=fixture();f.state.changed=true;await assert.rejects(()=>f.reader.download(f.image),/image_changed/);});
