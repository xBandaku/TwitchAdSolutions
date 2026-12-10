#!/usr/bin/env bash
# Installs Playwright browsers and their system packages on an Ubuntu runner.
# Usage: install-browsers.sh [browser...]   (no arguments installs all three)
set -euo pipefail

# The runner's apt mirror sometimes stalls mid-download with no output, which
# used to sit until the job timeout (webkit, run 48394019466). Short network
# timeouts make apt notice the stall; the bounded loop retries the whole step.
sudo tee /etc/apt/apt.conf.d/99ci-timeouts > /dev/null <<'APT'
Acquire::Retries "3";
Acquire::http::Timeout "30";
Acquire::https::Timeout "30";
APT

attempt=1
until timeout --kill-after=30s 5m npx playwright install-deps "$@"; do
  if [ "$attempt" -ge 3 ]; then
    echo "::error::playwright install-deps failed $attempt times"
    exit 1
  fi
  echo "::warning::playwright install-deps attempt $attempt failed or stalled; retrying"
  # A timeout can land while dpkg is unpacking.
  sudo dpkg --configure -a
  attempt=$((attempt + 1))
done

# The tests run headless only, so the full Chrome build is never launched.
# On a cache hit (validate.yml) this only checks the existing folders.
timeout --kill-after=30s 5m npx playwright install --only-shell "$@"
