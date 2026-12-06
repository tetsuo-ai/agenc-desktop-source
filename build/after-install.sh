#!/bin/bash
set -e

# Package installation runs as root. A root user-namespace probe does not
# establish that AppArmor permits Chromium to create one as the desktop user.
# Install Chromium's packaged SUID helper, without disabling the sandbox.
sandbox='/opt/${sanitizedProductName}/chrome-sandbox'
if [ ! -f "$sandbox" ] || [ -L "$sandbox" ]; then
    echo 'AgenC sandbox helper is missing or invalid' >&2
    exit 1
fi
chown root:root "$sandbox"
chmod 4755 "$sandbox"

# dpkg preserves existing directory modes on upgrade. Repair installations
# created before runtime staging published this directory with mode 0755.
runtime='/opt/${sanitizedProductName}/resources/agenc-core'
if [ ! -d "$runtime" ] || [ -L "$runtime" ]; then
    echo 'AgenC bundled runtime directory is missing or invalid' >&2
    exit 1
fi
chown root:root "$runtime"
chmod 0755 "$runtime"

if command -v update-alternatives >/dev/null 2>&1; then
    if [ -L '/usr/bin/${executable}' ] && [ -e '/usr/bin/${executable}' ] &&
       [ "$(readlink '/usr/bin/${executable}')" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

if command -v update-mime-database >/dev/null 2>&1; then
    update-mime-database /usr/share/mime || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications || true
fi

# Ubuntu 24.04 lets a program make user namespaces only when an AppArmor
# profile allows it, and the job room's wall (bubblewrap) needs them. This
# profile allows it for this app and what it starts, and nothing else; it
# confines nothing (flags=(unconfined)). Administrator additions belong in
# /etc/apparmor.d/local/agenc-desktop.
#
# The copy in /etc/apparmor.d is put there when there is none, and replaced
# only while it is byte for byte a profile AgenC shipped (by its SHA-256 in
# the list below): an administrator's edit is kept, through every upgrade.
# It is there so that AppArmor loads it at boot; it is loaded now only when
# AppArmor is on and its parser is there. Nothing here fails the install:
# without the profile the room only refuses to start, and says so. A running
# app keeps its old label: it takes the profile when it is started again.
case "$1" in
  configure)
    shipped=/usr/share/agenc-desktop/apparmor/agenc-desktop
    profile=/etc/apparmor.d/agenc-desktop
    # Every profile AgenC has shipped. Add the old one's SHA-256 here when the profile changes.
    ours='5f379bfa1d771d5014c87d358f4b612ac865a6e1e3c77c4f1633bc318974d3a7'
    if [ ! -d /etc/apparmor.d ] && ! install -d -m 0755 /etc/apparmor.d; then
      echo 'AgenC: /etc/apparmor.d could not be made; job rooms may be unavailable.' >&2
    elif [ -L "$profile" ]; then
      echo "AgenC: kept $profile, a link an administrator made; the packaged profile is $shipped." >&2
    elif [ ! -e "$profile" ]; then
      install -m 0644 "$shipped" "$profile" ||
        echo 'AgenC: AppArmor profile could not be installed; job rooms may be unavailable.' >&2
    elif ! cmp -s "$shipped" "$profile"; then
      present=$(sha256sum "$profile" 2>/dev/null | cut -d' ' -f1)
      case " $ours " in
        *" $present "*)
          install -m 0644 "$shipped" "$profile" ||
            echo 'AgenC: AppArmor profile could not be updated; the earlier one stays.' >&2
          ;;
        *)
          echo "AgenC: kept $profile, which was changed here; the packaged profile is $shipped." >&2
          ;;
      esac
    fi
    if [ -f "$profile" ] && command -v aa-enabled >/dev/null 2>&1 && aa-enabled --quiet; then
      if command -v apparmor_parser >/dev/null 2>&1; then
        apparmor_parser -r "$profile" ||
          echo 'AgenC: AppArmor profile could not load; job rooms will remain unavailable until repaired.' >&2
      else
        echo 'AgenC: AppArmor is enabled but its parser is missing; job rooms may be unavailable.' >&2
      fi
    fi
    ;;
esac
