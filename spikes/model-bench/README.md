# Model benchmark (SI-514)

Scripts of the model and cost comparison. Re-run them when prices or models change. They read from and write to the git-ignored `fixtures/private/`.

```bash
# 1. Sample 100 items (60 articles, 40 videos) from active feeds. Needs fixtures/private/feed-audit.json from SI-515.
node sample-items.mjs ../../fixtures/private/feed-audit.json ../../fixtures/private/sample-items.json

# 2. Run the summary and score tasks per model. The key is read from a file, never from the command line.
#    Last argument "off" disables reasoning (recommended for these tasks).
node bench.mjs ../../fixtures/private/sample-items.json ../../fixtures/private/bench/results.jsonl \
  /path/to/openrouter-key.txt "z-ai/glm-5.3-flash,deepseek/deepseek-v4.1-flash" off

# 3. Compare each model's scores against the consensus of all models
node agree.mjs ../../fixtures/private/bench/results.jsonl
```

A full run of 7 models × 100 items × 2 tasks costs about $0.20.
