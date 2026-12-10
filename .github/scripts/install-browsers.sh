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

# Some AWS-hosted ubuntu-26.04 images ship with only packages.microsoft.com in
# their apt sources (runs 48577540496 and 48587904145), so every Playwright
# package is "Unable to locate". Point those runners at the Ubuntu archive.
if ! grep -rqsE 'ubuntu\.com|apt-mirrors\.txt' /etc/apt/sources.list /etc/apt/sources.list.d/; then
  . /etc/os-release
  keyring=$(ls /usr/share/keyrings/ubuntu-archive-keyring.* | head -n 1)
  echo "::warning::Runner has no Ubuntu apt source; adding archive.ubuntu.com for $VERSION_CODENAME"
  sudo tee /etc/apt/sources.list.d/ci-ubuntu-archive.sources > /dev/null <<SOURCES
Types: deb
URIs: http://archive.ubuntu.com/ubuntu
Suites: $VERSION_CODENAME $VERSION_CODENAME-updates $VERSION_CODENAME-security
Components: main universe
Signed-By: $keyring
SOURCES
fi

# timeout runs as root so it can kill the apt-get that install-deps starts.
# As the runner user it could not, and the next attempt hit the dpkg lock
# (chromium, run 48587904145). The local binary is called instead of npx so
# root never writes into the runner's npm cache.
attempt=1
until sudo env "PATH=$PATH" timeout --kill-after=30s 5m node_modules/.bin/playwright install-deps "$@"; do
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
