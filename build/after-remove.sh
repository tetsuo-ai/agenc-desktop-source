#!/bin/bash

# Delete the link to the binary (electron-builder's own after-remove step).
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/usr/bin/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

# The AppArmor profile build/after-install.sh put in place. On remove and
# purge it is unloaded by name, even when the packaged copy is already gone;
# without AppArmor's parser it stays loaded until the next boot, which is
# said. The copy in /etc/apparmor.d is the package's configuration: it stays
# on a remove and goes on a purge. The administrator's local/agenc-desktop
# always stays. On an upgrade nothing happens: the new package's postinst
# takes over. Nothing here fails dpkg.
case "$1" in
  remove|purge)
    loaded=yes
    if [ -r /sys/kernel/security/apparmor/profiles ] &&
       ! grep -q '^agenc-desktop (' /sys/kernel/security/apparmor/profiles; then
      loaded=no
    fi
    if [ "$loaded" = yes ] && command -v aa-enabled >/dev/null 2>&1 && aa-enabled --quiet; then
      if command -v apparmor_parser >/dev/null 2>&1; then
        printf 'profile agenc-desktop {}\n' | apparmor_parser -R ||
          echo 'AgenC: could not unload AppArmor profile; a reboot may be needed.' >&2
      else
        echo 'AgenC: AppArmor parser is missing, so the AgenC profile stays loaded until the next boot.' >&2
      fi
    fi
    if [ "$1" = purge ]; then
      rm -f /etc/apparmor.d/agenc-desktop ||
        echo 'AgenC: could not delete /etc/apparmor.d/agenc-desktop.' >&2
    fi
    ;;
esac
