# Benchmarking Intelligent Contract Execution on GenLayer Studionet

**Date:** 2026-12-14 (03:06–03:11 UTC main run; congestion runs 02:59–03:05 UTC)
**Network:** GenLayer Studionet (chain 61999), free test GEN, `value=0` on every call
**SDK:** genlayer-js 2.2.0
**Contracts under test:** two Intelligent Contracts written by the author —
MilestoneAcceptanceJudge (LLM grading of a deliverable against written criteria)
and ClaimCheck (LLM fact-checking of a claim against a cited source). Both fetch a
public web page inside a non-deterministic block and require validator consensus
on a closed-set verdict.

## Summary

| Operation | Samples | Success | Median latency | Range |
|---|---|---|---|---|
| View call `get_stats` (paced, under rate limit) | 40 | 40/40 | ~0.51 s | 0.42–1.69 s |
| View call `get_stats` (unpaced burst) | 80 | 70/80 | ~0.62–1.01 s | failures: rate limit + execution slots |
| Deterministic write → ACCEPTED | 8 | 8/8 | ~8.9 s | 8.0–14.1 s |
| Non-deterministic adjudication → ACCEPTED | 5 | 4/5 | ~25.9 s | 21.1–30.5 s |
| Contract deployment → ACCEPTED | 2 | 2/2 | — | 8.1 s, 14.2 s |

Three findings matter more than the medians:

1. **A missing `@dataclass` decorator silently breaks every write.** The first
   deployed instances of both contracts used `@allow_storage` classes without
   `@dataclass`. View calls worked, deployment worked, but every write that
   constructed a storage record failed with
   `TypeError: object.__init__() takes exactly one argument` — and, notably,
   consensus still *accepted* the error (validators agreed on `exit_code 1`),
   so the transaction shows `ACCEPTED / FINISHED_WITH_ERROR` rather than
   reverting. Anyone checking only the transaction status would think the
   write succeeded. Adding `@dataclass` fixed both contracts; all write and
   adjudication numbers below are from the fixed instances.
2. **The RPC layer, not consensus, is the first bottleneck for reads.**
   Unpaced sequential reads hit two distinct limits within ~30 seconds:
   `Rate limit exceeded: 30 requests per minute` and
   `Server busy: all 8 execution slots occupied`. Pacing reads to one per
   2.2 s made 40/40 succeed with median ≈ 0.5 s.
3. **Adjudication can end in NO_MAJORITY and must be retried by the caller.**
   1 of 5 adjudications finished `ACCEPTED / FINISHED_WITH_ERROR /
   NO_MAJORITY` (validators disagreed on the verdict); the job stayed in
   `submitted` state and a plain retry succeeded 21.1 s later. There is no
   automatic re-round at the contract level — clients need a retry loop keyed
   on `txExecutionResultName`, not on status alone.

## Method

`benchmark.mjs` (in this repo) runs three phases against both contracts from a
single sender account:

- **A. Reads:** 20 sequential `get_stats` view calls per contract, timed
  client-side with `Date.now()` around `readContract`.
- **B. Deterministic writes:** 3× `create_job` (Judge) and 3× `submit_claim`
  (ClaimCheck), plus 2× `submit_deliverable`. Each write is timed from fee
  estimation through submission to the first poll (5 s interval) reporting
  `ACCEPTED`, and the execution result (`txExecutionResultName`) is recorded
  separately from the consensus status.
- **C. Adjudications:** 2× `adjudicate` (deliverable: https://www.genlayer.com/,
  criteria about its self-description) and 2× `verify` (claims settled by
  Wikipedia pages), then a read-back of the stored verdict. One adjudication
  that ended NO_MAJORITY was retried once (`retry-adjudicate.mjs`), giving
  5 adjudication samples in total.

Two earlier runs are kept as congestion evidence: the same script against the
original (broken) contract instances with unpaced reads
(`raw-data-original-contracts.json`), and an unpaced run against the fixed
instances that crashed on the rate limit (`raw-data-ratelimit-crash.json`).
Every sample, including failures and tx hashes, is in the JSON files.

A fourth data source is operational, not from this script: the Wizard of Coin
agent task on the same morning (`wizard-20261214.log`, summarized below),
which shows queue-depth congestion on a popular contract.

### Contract instances

| Contract | Original instance | Fixed instance (benchmarked for writes) |
|---|---|---|
| MilestoneAcceptanceJudge | `0xdB1E3a95e1D3c972a7Cf70186DD1916041A37eA3` | `0x81665CaB593cab3fd9F57bec5FEac38C022AF090` |
| ClaimCheck | `0x6bC9D6158a2FE3f54608d8ecBec395B32C02B6A1` | `0x0b80F2c294B7FCF0e8d5ACBF08952DE4546A32D9` |

The only source difference is `@dataclass` on the storage record class
(`contracts/` in this repo). Deploy txs: Judge
`0x94db6b81e1ddcc780ed752f8ccb01c28627176c692b402751e928cf133da8e7b` (14.2 s to
ACCEPTED), ClaimCheck
`0x12d27353646fe450258cf2dbfd9e12155d4fa996c032b3a03f12e7fdb87d6f85` (8.1 s).

## Results

### A. View-call latency

Paced run (one read per 2.2 s, 20 per contract, all succeeded):

| Contract | Median | Mean | Min | Max |
|---|---|---|---|---|
| MilestoneAcceptanceJudge | 528 ms | 605 ms | 432 ms | 1,687 ms |
| ClaimCheck | 495 ms | 497 ms | 417 ms | 638 ms |

