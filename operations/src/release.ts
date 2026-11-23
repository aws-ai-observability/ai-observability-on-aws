import {mkdir,readdir,lstat,readFile,copyFile,rm} from 'node:fs/promises';
import {join,resolve,relative,sep} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {privateDirectory,readPrivateJson,writePrivateJson,STORE_VERSION} from './storage.js';
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
interface ReleaseManifest{format:1;id:string;storeVersion:1;createdAt:string;files:{path:string;bytes:number;sha256:string}[]}
async function walk(root:string,prefix=''):Promise<string[]>{
  const paths:string[]=[];
  for(const name of(await readdir(join(root,prefix))).sort()){
    if(!name||name==='..')throw new Error('Invalid release path.');const path=prefix?`${prefix}/${name}`:name;const stat=await lstat(join(root,path));
    if(stat.isSymbolicLink())throw new Error('Release inputs must not contain symbolic links.');
    if(stat.isDirectory())paths.push(...await walk(root,path));else if(stat.isFile())paths.push(path);else throw new Error('Unsupported release input.');
    if(paths.length>15000)throw new Error('Release file count budget exceeded.');
  }return paths;
}
function safePath(path:string){return !path.includes('\\')&&!path.startsWith('/')&&!path.split('/').some(part=>part==='.env'||part.startsWith('.env.')||part==='.git')&&path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..');}
export async function packageRelease(sourceRoot:string,releasesRoot:string){
  sourceRoot=resolve(sourceRoot);releasesRoot=resolve(releasesRoot);
  if(['operations/src','docusaurus/build'].some(path=>releasesRoot===resolve(sourceRoot,path)||releasesRoot.startsWith(`${resolve(sourceRoot,path)}${sep}`)))throw new Error('Release output must be outside its input trees.');
  await privateDirectory(releasesRoot);await readFile(join(sourceRoot,'docusaurus/build/index.html'));
  const paths=[...(await walk(join(sourceRoot,'operations/src'))).filter(path=>path.endsWith('.ts')).map(path=>`operations/src/${path}`),
    'operations/package.json','operations/package-lock.json','operations/scripts/storage.ts','operations/scripts/release.ts',
    ...(await walk(join(sourceRoot,'docusaurus/build'))).map(path=>`docusaurus/build/${path}`)].sort();
  let total=0;const files=[];
  for(const path of paths){const stat=await lstat(join(sourceRoot,path));if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Release source must be a regular file.');total+=stat.size;if(total>536870912)throw new Error('Release size budget exceeded.');files.push({path,bytes:stat.size,sha256:hash(await readFile(join(sourceRoot,path)))});}
  const id=hash(JSON.stringify({storeVersion:STORE_VERSION,files}));const target=join(releasesRoot,id);
  try{await lstat(target);await verifyRelease(target);return {id,path:target,reused:true};}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const temporary=join(releasesRoot,`.preparing-${randomUUID()}`);await mkdir(temporary,{mode:0o700});
  try{
    for(const file of files){const output=join(temporary,file.path);await mkdir(resolve(output,'..'),{recursive:true,mode:0o700});await copyFile(join(sourceRoot,file.path),output);}
    const manifest:ReleaseManifest={format:1,id,storeVersion:STORE_VERSION,createdAt:new Date().toISOString(),files};await writePrivateJson(join(temporary,'release-manifest.json'),manifest);
    await verifyRelease(temporary);const {rename}=await import('node:fs/promises');await rename(temporary,target);return {id,path:target,reused:false};
  }catch(error){await rm(temporary,{recursive:true,force:true});throw error;}
}
export async function verifyRelease(directory:string):Promise<ReleaseManifest>{
  const manifest=await readPrivateJson(join(directory,'release-manifest.json'),8388608) as ReleaseManifest;
  if(manifest.format!==1||manifest.storeVersion!==STORE_VERSION||!Array.isArray(manifest.files)||manifest.files.length>15000||hash(JSON.stringify({storeVersion:manifest.storeVersion,files:manifest.files}))!==manifest.id)throw new Error('Release inventory, identity, or storage version is invalid.');
  const seen=new Set<string>();let bytes=0;
  for(const file of manifest.files){
    if(!safePath(file.path)||seen.has(file.path)||!Number.isSafeInteger(file.bytes)||file.bytes<0||!(/^(operations\/(src\/[^]+|package(?:-lock)?\.json|scripts\/(storage|release)\.ts)|docusaurus\/build\/[^]+)$/.test(file.path)))throw new Error('Release path is unsupported.');
    seen.add(file.path);bytes+=file.bytes;if(bytes>536870912)throw new Error('Release size budget exceeded.');
    const stat=await lstat(join(directory,file.path));if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==file.bytes||hash(await readFile(join(directory,file.path)))!==file.sha256)throw new Error('Release file checksum is invalid.');
  }
  const actual=[...(await walk(join(directory,'operations/src'))).map(path=>`operations/src/${path}`),...(await walk(join(directory,'docusaurus/build'))).map(path=>`docusaurus/build/${path}`),...(await walk(join(directory,'operations/scripts'))).map(path=>`operations/scripts/${path}`)];
  if(actual.some(path=>!seen.has(path)))throw new Error('Release contains unexpected runtime files.');
  if(!seen.has('operations/src/server.ts')||!seen.has('docusaurus/build/index.html')||!seen.has('operations/package-lock.json'))throw new Error('Release is incomplete.');return manifest;
}
export async function selectRelease(root:string,id?:string){
  await privateDirectory(root);let previous:{current:string;previous?:string}|undefined;
  try{previous=await readPrivateJson(join(root,'selection.json'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const selected=id??previous?.previous;if(!selected||!/^[a-f0-9]{64}$/.test(selected))throw new Error('Choose a valid release ID or an available previous release.');
  await verifyRelease(join(root,selected));const next={current:selected,previous:previous?.current===selected?previous.previous:previous?.current,selectedAt:new Date().toISOString()};await writePrivateJson(join(root,'selection.json'),next);return next;
}
export async function selectedRelease(root:string){const selection=await readPrivateJson(join(root,'selection.json'));if(!/^[a-f0-9]{64}$/.test(selection.current))throw new Error('Release selection is invalid.');const path=join(root,selection.current);const manifest=await verifyRelease(path);return {path,manifest};}
