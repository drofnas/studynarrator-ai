#!/bin/sh
set -eu

# Debian security updates that the pinned Distroless runtime does not yet ship.
# APT verifies the signed trixie-security index. Remove an entry once the
# runtime digest contains that version or newer.
packages='libssl3t64=3.5.10-1~deb13u1'
apt-get update
mkdir -p /download /overlay/var/lib/dpkg/status.d
cd /download
# shellcheck disable=SC2086
apt-get download $packages
for deb in ./*.deb; do
  name="$(dpkg-deb --field "$deb" Package)"
  dpkg-deb --extract "$deb" /overlay
  # Keep the replacement visible to Debian-aware scanners in Distroless form.
  dpkg-deb --field "$deb" > "/overlay/var/lib/dpkg/status.d/$name"
  dpkg-deb --ctrl-tarfile "$deb" | tar -xO ./md5sums \
    > "/overlay/var/lib/dpkg/status.d/$name.md5sums"
done
