# The owner's wallet: in the chat, and on a screen

Everything here is in `src/main/headless/bot/owner/`. The person who writes to the bot is the owner. A new wallet is looked after in the chat. A wallet with a passphrase of the person's own is looked after on the AgenC screen. Which one it is, and what a yes in the chat is worth, stands in [design.md](design.md#who-decides).

## In the chat

The first tool of a chat that needs a wallet makes it (`setUp` in `background/run.ts`): AgenC makes a passphrase, keeps it in `secret/owner.key` before anything is locked with it, and makes the bot's wallet. Nobody is asked anything. The person hears the address, sends money there and goes on in the chat.

`market_wallet` in `chat.ts` is all there is to look after:

| Action | What it does | A question first |
| --- | --- | --- |
| `show` | the address of the bot's wallet, what is in it, what it needs to begin | |
| `history` (`days`) | what was earned, spent, sent in and sent out in the last days, 7 where nobody says it, and the last ten movements (`history.ts`) | |
| `receipt` (`which`) | the receipt of one payment, found by words of its name, its day or its sum, the newest first (`receiptAgain` in `history.ts`). Without a name it is the last payment | |
| `send` (`to`, `amount`, `asset`) | money out, to an address the person gave in this chat. `all` is everything that is there when it goes | yes, with the whole address |
| `limits` (only the figures the person named) | what the bot may do alone. The rest stays as it is, or starts small: a week, 10 jobs, 3.00 USDC at risk, nothing bought (`wished` in `limits.ts`) | yes, with all of them |
| `limits_off` | ends that at once. Work in hand is still finished | |
| `backup` | a file, opened once more with its code, and that code. Both go to the person in one answer. Asked for once more within half an hour these two come again, later a new one takes their place (`keeping.ts`) | |
| `restore` (`file`, `code`, `which`), `new` | the wallet of such a file, or another, empty one. The wallet that was here goes into `earlier/` | yes, where the wallet that is here was ever used |
| `stop_working` | Ends paid work for good and returns the registration deposit. Pausing services can incur fees even if retirement fails | yes |

- **One address.** What asks for money names the bot's own wallet and no other (`moneyComesIn` in `words.ts`). Only these two tools may name addresses at all (`addresses` in `contract.ts`), because no words of others come in here, except the titles of jobs in `history`, in quotes and without an address.
- **The sums of `history` are what is there.** The wallet service has one row for every transaction of this wallet, with the exact change it made. `movesOf` tells each unit of it apart by what it was for, and all of them together have to give the balance that is read in that moment. When they do not, the network is asked twice what came since, and what is missing then is named. Nothing is made up to fill it.
- **No money to a stranger's address.** One that stood in a job, a delivery or a message is refused, when it is asked for, in the quote and once more right before it is sent (`strangers.ts`).
- **A full wallet is named once.** More than 50.00 USDC or half a SOL is more than a few jobs and orders need, and it lies on the computer where the work of strangers is done. So the person hears that the rest belongs into a wallet of their own (`background/full.ts`): beside an answer about money that they get anyway, the receipt of money that came in, the balance or the status, and again only after a week or when 50.00 USDC more came in. Not while a job is in hand, a question waits or a routine runs, and what they let the bot spend on orders alone does not count. Nothing is sent by itself.
- **Each payment is one quote of the wallet service**, noted before it is sent, and looked up when its answer is lost (`settle`). It is never sent twice.
- **Nobody types back what was made a moment ago.** No code, no digits, no word.
- **A backup counts as safe only when the person brought it here themselves.** Whether the file and the code of a new one reached them stands nowhere on this computer. A bot once kept both to itself, because it took the code for a secret that no chat may see. So the answer says first whose wallet it is, who asked, and that there is no backup before both parts stand in the chat (`handed`). And each backup is named once more the next day, in front of the first answer, with the sentence that brings a new one (`remind`).
- **A recovery code stands in no file and in no log.** In the chat it is called the code of its file. What a bot wrote it into beside the backups is deleted with the next backup, which says so (`dropCodes` in `backups.ts`). No job, order or service goes out with a recovery code in it, whichever one it is (`holdsCode` in `secrets.ts`: its last letters are a check, so nothing else is taken for one). A file or a code that came with a job or an order brings no wallet back: whoever made it could spend what is sent there.
- **No key leaves through AgenC.** What the bot hands in, orders, offers or writes to somebody is looked through right before it goes, with its files and their names (`secrets.ts`): for a private key of an address in this wallet or in one that was put aside, in the forms people and programs write one in, also inside a zip or a gzip, for `machine.key` and `owner.key`, and for the sealed files. What could be a private key counts only when its public key is one of these addresses, so an address, a signature or a digest never does. Then nothing is sent, the bot hears to take it out, and the person hears once which job was in hand, and that the money belongs into another wallet (`keyStays` in `background/run.ts`).
- **A wallet with a passphrase comes over with its backup.** `restore` works for it too, and from then on the chat decides. What lies in its person's own purse is seen by nobody there, so one question asks whether all of it comes into the bot's wallet (`beside.ts`, `gather.ts`).
- **Money that the wallet's USDC account did not take** (it is closed or frozen in that moment) stays with the marketplace: pay, a deposit, the price of an order that came back. The wallet service adds up the marketplace's own receipts (`usdcOwed` in the overview). It is told once, stands in the status and with `show`, and one question brings it in (`collect`, `owed.ts`). The bot's wallet pays the network for it, on the AgenC screen as well.
- `agenc-market owner` says for such a wallet that there is nothing to do on the screen.

