# Security

Please report security problems privately, not in a public issue: use GitHub's **Report a vulnerability** button on the repository's **Security** tab (private vulnerability reporting).

Include:

- what an attacker can do, and what they need for it (an account, a token, network access)
- the steps to reproduce it
- the version or commit you tested

You'll get an answer within a week. Hotaru is maintained by one person in their spare time, so a fix can take longer. Please give the maintainer the chance to release it before you publish details.

Only the latest commit on `master` gets security fixes.

## Running Hotaru safely

- Keep Hotaru behind a reverse proxy that terminates HTTPS and sets `X-Real-Ip` ([docs/auth.md](docs/auth.md#behind-a-reverse-proxy)). Never publish its port directly.
- Keep `BETTER_AUTH_SECRET` secret and out of the repository.
- Leave registration off unless you mean to open it ([docs/accounts.md](docs/accounts.md)).