Unpaced runs (back-to-back reads): 70/80 succeeded. Failures were
`Rate limit exceeded: 30 requests per minute` (6×, returned in 76–604 ms)
and `Server busy: all 8 execution slots occupied, retry later` (4×).
Successful unpaced reads were slower and far more variable (medians
599–1,005 ms, max 6,101 ms) — queueing at the execution-slot limit inflates
tail latency well before requests start failing. Practical guidance: budget
≤30 RPC requests/minute per client and treat "server busy" as retryable;
a client that polls transaction status every 5 s while also reading state
can exhaust the minute budget on its own.

### B. Deterministic writes

8/8 succeeded (`FINISHED_WITH_RETURN`), submit→ACCEPTED:

- `create_job`: 8.13 s, 8.47 s, 8.72 s
- `submit_deliverable`: 14.13 s, 10.38 s
- `submit_claim`: 9.25 s, 9.00 s, 8.02 s

Submission itself (fee estimation + `writeContract`) took 1.9–2.9 s; the rest
is consensus round time (propose/commit/reveal among 5 validators). Polling
at 5 s granularity means these numbers are upper bounds within ~5 s.

Fee estimation note: `estimateTransactionFeesForWrite` simulation failed
(`execution failed`) on the broken instances — correctly, since execution
would have failed — and also failed once on a healthy adjudication
(`GenVM internal error`), where falling back to the generic
`estimateTransactionFees()` let the write proceed. Clients should implement
that fallback.

### C. Non-deterministic adjudication (web fetch + LLM + consensus)

| Call | Submit→ACCEPTED | Outcome |
|---|---|---|
| Judge `adjudicate` job 1 | 22.6 s | NO_MAJORITY, `FINISHED_WITH_ERROR`, no verdict stored |
| Judge `adjudicate` job 1 (retry) | 21.1 s | verdict `fail`, score 35 |
| Judge `adjudicate` job 2 | 25.9 s | verdict `fail` |
| ClaimCheck `verify` claim 1 (H2O) | 28.0 s | verdict `supported`, evidence quoted correctly |
| ClaimCheck `verify` claim 2 (Eiffel Tower in Berlin) | 30.5 s | verdict `refuted`, evidence quoted correctly |

So an LLM adjudication costs roughly **3× a deterministic write**
(~21–31 s vs ~8–14 s), with submission alone taking 8.2–13.0 s (the
per-write fee estimation simulates the non-deterministic execution).
Verdict quality on the two Wikipedia-settled claims was correct with
accurate evidence quotes. The Judge's `fail` verdicts were also defensible:
the criteria demanded specific wording ("blockchain for AI-native
applications") that the homepage does not use verbatim — a reminder that
criteria wording, not model quality, is usually the binding constraint.

The NO_MAJORITY case is the important reliability datum: with verdict-only
consensus over a closed set, disagreement still happens when the page is
ambiguous against the criteria. Contract state was left untouched
(`submitted`, 0 rounds used), so retrying is safe and idempotent from the
caller's perspective — but the caller must implement the retry.

### D. Queue congestion on a popular contract (operational log)

The same morning, an agent task calling the Wizard of Coin contract
(`0x03A8ed3ca9830263Bb9da50fd83221B6b68A0B57`) hit the per-recipient pending
queue cap repeatedly: 8 submissions reverted with
`Contract … has 50 pending transactions (limit: 50)` across 5 successful
attempts, and each accepted attempt took ~9 minutes of 15 s polling before
the verdict landed (150 `submitted` polls vs 4 `kept` outcomes in the log).
Compared with the ~25 s adjudications above on an idle contract, queueing —
not LLM inference — dominates latency under contention. Per-contract queue
depth (50) is therefore the scaling limit to design around for popular
Intelligent Contracts: batching, per-user contract instances, or
accept-and-process-later patterns are preferable to a single hot contract.

## Conclusions

1. Idle-contract performance is comfortable for interactive agents:
   ~0.5 s reads, ~9 s deterministic writes, ~25 s LLM adjudications.
2. The failure modes are in the seams: RPC rate limits (30/min), execution
   slots (8), per-contract pending queue (50), NO_MAJORITY adjudications,
   and accepted-but-errored transactions. All five are invisible if a client
   only checks "did the transaction get ACCEPTED".
3. Storage record classes need `@dataclass` in addition to
   `@allow_storage`; without it every record-constructing write fails at
   runtime while deployment and views succeed — test writes, not just
   deploys, before submitting a contract anywhere.

## Limitations

- Single sender, single region, single morning; no concurrency sweep.
  Latencies include client-side polling granularity (5 s) for writes.
- Small samples (8 deterministic writes, 5 adjudications); medians are
  indicative, not tight estimates.
- Studionet validator set and models differ from mainnet; absolute numbers
  will move. The failure-mode taxonomy is the durable part.
- The two contracts are the author's own; adjudication prompts are short and
  pages small (8k char cap). Larger pages/prompts will shift phase C.
- Wizard of Coin timings come from a task log with 15 s polling, so its
  per-attempt duration is approximate.

## Reproduce

```bash
npm install genlayer-js@2.2.0
GENLAYER_PRIVATE_KEY=0x... node benchmark.mjs 20 3 2
# optional: JUDGE_ADDRESS / CLAIMCHECK_ADDRESS to target other instances
```

Raw data: `raw-data.json` (main run), `raw-data-original-contracts.json`,
`raw-data-ratelimit-crash.json`, `deploy-fixed.json`, `benchmark.log`.
