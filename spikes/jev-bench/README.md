# jev benchmark (SI-513)

Scripts of the jev classifier spike. They read from and write to the git-ignored `fixtures/private/`.

`commands/reference/` holds the four jev commands copied unchanged from [disler/pi-durable-news-agent](https://github.com/disler/pi-durable-news-agent) (`apps/dna-server-api/prompt_engineering/jev`). `commands/hotaru/` holds the variants rewritten for my interests, plus `triage`, which asks the worth gate and Hype/Facts/Signal in one call.

```bash
# 1. Candidate same-story pairs from recent items of active feeds. Label them by hand in jev-labels.json.
node story-pairs.mjs ../../fixtures/private/feed-audit.json ../../fixtures/private/story-candidates.json

# 2. Run jev (reference + Hotaru commands) and GPT-6 Luna with the same questions.
#    Needs sample-items.json from spikes/model-bench. The key is read from a file.
P=../../fixtures/private
node bench.mjs $P/sample-items.json $P/story-candidates.json $P/jev-labels.json /path/to/openrouter-key.txt $P/jev/results.jsonl
node bench.mjs $P/sample-items.json $P/story-candidates.json $P/jev-labels.json /path/to/openrouter-key.txt $P/jev/results-triage.jsonl triage
cat $P/jev/results.jsonl $P/jev/results-triage.jsonl > $P/jev/all.jsonl

# 3. Score against the hand labels (no API calls, rerun after editing labels)
node analyze.mjs $P/jev/all.jsonl $P/jev-labels.json $P/sample-items.json
```

A full run (764 calls) costs about $0.04.
