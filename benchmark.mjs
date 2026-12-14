// GenLayer Studionet performance benchmark.
// Measures, against two already-deployed Intelligent Contracts:
//   A) read-only view-call latency (get_stats), N sequential calls per contract
//   B) deterministic write latency (create_job / submit_claim): submit -> ACCEPTED
//   C) non-deterministic adjudication latency (adjudicate / verify, LLM + web fetch
//      with validator consensus): submit -> ACCEPTED, plus the agreed verdict
//
// Usage:
//   npm install genlayer-js@2.2.0
//   GENLAYER_PRIVATE_KEY=0x... node benchmark.mjs [readsPerContract] [writesPerContract] [adjudicationsPerContract]
// Defaults: 20 reads, 3 deterministic writes, 2 adjudications per contract.
// The key only needs free Studionet test GEN (value=0 on every call).
// Output: raw-data.json next to this script (every sample, with tx hashes).

import { createClient, createAccount } from 'genlayer-js';
import { studionet } from 'genlayer-js/chains';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const READS = Number(process.argv[2] ?? 20);
const WRITES = Number(process.argv[3] ?? 3);
const ADJUDICATIONS = Number(process.argv[4] ?? 2);

const JUDGE = process.env.JUDGE_ADDRESS || '0xdB1E3a95e1D3c972a7Cf70186DD1916041A37eA3'; // MilestoneAcceptanceJudge
const CLAIMCHECK = process.env.CLAIMCHECK_ADDRESS || '0x6bC9D6158a2FE3f54608d8ecBec395B32C02B6A1'; // ClaimCheck

let pk = process.env.GENLAYER_PRIVATE_KEY;
if (!pk) {
  // Local fallback used by the author; never commit a key.
  pk = fs.readFileSync(path.join(os.homedir(), '.secrets/genlayer-wallet-key.txt'), 'utf8').trim();
}
const account = createAccount(pk);
const client = createClient({ chain: studionet, account });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();

const data = {
  meta: {
    started_at: new Date().toISOString(),
    chain: 'studionet (61999)',
    sdk: 'genlayer-js 2.2.0',
    sender: account.address,
    contracts: { MilestoneAcceptanceJudge: JUDGE, ClaimCheck: CLAIMCHECK },
    params: { reads_per_contract: READS, writes_per_contract: WRITES, adjudications_per_contract: ADJUDICATIONS },
  },
  reads: [],
  writes: [],
  adjudications: [],
};
const save = () => fs.writeFileSync(path.join(here, 'raw-data.json'), JSON.stringify(data, null, 2));

// ---- A) read latency -------------------------------------------------------
async function benchReads(contract, address) {
  for (let i = 0; i < READS; i++) {
    const t0 = now();
    let ok = true, result = null, error = null;
    try {
      result = await client.readContract({ address, functionName: 'get_stats', args: [] });
    } catch (e) { ok = false; error = String(e).slice(0, 300); }
    const ms = now() - t0;
    data.reads.push({ contract, i, ok, ms, result: ok ? String(result).slice(0, 300) : null, error });
    console.log(`READ ${contract} #${i} ${ok ? 'ok' : 'FAIL'} ${ms}ms`);
    save();
    await sleep(2200); // stay under the 30 req/min RPC limit
  }
}

// ---- write helper: submit, then poll status until ACCEPTED/FINALIZED ------
async function writeAndWait(bucket, contract, address, functionName, args, extra = {}) {
  const rec = { contract, functionName, ...extra, ok: false, tx: null, submit_ms: null, accepted_ms: null, final_status: null, error: null, status_timeline: [] };
  const t0 = now();
  try {
    let est;
    try { est = await client.estimateTransactionFeesForWrite({ address, functionName, args, value: 0n }); rec.fee_estimate = 'per-write'; }
    catch (e) { rec.fee_estimate = 'generic-fallback'; rec.fee_estimate_error = String(e).slice(0, 200); est = await client.estimateTransactionFees(); }
    rec.fee_value = String(est.feeValue);
    rec.tx = await client.writeContract({ address, functionName, args, value: 0n, fees: { distribution: est.distribution, feeValue: est.feeValue } });
    rec.submit_ms = now() - t0;
    console.log(`WRITE ${contract}.${functionName} submitted ${rec.tx} in ${rec.submit_ms}ms`);
    let lastStatus = null;
    for (let p = 0; p < 240; p++) { // up to ~20 min at 5s polling
      await sleep(5000);
      let st = null;
      try { const tx = await client.getTransaction({ hash: rec.tx }); st = tx.statusName ?? null; rec.execution_result = tx.txExecutionResultName ?? null; rec.consensus_result = tx.result_name ?? null; } catch { /* transient */ }
      if (st && st !== lastStatus) {
        rec.status_timeline.push({ status: st, at_ms: now() - t0 });
        console.log(`  ${contract}.${functionName} -> ${st} at ${now() - t0}ms`);
        lastStatus = st;
      }
      if (st === 'ACCEPTED' || st === 'FINALIZED') { rec.ok = rec.execution_result === 'FINISHED_WITH_RETURN'; rec.accepted_ms = now() - t0; rec.final_status = st; break; }
      if (st && /UNDETERMINED|CANCELED|FAILED/i.test(st)) { rec.final_status = st; rec.accepted_ms = now() - t0; break; }
    }
    if (!rec.final_status) { rec.error = 'timeout waiting for ACCEPTED (20min)'; rec.final_status = lastStatus; }
  } catch (e) {
    rec.error = String(e).slice(0, 500);
    rec.submit_ms = rec.submit_ms ?? (now() - t0);
    console.log(`WRITE ${contract}.${functionName} FAIL ${rec.error}`);
  }
  bucket.push(rec);
  save();
  return rec;
}

