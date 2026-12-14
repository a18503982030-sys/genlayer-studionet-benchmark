import { createClient, createAccount } from 'genlayer-js';
import { studionet } from 'genlayer-js/chains';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const pk=process.env.GENLAYER_PRIVATE_KEY||fs.readFileSync(path.join(os.homedir(),'.secrets/genlayer-wallet-key.txt'),'utf8').trim();
const client=createClient({chain:studionet,account:createAccount(pk)});
const out={};
for(const [name,file] of [['MilestoneAcceptanceJudge','contracts/milestone_acceptance_judge.py'],['ClaimCheck','contracts/claim_check.py']]){
  const code=fs.readFileSync(path.join(here,file),'utf8');
  const est=await client.estimateTransactionFees();
  const t0=Date.now();
  const hash=await client.deployContract({code,args:[],fees:{distribution:est.distribution,feeValue:est.feeValue}});
  console.log(name,'deploy tx',hash);
  const receipt=await client.waitForTransactionReceipt({hash,status:'ACCEPTED',retries:60,interval:5000});
  const tx=await client.getTransaction({hash});
  console.log(name,'status',tx.statusName,'exec',tx.txExecutionResultName,'ms',Date.now()-t0);
  console.log(name,'receipt keys',Object.keys(receipt||{}));
  console.log(name,'tx recipient/to',tx.recipient,tx.to_address, 'data keys',Object.keys(tx.data||{}));
  out[name]={deploy_tx:hash,ms:Date.now()-t0,status:tx.statusName,exec:tx.txExecutionResultName,recipient:tx.recipient};
}
fs.writeFileSync(path.join(here,'deploy-fixed.json'),JSON.stringify(out,null,2));