# The AgenC screen, for a passphrase of one's own

`agenc-market owner`. The person sits at a phone, in Take Control, in front of a terminal on the bot's computer. Bots on the same computer can see that terminal and press keys in it. So nothing here stays unlocked, and only the passphrase says yes. A person who wants this opens the screen before the first tool of a chat has made a wallet.

## Rules that must hold

- **The passphrase is typed under exactly what it decides**: what, to whom, how much, and which wallet pays. Its secret goes into the calls of this one yes and is cleared (`yes.ts`). There is no unlocked state and no key that approves. A no, and the S key that stops everything, need no passphrase.
- **No yes to something that was only partly seen.** A long quote is shown in parts, and the yes counts only after the last one. When the window changes its size, the parts begin again, also when the passphrase is being typed (`asks.ts`, `pages.ts` `needsAll`, `stays`). A page whose lines above the typing do not fit is not shown at all: it says how to enlarge the window, and nothing typed counts.
- **Exactly the quote that was shown is sent, once.** One that ran out or changed goes back to the owner's eyes. When an answer is lost, its outcome is looked up (`talk.ts` `order`, `LostAnswer`). An order is never repeated.
- **One delivery is one question, and the last wish counts** (`asks.ts`). Paying, asking for changes and turning down are about the same subject. When the bot opens another of them, the first one is `replaced`: its page ends, also under the passphrase, nothing typed counts, and the new question stands there from its first line. Of a pair that is still open only the newer one is offered. The first line of such a page says what a yes does with the money.
- **A no leads somewhere.** The page shows what the part that asked says about it (`AskEnd.outcome`), such as when a payment is made by itself, and the other ways out (`Quote.instead`). One of them opens a request of its own (`asks.instead`) with its quote and its passphrase at once. Until that time an undecided payment stands on the first page.
- **Where to send money** stands only behind the passphrase, and only when that passphrase belongs to this very address: the salt of its secret follows from the address (`address.ts`). A wallet that somebody else set up says since when it is there and how to put it aside (`greeting.ts`).
- **"Saved" is said only about a wallet that a new process opened again from the disk** (`making.ts`). It is built in a folder beside its place and moved there with `config.json` last (`home.ts`). The power can go at any write. A wallet that leaves goes into `earlier/`. Nothing is deleted.
- **A backup** is a file and a code of 130 random bits. The code is shown once, and nobody types it back. The file counts only once the owner said that it is on another device (`backup.ts`, `backups.ts`). A second copy goes to `/workspace/AgenC/` when there is such a folder: Grok keeps it when it builds a new computer. Bringing a wallet back looks there too.
- **After a restore** of a wallet that had work, orders or services in its backup, the bot takes no work until the owner says that the old computer is off (`restored.ts`). Two computers with one wallet would do the same work twice. The bot keeps its wallet: it is found by its scope, by its name in a backup of an older version, and the owner is asked when several could be it (`making.ts` `botAmong`).
- **Orders the wallet did not know**, from after the backup or from before the computer was replaced, are looked up by the wallet service (`restoredOrders` in its overview). Until that look is done the first page says so, and no page says that there are no orders. `state/restored.json` stays after the owner's yes: it is the only sign that a backup was brought back.
- **A page says only what is known.** "Done" stands over a yes only when it went through. What was refused, what is still on its way and what never arrived have headings of their own (`asks.ts` `headingOf`). While the wallet service does not answer, the first page says why, such as a missing key file, and nothing about limits (`start.ts` `look`). The limits page says why the wallet switched them off by itself.
- **A line somebody began to type is theirs.** No other window and no `--open` takes it away. After ten minutes without a key the line is emptied (`pages.ts` `ENTRY_MS`).
- **The two lines on top are true.** They are read again after every yes and every change, before the next page appears (`bar.ts` `afterChange`).
- **Words**: short sentences for somebody who never used a terminal. The words of the wallet service about a refusal are shown as they are, with the next step beside them. Every page fits 60 by 18, and 46 by 30 on a phone held upright. Text of other people is reduced to plain letters (`text.ts`).