// Deterministic writes also create the records the adjudications then judge,
// so ids are discovered from get_stats before/after instead of assumed.
async function stats(address) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try { return JSON.parse(await client.readContract({ address, functionName: 'get_stats', args: [] })); }
    catch (e) { console.log('stats retry', attempt, String(e).slice(0, 120)); await sleep(15000); }
  }
  throw new Error('stats unavailable after retries');
}

const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');

// Judge: create_job (worker = self so submit_deliverable is allowed), then
// submit_deliverable, then adjudicate. Deliverable is a stable public page.
async function benchJudge() {
  const before = await stats(JUDGE);
  console.log('JUDGE stats before', JSON.stringify(before));
  const jobIds = [];
  for (let i = 0; i < WRITES; i++) {
    const rec = await writeAndWait(data.writes, 'MilestoneAcceptanceJudge', JUDGE, 'create_job',
      [account.address, `Benchmark job ${stamp} #${i}`, 'Deliverable page must state that GenLayer is a blockchain for AI-native applications (or equivalent wording).', 3],
      { i });
    if (rec.ok) jobIds.push(before.jobs_created + 1 + jobIds.length);
  }
  const toJudge = jobIds.slice(0, ADJUDICATIONS);
  for (const jobId of toJudge) {
    await writeAndWait(data.writes, 'MilestoneAcceptanceJudge', JUDGE, 'submit_deliverable',
      [jobId, 'https://www.genlayer.com/'], { job_id: jobId });
  }
  for (const jobId of toJudge) {
    const rec = await writeAndWait(data.adjudications, 'MilestoneAcceptanceJudge', JUDGE, 'adjudicate', [jobId], { job_id: jobId });
    if (rec.ok) {
      try { rec.result_after = String(await client.readContract({ address: JUDGE, functionName: 'get_job', args: [jobId] })).slice(0, 600); } catch (e) { rec.result_after = `read fail: ${String(e).slice(0, 200)}`; }
      save();
    }
  }
}

// ClaimCheck: submit_claim with a source that settles it, then verify.
const CLAIMS = [
  ['The chemical symbol for water is H2O.', 'https://en.wikipedia.org/wiki/Water'],
  ['The Eiffel Tower is located in Berlin.', 'https://en.wikipedia.org/wiki/Eiffel_Tower'],
  ['GenLayer describes itself as the intelligence layer / AI-native blockchain project on its homepage.', 'https://www.genlayer.com/'],
];
async function benchClaimCheck() {
  const before = await stats(CLAIMCHECK);
  console.log('CLAIMCHECK stats before', JSON.stringify(before));
  const claimIds = [];
  for (let i = 0; i < WRITES; i++) {
    const [statement, url] = CLAIMS[i % CLAIMS.length];
    const rec = await writeAndWait(data.writes, 'ClaimCheck', CLAIMCHECK, 'submit_claim', [statement, url], { i, statement, source_url: url });
    if (rec.ok) claimIds.push(before.claims_submitted + 1 + claimIds.length);
  }
  for (const claimId of claimIds.slice(0, ADJUDICATIONS)) {
    const rec = await writeAndWait(data.adjudications, 'ClaimCheck', CLAIMCHECK, 'verify', [claimId], { claim_id: claimId });
    if (rec.ok) {
      try { rec.result_after = String(await client.readContract({ address: CLAIMCHECK, functionName: 'get_claim', args: [claimId] })).slice(0, 600); } catch (e) { rec.result_after = `read fail: ${String(e).slice(0, 200)}`; }
      save();
    }
  }
}

console.log('sender', account.address);
await benchReads('MilestoneAcceptanceJudge', JUDGE);
await benchReads('ClaimCheck', CLAIMCHECK);
await benchJudge();
await benchClaimCheck();
data.meta.finished_at = new Date().toISOString();
save();
console.log('DONE', JSON.stringify({ reads: data.reads.length, writes: data.writes.length, adjudications: data.adjudications.length }));
