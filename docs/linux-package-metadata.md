The Linux package identifies the application as AgenC, with a short summary,
product description, vendor, homepage and the Desktop license. Its Debian
package and executable remain `agenc-desktop` so existing installations keep
their identity.

The `.deb` installs:

- `/usr/share/metainfo/ai.tetsuo.agenc.desktop.metainfo.xml`, the AppStream
  component with the AgenC display name, developer, description and license.
- `/usr/share/applications/agenc-desktop.desktop`, referenced by the component.
- `/usr/share/icons/hicolor/*/apps/agenc-desktop.png`, the existing icon set.
- `/usr/share/doc/agenc-desktop/copyright` and `/opt/AgenC/LICENSE.agenc.txt`,
  the Desktop license.
- `/opt/AgenC/resources/legal/`, the terms of official builds, the notices and the
  license texts of every bundled dependency, which retain their own licenses.

Run packaging commands from the repository root, as with the existing npm
distribution scripts. Validate the source metadata with:

```sh
appstreamcli validate --no-net build/linux/ai.tetsuo.agenc.desktop.metainfo.xml
```

Validate the extracted package as well: its desktop file, AppStream launchable
and icon references, short and long descriptions, homepage and installed
license must agree. The standard metadata lets compatible software catalogs
identify the application; it does not register AgenC in a store.

Ubuntu App Center's local `.deb` page does not render a catalog listing. In the
[upstream implementation reviewed](https://github.com/ubuntu/app-center/blob/1446cd5a49f7961b324420f8a1f8e96265b01622/packages/app_center/lib/deb/local_deb_page.dart),
it always adds the third-party package warning. Its local-package title uses
the Debian package name and omits the publisher, and its title bar omits the
application icon. It also labels Debian packages as unrestricted. Adding
AppStream metadata or declaring a vendor does not override those decisions.

The local view takes its license and size from PackageKit. Unknown fields there
do not supersede the installed license or AppStream metadata. A release check
must distinguish the actual compressed artifact size from the installed size
reported by PackageKit. Do not suppress system warnings or claim verified
publisher status as a packaging fix.
