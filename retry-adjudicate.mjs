import { createClient, createAccount } from 'genlayer-js';
import { studionet } from 'genlayer-js/chains';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const pk=fs.readFileSync(path.join(os.homedir(),'.secrets/genlayer-wallet-key.txt'),'utf8').trim();
const client=createClient({chain:studionet,account:createAccount(pk)});
const JUDGE='0x81665CaB593cab3fd9F57bec5FEac38C022AF090';
console.log('job1 before',await client.readContract({address:JUDGE,functionName:'get_job',args:[1]}));
const t0=Date.now();
let est; try{ est=await client.estimateTransactionFeesForWrite({address:JUDGE,functionName:'adjudicate',args:[1],value:0n}); console.log('est per-write ok'); }
catch(e){ console.log('est fail',String(e).slice(0,200)); est=await client.estimateTransactionFees(); }
const hash=await client.writeContract({address:JUDGE,functionName:'adjudicate',args:[1],value:0n,fees:{distribution:est.distribution,feeValue:est.feeValue}});
console.log('tx',hash,'submit_ms',Date.now()-t0);
for(let i=0;i<60;i++){
  await new Promise(r=>setTimeout(r,5000));
  const tx=await client.getTransaction({hash});
  console.log(i,tx.statusName,tx.txExecutionResultName,tx.result_name,Date.now()-t0);
  if(['ACCEPTED','FINALIZED'].includes(tx.statusName)) break;
}
console.log('job1 after',await client.readContract({address:JUDGE,functionName:'get_job',args:[1]}));
fs.writeFileSync('retry-adjudicate.json',JSON.stringify({tx:hash,total_ms:Date.now()-t0},null,2));
