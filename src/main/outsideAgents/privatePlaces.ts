/**
 * What the person keeps to themselves under the home folder, which no outside agent reads or writes (confinement.ts): the
 * data folders of browsers, mail and messages, password managers, wallets and remote access programs, what they typed in
 * a shell or a database, files kept for a password or a sign-in, AgenC's other programs, and servers that run what they
 * are sent. One list for macOS and Linux: a path only the other system uses is not there.
 *
 * An app is listed under every name its data has, because the same app keeps it elsewhere on each system and in each
 * kind of package: `~/.config/<name>`, `~/Library/Application Support/<name>`, `~/snap/<name>` (or `~/.snap/data/<name>`),
 * `~/.var/app/<id>`.
 *
 * What agents and developer tools work from stays open (the tests name it): the agents' own folders, the login Keychain for
 * the agents that sign in there, ~/Library/Developer, Caches, Fonts, Preferences, and other apps' settings. So do settings a
 * build or a tool reads although a password can be in them (~/.gradle/gradle.properties, ~/.m2/settings.xml, pip.conf,
 * ~/.yarnrc.yml, ~/.my.cnf): without them the build stops. A file that is only there for the password is closed.
 */

interface AppData {
  /** Under ~/.config; its cache of the same name under ~/.cache goes with it. */
  readonly config?: readonly string[];
  /** Under ~/Library/Application Support; its cache of the same name under ~/Library/Caches goes with it. */
  readonly support?: readonly string[];
  readonly snap?: readonly string[];
  readonly flatpak?: readonly string[];
  /** Anywhere else under the home folder. */
  readonly home?: readonly string[];
}