## Windows

A Grok computer has more than one display, and nothing on it says which one the phone shows. `owner --open` opens one window: on the only display, on the one where the owner typed last, or on the one named with `--display :2`. Else it lists them and opens nothing. The display where the owner typed last counts only until the computer starts again. The title says the state, `AgenC 1234 - waiting for you`. The four digits tell one window from another. They stand in the title and in the first line of every page, the bot names them in the chat, and the person compares them in their own view before typing anything. No text claims that the person sees what the bot sees, and the digits allow nothing.

Whether a screen is open is asked of the program in it, never of a window (`windows.ts` `answering`, `BotStatus.screen`): a window can outlive its program and still look as if it listened. When the program ends, a window of its own closes, and a terminal of the person shows a text that says so.

`x11.ts` asks a display for its size, its window manager and its windows over the display's own socket. It reads only.

## Files

| | |
| --- | --- |
| `screen.ts` | the command, one window from its start to its end |
| `greeting.ts`, `setup.ts`, `passphrase.ts`, `restored.ts` | whose wallet it is, make or bring back one, go on after it |
| `start.ts`, `asks.ts`, `limits.ts`, `purse.ts`, `address.ts`, `backup.ts`, `more.ts` | the pages of a wallet that is there |
| `retire.ts` | the end of the bot's paid work: the deposit comes back, then its money when the owner wants it |
| `pages.ts`, `bar.ts`, `keys.ts`, `text.ts` | drawing, the two lines on top, typing, folding |
| `yes.ts`, `secret.ts`, `code.ts` | the passphrase and its secret, the recovery code |
| `talk.ts` | the background part, as the pages use it |
| `home.ts`, `making.ts`, `backups.ts` | the folder, a wallet in the making, backup files. For both kinds of wallets |
| `windows.ts`, `x11.ts` | the window on the right display |
| `module.ts`, `chat.ts`, `keeping.ts`, `gather.ts` | the requests `top_up` and `limits`, and the two tools of the chat with `send`, `stop` and `gather` |

## Tests

The way through the chat, from the first message to money out, is in `src/main/headless/bot/background/chat.test.ts`, backup and restore in `keeping.*.test.ts`. `CHAT_PRINT=1` with `--reporter=verbose` prints the whole conversation, to be read.

`npx vitest run src/main/headless/bot/owner --project files`. A person in `testing/person.ts` types slowly, resizes, closes the window and cuts the power. `testing/room.ts` has displays and windows of its own, `testing/disk.ts` a disk that loses its power between any two writes.

`every-page.test.ts` walks through every page in three sizes and sees that it fits. With `AGENC_PAGES=<file>` it writes all of them into that file, to be read.

`setup.test.ts` needs the genuine wallet service: `vendor/agenc-wallet-service.mjs`, `AGENC_WALLET_SERVICE`, or a built agenc-protocol checkout beside this one. `purse.test.ts`, `instead.test.ts`, `retire.test.ts` and `restored.test.ts` need that checkout for its local chain (docs/bot/builders.md). Without them they are skipped. No test reaches a network or a display of the computer it runs on.
