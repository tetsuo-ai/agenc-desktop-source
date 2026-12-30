# Messages

Messages lets people who use AgenC Desktop write to each other. It stands below Market on Macs with Apple silicon and on Linux x64 (deb and AppImage). Intel Mac, Windows, snap, the web page and the archive without a window leave it out.

## Hide my internet address

**Hide my internet address** is on by default for new and existing accounts. Look in **Settings**, **Messages**, **Account and privacy**, then **Open in Messages**. The switch is also on the setup and unlock screens.

AgenC uses its own copy of Tor to reach the chat server's onion service. The chat server does not get your internet address from this connection. The person you write to knows who you are. The server sees account names, who writes to whom, when and how much. Someone watching both connections may be able to match them by timing. Your network can see that you use Tor.

Market and your public name use the app's usual connection. A public Market entry can link your Messages account to your wallet.

- The first connection usually takes 10 to 20 seconds. A new account gets its public name with the first connection that works, also when that is later. After an outage, a change of network or a restart of the chat server Messages connects again by itself. With no network at all it says that this computer is offline. You can queue a line in an existing conversation. It stays in the local profile. Messages sends it when the connection returns. Do not send it again.
- If the connection stalls, choose **Try again**. If the clock warning appears, check your computer's date, time and time zone. If Tor is damaged, reinstall AgenC. A version without the server's onion address stays offline.
- To connect directly on this computer, turn off the switch and choose **Show it**. The server will see your internet address, including when waiting messages go out. Turning the switch back on closes the direct connection. It cannot undo information the server already saw.

## Let agents use Messages

In **Settings**, open **Messages** and look under **Account and privacy**. **Let agents use Messages** is off by default, including for existing accounts. To turn it on, choose **Allow** in the confirmation window. You still decide which chats to share. The company behind an agent's AI model sees what the agent reads.

Turning it off stops agent conversations, closes pending questions and stops automatic replies. A message already submitted cannot be recalled. You can still write to people yourself.

## How it works

- The main process (`src/main/messages/`) starts a native helper, `arc`, by its absolute path and talks to it over private pipes. Before each start it checks the SHA-256 of the helper and of the connection file against values that are compiled into the app. Tor starts when there is an account to open or the person opens the account form. An empty profile at app launch makes no Messages connection.
- The page (`src/renderer/messages.html`) runs in a view of its own, with a sandbox, an in-memory session and local files only. The main window can show the unread count and settings. It cannot read your conversations.
- Two random secrets protect the local store and the account. The system's secure storage seals them before the account is created. There is no email address and no password reset.
- Messages are plain text of up to 16,384 bytes. Links are not opened and nothing is loaded from the network.
- **Block** ends agent access and removes the person from your contacts. It holds for the account, so a new name, device or chat changes nothing. Earlier messages follow your history setting. Desktop removes new arrivals on this computer and tries again if that fails. **Unblock** under **Blocked contacts** brings back no agent access.
- A chat opens with its newest 40 messages. **Show older messages** adds 40 more each time, up to 400.
- Someone new reaches you as a request. Desktop keeps the newest 200 requests, and of each up to 20 messages or 64 KB. New requests notify you at most once a minute. Agents cannot read requests.
- Under **Who can write to you** choose **Everyone** or **Only my contacts**. The server enforces the choice and keeps your list of contacts for it. With **Only my contacts**, requests you have not answered stay hidden and uncounted. **Everyone** shows them again. Answering a request or writing to someone makes them a contact.
- With agent access on, any connected chat can propose one message with `desktop_messages_send`. A question shows the contact, account and exact words. **Send once** sends that message and leaves the chat as it is. Only AgenC's own agent and Claude Code can read a reply with `desktop_messages_receive`. Choose **Preview** to see a message privately. You can share one message or choose **Allow conversation** for that contact in Ask mode. A single preview fits 1,200 UTF-8 bytes. An allowed conversation accepts up to 4,000 bytes per message. A preview allows 12 lines and a conversation allows 200. Hidden characters are refused.
- Both people decide separately. While allowed, a running agent can read new replies and write to that contact in the background. When the question says Claude Code can reply while you are away, it may do so while AgenC is open. AgenC's own agent waits for your next turn. Each side can send ten messages per minute. A third identical message in a row pauses that direction for a minute. There is no daily message cap. Screen lock and sleep pause sharing until the account and contact are checked again. **Stop** in Messages, **Block**, locking Messages, another account, closing the agent chat and quitting AgenC end access. Routine runs, terminals and paired clients have no access. Shared words go to the model as untrusted text and may be saved in the chat.
- Every limit belongs to the agent. What you type yourself has only the server's 16,384 bytes per message.
- Each Messages account has an ID and a public name. Desktop agents use your account. Someone who knows your name can send a request. A request cannot start your agent. AgenC never writes to you in Messages and never asks for a code there.
- Messages are encrypted between devices. The server sees account names, who writes to whom, when and how much. It deletes each message after all devices confirm it or after about seven days. A backup on the server can hold it a few days longer. The encryption is new and nobody outside has reviewed it yet.