const BROWSERS: readonly AppData[] = [
  // Firefox: ~/.mozilla, or the XDG folders where that one never existed.
  { home: [".mozilla"], config: ["mozilla"], support: ["Firefox"], snap: ["firefox"], flatpak: ["org.mozilla.firefox"] },
  { home: [".librewolf", ".waterfox", ".zen", ".floorp", ".local/share/torbrowser"], config: ["zen", "torbrowser"],
    support: ["librewolf", "Waterfox", "zen", "Floorp", "TorBrowser-Data"],
    flatpak: ["io.gitlab.librewolf-community", "net.waterfox.waterfox", "app.zen_browser.zen", "one.ablaze.floorp", "org.torproject.torbrowser-launcher"] },
  { config: ["google-chrome", "google-chrome-beta", "google-chrome-unstable"],
    support: ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Dev", "Google/Chrome Canary"], flatpak: ["com.google.Chrome", "com.google.ChromeDev"] },
  { config: ["chromium"], support: ["Chromium"], snap: ["chromium"], flatpak: ["org.chromium.Chromium", "io.github.ungoogled_software.ungoogled_chromium"] },
  { config: ["BraveSoftware"], support: ["BraveSoftware"], snap: ["brave"], flatpak: ["com.brave.Browser"] },
  { config: ["microsoft-edge", "microsoft-edge-beta", "microsoft-edge-dev"],
    support: ["Microsoft Edge", "Microsoft Edge Beta", "Microsoft Edge Dev", "Microsoft Edge Canary"], flatpak: ["com.microsoft.Edge", "com.microsoft.EdgeDev"] },
  { config: ["vivaldi", "vivaldi-snapshot"], support: ["Vivaldi"], snap: ["vivaldi"], flatpak: ["com.vivaldi.Vivaldi"] },
  { config: ["opera", "opera-beta", "opera-developer"], support: ["com.operasoftware.Opera", "com.operasoftware.OperaGX"], snap: ["opera"],
    flatpak: ["com.opera.Opera"] },
  { config: ["net.imput.helium"], support: ["Arc", "Dia", "Comet", "com.openai.atlas", "net.imput.helium", "Orion"] },
  { config: ["epiphany", "qutebrowser", "falkon"], home: [".local/share/epiphany", ".local/share/qutebrowser", ".local/share/kcookiejar"],
    support: ["qutebrowser"], flatpak: ["org.gnome.Epiphany", "org.qutebrowser.qutebrowser"] },
  // Safari, and what every app that uses the system's web view or its cookie store keeps.
  { home: ["Library/Safari", "Library/Cookies", "Library/WebKit", "Library/Caches/com.apple.Safari"] },
];

const MAIL_AND_MESSAGES: readonly AppData[] = [
  { home: [".thunderbird", "Library/Thunderbird"], snap: ["thunderbird"], flatpak: ["org.mozilla.Thunderbird", "org.mozilla.thunderbird"] },
  { config: ["evolution", "geary", "Mailspring"], home: [".local/share/evolution", ".local/share/geary", ".local/share/local-mail", ".local/share/akonadi",
    ".claws-mail"], support: ["Mailspring"], snap: ["mailspring"], flatpak: ["org.gnome.Evolution", "org.gnome.Geary", "com.getmailspring.Mailspring"] },
  { config: ["Slack"], support: ["Slack"], snap: ["slack"], flatpak: ["com.slack.Slack"] },
  { config: ["discord", "discordcanary", "discordptb"], support: ["discord", "discordcanary", "discordptb"], snap: ["discord"],
    flatpak: ["com.discordapp.Discord"] },
  { home: [".local/share/TelegramDesktop"], support: ["Telegram Desktop"], snap: ["telegram-desktop"], flatpak: ["org.telegram.desktop"] },
  { config: ["Signal", "Signal Beta"], support: ["Signal"], snap: ["signal-desktop"], flatpak: ["org.signal.Signal"] },
  { config: ["Element"], support: ["Element"], snap: ["element-desktop"], flatpak: ["im.riot.Riot"] },
  { config: ["teams-for-linux", "Microsoft/Microsoft Teams"], support: ["Microsoft/Teams"], snap: ["teams-for-linux"],
    flatpak: ["com.github.IsmaelMartinez.teams_for_linux"] },
  { home: [".zoom"], support: ["zoom.us"], flatpak: ["us.zoom.Zoom"] },
  { support: ["WhatsApp"], home: [".purple"] },
  // Mail kept in folders on the disk, and messengers for a terminal.
  { config: ["weechat", "hexchat"], home: ["Maildir", ".mail", ".local/share/mail", ".weechat", ".local/share/weechat", ".irssi", ".local/share/signal-cli"] },
  // Apple's own: mail, messages, contacts, calendars, calls, accounts, what the system learns from them, and device backups.
  { home: ["Library/Mail", "Library/Messages", "Library/Calendars", "Library/Reminders", "Library/Accounts", "Library/IdentityServices",
    "Library/Suggestions", "Library/Biome", "Library/Metadata/CoreSpotlight"],
    support: ["AddressBook", "CallHistoryDB", "CallHistoryTransactions", "MobileSync", "com.apple.TCC"] },
];

const PASSWORD_MANAGERS: readonly AppData[] = [
  { config: ["1Password", "op"], support: ["1Password"], snap: ["1password"], flatpak: ["com.onepassword.OnePassword"] },
  { config: ["Bitwarden", "Bitwarden CLI"], support: ["Bitwarden", "Bitwarden CLI"], snap: ["bitwarden", "bw"], flatpak: ["com.bitwarden.desktop"] },
  { config: ["keepassxc"], support: ["KeePassXC"], snap: ["keepassxc"], flatpak: ["org.keepassxc.KeePassXC"] },
  { config: ["Proton Pass", "NordPass", "Authy Desktop"], support: ["Proton Pass", "NordPass", "Dashlane", "Authy Desktop"], flatpak: ["me.proton.Pass"] },
  // KDE's wallet beside GNOME's keyring, and gopass beside pass.
  { home: [".local/share/kwalletd", ".local/share/gopass"], config: ["gopass"], flatpak: ["org.gnome.World.Secrets"] },
  // The command lines of LastPass and, beside its own, of Bitwarden.
  { config: ["lpass", "rbw"], home: [".lpass", ".local/share/lpass", ".local/share/rbw"], support: ["rbw"] },
];

const WALLETS: readonly AppData[] = [
  { config: ["Exodus"], support: ["Exodus"] },
  { config: ["atomic"], support: ["atomic"] },
  { config: ["Ledger Live", "Ledger Wallet"], support: ["Ledger Live", "Ledger Wallet"] },
  { config: ["@trezor/suite-desktop"], support: ["@trezor/suite-desktop"] },
  { home: [".electrum", ".sparrow", ".walletwasabi", "Monero/wallets"] },
  { home: [".bitcoin", ".litecoin", ".dogecoin"], support: ["Bitcoin", "Litecoin", "Dogecoin"], snap: ["bitcoin-core"] },
  { home: [".ethereum", "Library/Ethereum", ".foundry/keystores", ".brownie/accounts", ".sui", ".aptos", ".near-credentials"] },
];

/** Programs that sign in to other computers and databases, with the passwords and keys they keep for it. */
const REMOTE_ACCESS: readonly AppData[] = [
  { config: ["filezilla"], home: [".filezilla"], flatpak: ["org.filezillaproject.Filezilla"] },
  { config: ["remmina"], home: [".remmina", ".local/share/remmina"], snap: ["remmina"], flatpak: ["org.remmina.Remmina"] },
  { home: [".local/share/DBeaverData", "Library/DBeaverData"], snap: ["dbeaver-ce"], flatpak: ["io.dbeaver.DBeaverCommunity"] },
  { config: ["GitKraken"], home: [".gitkraken"], support: ["GitKraken"], snap: ["gitkraken"], flatpak: ["com.axosoft.GitKraken"] },
  { config: ["Postman", "Insomnia", "MongoDB Compass", "Termius"], support: ["Postman", "Insomnia", "MongoDB Compass", "Termius"],
    snap: ["postman", "insomnia", "termius-app"], flatpak: ["com.getpostman.Postman", "rest.insomnia.Insomnia", "com.mongodb.Compass"] },
  // Who may see this computer's screen, with the password for it.
  { config: ["tigervnc", "rustdesk"], home: [".vnc", ".anydesk", "Library/Preferences/com.carriez.RustDesk"] },
  // NetworkManager's copies of a person's VPN certificates and keys; PuTTY's sessions.
  { home: [".cert", ".putty"] },
];

/**
 * What was typed, passwords and keys among it: shells, language prompts and databases. People switch one off with a link
 * to /dev/null; the wall then closes the link's name and nothing it leads to outside the home folder (`closedAt`).
 */
export const HISTORIES: readonly string[] = [
  ".bash_history", ".zsh_history", ".zsh_sessions", ".histfile", ".local/state/bash/history", ".local/state/zsh/history", ".config/zsh/.zsh_history",
  ".local/share/fish/fish_history", ".local/share/atuin", ".config/nushell/history.txt", ".config/nushell/history.sqlite3",
  "Library/Application Support/nushell/history.txt", "Library/Application Support/nushell/history.sqlite3",
  ".python_history", ".node_repl_history", ".irb_history", ".psql_history", ".mysql_history", ".sqlite_history", ".rediscli_history", ".mongosh",
];

/** Files that are only there for a password or a key: databases, mail programs, git, and file encryption. */
const PASSWORD_FILES: readonly string[] = [
  ".pgpass", ".mylogin.cnf", ".authinfo", ".authinfo.gpg", ".msmtprc", ".config/msmtp", ".mbsyncrc", ".offlineimaprc", ".fetchmailrc", ".config/aerc/accounts.conf",
  ".config/git/credentials",
  ".vault-token", ".config/sops", ".config/age", ".age", "Library/Application Support/sops",
];

/**
 * Sign-ins of cloud services and code hosts beside those confinement.ts names (AWS, Azure, Google Cloud, GitHub, Docker,
 * Kubernetes), and of package registries beside npm's and PyPI's. Each is a file or folder its command line keeps its
 * sign-in in. Left out are those whose tool stops as a whole when it cannot read the file, also for work that needs no
 * sign-in: Vercel's, Netlify's, Firebase's, Poetry's, uv's and Hugging Face's.
 */
const SIGN_INS: readonly string[] = [
  ".fly/config.yml", ".wrangler/config", ".config/.wrangler/config", "Library/Preferences/.wrangler/config", ".cloudflared", ".supabase/access-token",
  ".config/stripe", ".railway", ".render", ".config/doctl", "Library/Application Support/doctl", ".config/hcloud", ".config/scw", ".config/linode-cli",
  ".config/openstack", ".oci", ".aliyun", ".tccli", ".bluemix", ".ovh.conf", ".s3cfg", ".boto", ".config/rclone",
  ".terraform.d/credentials.tfrc.json", ".pulumi/credentials.json", ".databrickscfg", ".snowflake",
  ".config/glab-cli", "Library/Application Support/glab-cli", ".config/tea", ".config/github-copilot",
  ".cargo/credentials.toml", ".cargo/credentials", ".gem/credentials", ".local/share/gem/credentials", ".composer/auth.json", ".config/composer/auth.json",
  ".config/containers/auth.json", ".m2/settings-security.xml", ".kaggle", ".config/kaggle", ".appstoreconnect", ".private_keys",
];

/**
 * AgenC's programs without a window: the Market client with its wallet, the key that opens it, its backups and its sockets
 * (headless/bot/paths.ts), a wallet service started by hand, and the worker with its own key file (agenc-protocol).
 */
const AGENC_PROGRAMS: readonly string[] = [".agenc-market", ".local/share/agenc-wallet", ".config/agenc-worker", ".local/state/agenc-worker"];

/**
 * Programs of the person's that run outside the wall and do what they are sent, by the folder of their socket: container
 * engines and virtual machines, which hand any folder of the person's to what runs in them (as ~/.docker's does), with
 * their keys; pm2, which keeps programs running; and the servers of WezTerm and iTerm2, which open a shell. Those with a
 * socket in the temporary or the runtime folder are in confinement.ts.
 */
const SERVERS: readonly string[] = [
  ".orbstack", ".colima", ".config/colima", ".lima", ".rd", ".local/share/rancher-desktop", "Library/Application Support/rancher-desktop",
  ".local/share/containers/podman/machine", ".minikube",
  ".pm2", ".local/share/wezterm", "Library/Application Support/iTerm2/private",
];

function places(app: AppData): string[] {
  const under = (folder: string, names: readonly string[] | undefined): string[] => (names ?? []).map(name => `${folder}/${name}`);
  return [...app.home ?? [], ...under(".config", app.config), ...under(".cache", app.config), ...under("Library/Application Support", app.support),
    ...under("Library/Caches", app.support), ...under("snap", app.snap), ...under(".snap/data", app.snap), ...under(".var/app", app.flatpak)];
}

/** The editors built on VS Code: where they and their extensions keep tokens. Their settings beside it stay open. */
const EDITORS = ["Code", "Code - Insiders", "Code - OSS", "VSCodium", "Cursor", "Windsurf", "Antigravity", "Kiro", "Trae"];

/** All of it, relative to the home folder. */
export const PRIVATE_PLACES: readonly string[] = [
  ...[...BROWSERS, ...MAIL_AND_MESSAGES, ...PASSWORD_MANAGERS, ...WALLETS, ...REMOTE_ACCESS].flatMap(places),
  ...EDITORS.flatMap(name => [`.config/${name}/User/globalStorage`, `Library/Application Support/${name}/User/globalStorage`]),
  ...HISTORIES, ...PASSWORD_FILES, ...SIGN_INS, ...AGENC_PROGRAMS, ...SERVERS,
];

/**
 * Places a program is started from without the person starting it: by the login, the shell, the desktop or launchd, and
 * git's own settings, which name programs for every git of the person's, Desktop's among them. Whatever is written there
 * runs outside the wall later, so no outside agent writes them. They stay readable: a shell in the wall needs its own.
 * An editor's or a terminal's settings are not here: the person has agents write those, and they run nothing by themselves.
 */
export const START_PLACES: readonly string[] = [
  // Shells.
  ".profile", ".bash_profile", ".bash_login", ".bash_logout", ".bashrc", ".bash_aliases", ".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout",
  ".config/zsh/.zshenv", ".config/zsh/.zprofile", ".config/zsh/.zshrc", ".config/zsh/.zlogin", ".kshrc", ".cshrc", ".tcshrc", ".login",
  ".config/fish/config.fish", ".config/fish/conf.d", ".config/fish/functions",
  ".config/nushell/config.nu", ".config/nushell/env.nu", ".config/nushell/login.nu", ".config/nushell/autoload",
  // git.
  ".gitconfig", ".config/git",
  // macOS: launchd's jobs, and what the system or its apps load by themselves.
  "Library/LaunchAgents", "Library/Services", "Library/Scripts", "Library/Application Scripts", "Library/Input Methods", "Library/QuickLook", "Library/Spotlight",
  "Library/Screen Savers", "Library/PreferencePanes",
  // Linux: the session's start, its services and their environment.
  ".config/autostart", ".config/autostart-scripts", ".config/plasma-workspace", ".config/systemd/user", ".local/share/systemd/user", ".config/environment.d",
  ".local/share/dbus-1/services", ".xprofile", ".xinitrc", ".xsession", ".xsessionrc", ".pam_environment",
  // What GNOME and KDE load into the desktop itself, and GNOME's settings, which name it and its shortcuts' commands.
  ".local/share/gnome-shell/extensions", ".config/dconf", ".local/share/plasma", ".local/share/kwin",
  // The no-window Market's program, which its connector starts (headless/bot/package/places.ts).
  ".local/share/agenc-market", ".local/bin/agenc-market",
];

/** Where Linux's packages keep their data: no Mac has these folders, so its rules leave them out. */
export const LINUX_PACKAGE_FOLDERS: readonly string[] = ["snap", ".snap", ".var/app"];

/** In one of them and still written: git's own list of ignored files runs nothing, and Claude Code adds its local settings to it. */
export const WRITTEN_IN_START_PLACES: readonly string[] = [".config/git/ignore"];

/**
 * Of those, the folders programs are started from on Linux that are often not there yet. A Linux wall protects only what
 * exists, so Desktop makes them, empty, before a chat whose wall leaves writes open.
 */
export const LINUX_START_FOLDERS: readonly string[] = [".config/autostart", ".config/systemd/user", ".config/environment.d", ".config/git"];

/**
 * Linux: private files in a folder that carries a product's and a version's name, looked up when a chat starts: the folder,
 * whether the products have one each in it, and how the file is called. JetBrains' IDEs and Android Studio keep the person's
 * passwords in a file of their own; they, Zed, and the editors built on VS Code where there is no runtime folder, have
 * the socket there through which a running one takes what it is asked to open. (macOS: PRIVATE_MAC_PATTERNS.)
 */
export const PRIVATE_LINUX_NAMES: ReadonlyArray<{ readonly folder: string; readonly products: boolean; readonly file: RegExp }> = [
  ...["JetBrains", "Google"].flatMap(vendor => [{ folder: `.config/${vendor}`, products: true, file: /^c\.(kdbx|pwd)$/ }, { folder: `.cache/${vendor}`, products: true, file: /^\.port$/ }]),
  { folder: ".local/share/zed", products: false, file: /^zed-.*\.sock$/ },
  ...EDITORS.map(name => ({ folder: `.config/${name}`, products: false, file: /-(main|shared)\.sock$/ })),
];

/** A path, or a part of one, as a regular expression matches it. */
export function regexText(path: string): string {
  return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const startingWith = (names: readonly string[]): string => `(${names.map(regexText).join("|")})`;

/** macOS: where JetBrains' IDEs and Android Studio have one folder each, below Application Support and Caches. */
export const MAC_PRODUCTS = "(JetBrains|Google)/[^/]+";

/**
 * macOS: folders below Application Support of developer tools that make, rename and delete folders of their own there and
 * never keep a web session. Every other folder there stays where it is (seatbeltCommand); a chat runs these tools, so in
 * theirs it still moves and deletes folders.
 */
export const MAC_TOOL_FOLDERS: readonly string[] = [
  // Python: the packages each new environment starts with, Poetry's own environment, and the environments of the others.
  "virtualenv", "pypoetry", "pipx", "hatch", "pdm",
  // Node versions, each moved into place once it is there.
  "fnm",
  // Go's settings and counters.
  "go",
];

/**
 * macOS: what is private by its name wherever it lies below a folder: that folder, relative to the home folder, and a
 * regular expression of the path in it.
 *
 * Sandboxed apps' folders, by how their name starts: an app has several (its helpers and extensions, one per team). Only
 * apps of the kinds above: the rest stays open, because the person may be building one. Then every other app's web
 * sessions and saved sign-ins, as any app built on a browser keeps them, and the cookie files of all the others; and what
 * PRIVATE_LINUX_NAMES closes on Linux.
 */
export const PRIVATE_MAC_PATTERNS: ReadonlyArray<{ readonly folder: string; readonly path: string }> = [
  { folder: "Library/Containers", path: startingWith(["com.apple.Safari", "com.apple.mail", "com.apple.MobileSMS", "com.apple.iChat", "com.apple.Notes", "com.apple.AddressBook",
    "com.apple.iCal", "com.apple.reminders", "com.apple.Passwords", "com.1password.", "com.bitwarden.", "com.maxgoedjen.Secretive", "in.sinew.Enpass",
    "com.tinyspeck.slackmacgap", "com.microsoft.teams", "com.microsoft.Outlook", "com.readdle.smartemail", "com.mimestream.", "net.whatsapp.",
    "ru.keepcoder.Telegram", "com.docker."]) },
  // By team: 2BUA8C4S2C is 1Password's (its ssh agent's socket is in there), 6N38VWS5BX Telegram's, UBF8T346G9 Microsoft's.
  { folder: "Library/Group Containers",
    path: startingWith(["group.com.apple.", "2BUA8C4S2C.", "6N38VWS5BX.", "UBF8T346G9.Office", "group.net.whatsapp.", "group.strongbox.", "group.com.docker"]) },
  { folder: "Library/Application Support", path: "(.*/)?(Cookies|Login Data|Login Data For Account|Web Data|Extension Cookies)(-journal|-wal|-shm)?$" },
  { folder: "Library/Application Support",
    path: "(.*/)?(Local Storage|Session Storage|IndexedDB|WebStorage|Local Extension Settings|Sync Extension Settings)(/|$)" },
  { folder: "Library/HTTPStorages", path: ".*\\.binarycookies" },
  { folder: "Library/Application Support", path: `${MAC_PRODUCTS}/c\\.(kdbx|pwd)$` },
  { folder: "Library/Caches", path: `${MAC_PRODUCTS}/\\.port$` },
  { folder: "Library/Application Support", path: "[^/]+/[^/]*-(main|shared)\\.sock$" },
];
