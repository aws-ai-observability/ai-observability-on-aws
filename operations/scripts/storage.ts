import {backupStorage,restoreStorage,pruneStorage,recoverStorageLock,type Environment} from '../src/storage.js';
const [command,directory,environment,file,...extra]=process.argv.slice(2);
try{
  if(!directory||extra.length||!['local-lab','aws-mock'].includes(environment)||!['backup','restore','prune','delete-ai-content','recover-lock'].includes(command))throw new Error('Usage: npm run storage -- backup|restore|prune|delete-ai-content|recover-lock DATA_DIR local-lab|aws-mock [BACKUP_FILE]');
  const passphrase=process.env.OPS_BACKUP_PASSPHRASE??'';delete process.env.OPS_BACKUP_PASSPHRASE;
  const mode=environment as Environment;
  const result=command==='recover-lock'?await recoverStorageLock(directory):command==='backup'&&file?await backupStorage(directory,mode,file,passphrase):command==='restore'&&file?await restoreStorage(file,directory,mode,passphrase):!file&&['prune','delete-ai-content'].includes(command)?await pruneStorage(directory,mode,command==='delete-ai-content'):(()=>{throw new Error('Backup/restore require a file; maintenance commands do not.');})();
  console.log(JSON.stringify(result,null,2));
}catch(error){console.error(error instanceof Error?error.message:'Offline storage operation failed.');process.exitCode=1;}