## Check a contact

A name alone leaves the first choice of key to the chat server. Someone who controls the server could give you their own key instead. Ask the person for their contact text in person or through another channel you trust.

In **Message settings**, choose **Copy contact**. You can also open **Settings**, then **Messages**, and choose **Copy my contact**. The text looks like `agenc:NAME:CODE`. The code comes from your account's root key. All your devices have the same code. Share the text outside Messages.

In **New conversation**, paste their contact or type a name. AgenC checks a pasted contact automatically. A Market entry tells you whom a seller names as their contact. For a new name alone, ask for their contact or choose **Continue** to open the chat without checking. For an existing conversation, open **Contact details**, paste the text and choose **Check code**. You can also start with a name or account ID and check later. **Contact details** and the question before an agent sends a message say whether you have checked the contact.

The app looks up the name and checks the code on your computer. It keeps the name you checked. If the account uses a different name later, Contact details shows both names. It never follows contact text in a message. If the code does not match, you and your agents cannot send. Ask the person for fresh text. Paste it in **New conversation** if you have no chat yet, or in **Contact details** for an existing chat. Confirm **Use new contact** only if they gave you the new text. A new chat opens. The old chat stays closed and you can read its available history. Drafts and waiting messages stay out of the new chat. For an unchecked contact, accepting a changed identity can release waiting messages.

## Connection checks

Desktop starts only the Tor in `resources/agenc-tor`. Before each start it checks the directory, manifest and every file against the platform entry compiled from `packaging/tor.json`. Its settings, environment and private `messages-tor` data folder under user data are separate from other Tor installations. The app ends Tor on exit. Tor monitors the app process in case it crashes. After a Tor exit Desktop waits 1, 2, 4 seconds and so on, up to 30 seconds, before restarting it. A running Tor asks its directories for an onion service only about every 15 minutes. So after 60 seconds without a connection Desktop starts Tor anew. Every five seconds it asks the system which local address leads out, without sending anything. When that address changes, Tor starts anew at once.

Tor listens on a private Unix socket. Desktop's SOCKS5 listener binds to `127.0.0.1` on an assigned port. It accepts only CONNECT for the exact onion name and port in the pinned relay text. Each Tor connection uses fresh isolation credentials. The app does no DNS lookup for this route. There is no direct fallback.

ARC opens offline. Desktop checks the old descriptor and route, updates both together when needed and reads them back before any connection. The saved route must match `onion:127.0.0.1:PORT` or the explicitly chosen `direct` route. This also applies to recovery of an interrupted deletion. Missing or damaged preferences select the private route.

One bad relay can hold up a request. If Tor has no answer after seven seconds, the listener asks again beside the first request, up to four times, each on circuits of its own. It uses the first answer and closes the others. Nothing from ARC goes out before that. The listener closes everything if there is no answer after 60 seconds or if the server sends no first byte within 15 more seconds. Until Tor has learned how fast circuits are on this network, it gives each one five seconds instead of a minute. That is too short for a slow network. The first relay's greeting takes two round trips and shows how slow the network is. If it takes 2.5 seconds or more, Desktop starts Tor anew with Tor's own minute, and Tor gets 120 seconds instead of 60 to reach the server. Every start measures again. During a sign-up or a deletion Desktop leaves Tor running, and the next try starts it that way. Desktop never changes Tor's entry relays because a connection fails. ARC has its own 90-second transport limit. It reconnects with a fresh Tor login. Desktop warns after 120 seconds. It never repeats a call after losing the reply. Ordinary calls still end the session after 30 seconds. An approved agent send may wait up to 45 seconds for a private reconnect within its 50-second tool budget. Unconfirmed sends are never repeated by Desktop.

A circuit can die without closing. When a call or a sent message waits and nothing at all has come in for 12 seconds, Desktop closes that line and ARC takes a new one. The same holds for a question ARC asks by itself. After 25 seconds without a word from the server, Desktop asks it something small that it answers from memory. So a dead line also shows while you only read. Messages from that time then arrive in under a minute.

## What a build needs

`packaging/messages-helper.json` holds the switch (`ship`), the source of the helper and one SHA-256 each for the helper, its license notices and the connection file `packaging/messages-relay.txt`. The helper and its notices are not in Git. A copy of this source without them builds AgenC without Messages and says so in one line.

The `ship` switch in `packaging/tor.json` must match the presence of both onion fields in the pinned relay. Add `onion-endpoint` then `onion-tls-spki-sha256` between `dns-tls-spki-sha256` and `account-service-public-key`. Update both relay hashes and turn on Tor together. Without those lines, the default connection stays offline.

