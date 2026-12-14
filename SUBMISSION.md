# Portal submission draft — Research & Analysis (50–2,500 CP)

> Status: materials ready, NOT submitted. Submission must be done by the user
> in their own Portal session. GitHub repo still to be created (suggested name
> below); create it from this directory before submitting so the evidence
> link resolves.

## Suggested GitHub repo

- Name: `genlayer-studionet-benchmark`
- Contents: `REPORT.md`, `benchmark.mjs`, `deploy-fixed.mjs`,
  `retry-adjudicate.mjs`, `contracts/` (fixed contract sources),
  `raw-data.json`, `raw-data-original-contracts.json`,
  `raw-data-ratelimit-crash.json`, `deploy-fixed.json`, `benchmark.log`
- Do NOT include: `node_modules` symlink, any private key. The script reads
  `GENLAYER_PRIVATE_KEY` from the environment.

## Title (draft)

Benchmarking Intelligent Contract execution on Studionet: read/write/adjudication latency, congestion limits, and five failure modes

## Description (draft, paste into Portal)

I benchmarked two of my own deployed Intelligent Contracts
(MilestoneAcceptanceJudge and ClaimCheck — both fetch a public web page and
reach validator consensus on an LLM verdict) on GenLayer Studionet with
genlayer-js 2.2.0, and kept every raw sample.

Measured (2026-12-14, value=0, free test GEN):
- View calls: 40/40 succeeded when paced under the RPC limit, median ~0.51 s.
  Unpaced bursts failed 10/80 on two distinct limits: 30 requests/minute and
  "all 8 execution slots occupied", with tail latency up to 6.1 s before
  failures started.
- Deterministic writes: 8/8 succeeded, 8.0–14.1 s submit→ACCEPTED.
- Non-deterministic adjudications (web fetch + LLM + consensus): 4/5 reached
  a verdict in 21.1–30.5 s (~3× a deterministic write); 1/5 ended
  NO_MAJORITY with no state change and succeeded on a plain retry — clients
  need their own retry loop keyed on txExecutionResultName.
- Operational log from the same morning (Wizard of Coin): 8 submissions
  reverted on the per-contract 50-pending-transaction queue cap, and queued
  adjudications took ~9 minutes vs ~25 s on an idle contract — queueing, not
  inference, dominates under contention.

Most useful bug found: storage record classes need @dataclass in addition to
@allow_storage. Without it, deployment and view calls succeed but every
record-constructing write fails with a TypeError — and consensus still
ACCEPTS the error (FINISHED_WITH_ERROR), so status-only checks miss it. The
report documents the broken and fixed instances, all tx hashes, method,
limitations, and a reproducible script.

## Evidence links (fill after repo creation)

- GitHub repo: https://github.com/a18503982030-sys/genlayer-studionet-benchmark (TO CREATE)
- Report: <repo>/REPORT.md
- Fixed Judge instance: 0x81665CaB593cab3fd9F57bec5FEac38C022AF090
  (deploy tx 0x94db6b81e1ddcc780ed752f8ccb01c28627176c692b402751e928cf133da8e7b)
- Fixed ClaimCheck instance: 0x0b80F2c294B7FCF0e8d5ACBF08952DE4546A32D9
  (deploy tx 0x12d27353646fe450258cf2dbfd9e12155d4fa996c032b3a03f12e7fdb87d6f85)
- Original instances (broken-write evidence):
  0xdB1E3a95e1D3c972a7Cf70186DD1916041A37eA3,
  0x6bC9D6158a2FE3f54608d8ecBec395B32C02B6A1

## ⚠️ Heads-up for the two pending Intelligent Contracts submissions

The already-submitted MilestoneAcceptanceJudge / ClaimCheck instances are the
BROKEN ones (missing @dataclass): their write methods fail at runtime.
Options: (1) leave them and let the steward judge the code as-is — the bug is
a two-line fix and the logic is otherwise exercised by the fixed instances;
(2) if the Portal allows editing/replacing a pending submission, point it at
the fixed instances above. Do not submit duplicates without checking the
weekly quota (2/2 already used this week).