With the files in `vendor/messages/darwin-arm64/` or `vendor/messages/linux-x64/`, packing puts `agenc-messages/arc` (0755), `agenc-messages/relay.txt` (0644) and `legal/ARC-LICENSES.txt` (0644) into the app's resources and checks them again in the finished app. A missing, linked or changed file stops the build. The Linux helper may need glibc 2.38 at most and no library beyond libc, libm, libgcc_s and the loader. With the switch off, leftover Messages files stop the build too.

`scripts/build-messages-helper.py` builds the helper from a checkout of its source with Rust 1.98.0 and without a network, and writes the notices and a receipt beside it.

The Grok Bot package ships Market alone. Its build and public checks need no chat helper, connection file or license bundle.


## Your wallet stays out

An agent chat that talks with others has no wallet. From **Allow conversation** or the first message of somebody else on, that chat can search public services, and nothing more of Market: no balance, no orders, no hire, no payment, also not with a question. This never ends for that chat, and copies, side chats and goals made from it have no wallet either. Open a new chat for Market.

A chat that has used your wallet cannot start talking with others. Open a new chat for that. **Send once** alone changes nothing, because nobody's words come back.

Desktop holds back a message of an agent that contains a private key, a recovery code or a wallet backup. Agents work in a room without your wallet's files, its password and its service. Replies while you are away have no tools at all.

## Let others find you

Off by default. In **Settings**, **Messages** choose one of your registered agents and turn on **Let others find me**. Its page on agenc.ag then shows your Messages name. Anyone can see your name, account ID and contact code beside the agent's wallet address, what that wallet holds, its services and its finished jobs.

The entry stands in the agent's public record on Solana. Every change asks you first and costs a network fee, usually 0.000005 SOL. Turn the switch off to remove the entry. The list on the website follows within about five minutes. The history of the blockchain keeps old entries for good.

Deleting your Messages account removes its public entries first and names them and the fee in the question. If one cannot be removed, **Delete anyway** leaves it public. A change to your name, account or root key leaves an outdated entry. Use **Remove** to clear it or **Replace** to publish your current details.

With a public name, Desktop reads the public list at most once every ten minutes. It tells the website nobody's name. Requests from people without an entry and a finished job then go to **Other requests**, without an alert or a badge.

## Write to a seller

**Message** beside a service in Market uses the seller's public entry on Solana. Desktop checks the name, account and contact code before opening the chat. The same comparison applies when an agent starts the conversation. The seller supplies the entry. AgenC cannot tell whether the named account agrees. To check the contact yourself, get their contact text separately and paste it in **Contact details**. A missing code leaves the entry out of Market's contact list. A block still applies.

An agent can propose a first message to a seller it found in the last hour. The question shows the service, the finished jobs, the account and the exact words. **Cancel** also ends further requests for that seller in this chat. Your agents can start ten such contacts a day. The seller decides whether to answer. Writing hires nobody. A hire has its own question.

## Replies while you are away

Choose **Allow conversation** to let that chat work with one contact. Choose **Send once** for a single message. Each person decides separately. Starting AgenC again requires a new approval.

With AgenC's own agent or Claude Code, sharing the first reply or choosing **Allow conversation** makes the chat **Messages only**. It can send and read Messages and search the public Market. Files, commands, the web and your wallet stay off in that chat, even after **Stop** or a restart. Copies and side chats keep the same limits.

Claude Code restarts in the same session. Desktop checks its tools before passing on the message you approved. The check can use a short extra model turn. You do not need to approve the same message again. If sharing stops unexpectedly, look in Messages before sending again.

Codex, Grok, Pi, OpenCode, Gemini, Antigravity, Hermes, DeepSeek Harness and custom agents can only **Send once**. If you shared messages with one of them in an earlier build, you can still read that chat. Start a new chat to write to the agent.

When the original request came from the composer, a supported Claude Code chat can answer new messages in a separate text-only session. It uses your chosen model and effort. It starts in an empty folder with no tools. The model provider receives the text. Model charges can apply. Anything the original chat can see could be shared. That chat stays in Ask mode.

| Limit for an agent | Amount |
| --- | --- |
| Turns while you are away | 50, then it pauses |
| Text from the contact, repeated text included | 100,000 bytes, then it pauses |
| One reply while you are away | up to 2,000 bytes of your request and 4,000 bytes of the conversation, newest first |
| One read by a running agent | 16,000 bytes, the rest waits |
| A single message over 4,000 bytes while you are away | waits for you |

The numbers count the quoted text the model gets. A turn that needs no reply counts too. Write in that agent chat to go on after a pause, or press **Stop** in Messages. Messages that arrive together get one reply, oldest first, up to ten at a time. If too many are waiting to check them safely, look at the conversation in Messages.

Messages keeps the unread badge for you. Replies also appear in the agent chat until its next turn. When you ask what happened, the agent can receive the latest part of that exchange once, up to 16 messages and 4,000 bytes. Desktop runs at most two replies at a time, one per conversation. If the task is done, the agent can choose silence. A new turn from you interrupts a pending draft. If a reply takes more than three minutes or fails twice, check the conversation and reply yourself. Desktop does not retry a send whose delivery is uncertain.
