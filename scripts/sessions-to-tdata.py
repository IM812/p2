"""
Turns the JSON from export-sessions.ts into per-account backups:
  <out>/<account>/tdata/          — folder for Telegram Desktop (Portable: put next to Telegram.exe)
  <out>/<account>/<account>.session — Telethon SQLite session
  <out>/<account>/session.txt     — Telethon and GramJS string sessions

Default mode is offline: the backups reuse the worker's current authorization and the script never talks to Telegram,
so the live sessions are not at risk. Losing the worker's key (account logged out) also invalidates these copies.

--new creates a separate, independent authorization per account (QR login from the existing one). Run it only on the
worker's own server with the worker stopped (`systemctl stop telegram-worker`): using one key from two places at once
can make Telegram revoke it.

Requires Python 3.11 (opentele does not run on 3.13):  pip install opentele telethon PyQt5
  python scripts/sessions-to-tdata.py sessions-backup.json backup-out [--new]
"""
import asyncio
import json
import re
import sys
from pathlib import Path

from opentele.api import API, CreateNewSession, UseCurrentSession
from opentele.td import TDesktop
from opentele.tl import TelegramClient
from telethon.crypto import AuthKey
from telethon.sessions import SQLiteSession, StringSession


def safe_name(account: dict) -> str:
    base = account.get("username") or account.get("name") or account["id"][:8]
    phone = re.sub(r"\D", "", account.get("phone") or "")
    name = f"{base}_{phone}" if phone else base
    return re.sub(r"[^\w\-]+", "_", name, flags=re.UNICODE).strip("_") or account["id"][:8]


def fill_session(session, account: dict):
    session.set_dc(account["dcId"], account["server"], account["port"])
    session.auth_key = AuthKey(bytes.fromhex(account["authKeyHex"]))


async def backup_account(account: dict, out_dir: Path, new_session: bool):
    folder = out_dir / safe_name(account)
    folder.mkdir(parents=True, exist_ok=True)

    sqlite = SQLiteSession(str(folder / safe_name(account)))
    fill_session(sqlite, account)
    sqlite.save()
    sqlite.close()

    string = StringSession()
    fill_session(string, account)
    (folder / "session.txt").write_text(
        f"Telethon: {string.save()}\nGramJS: {account['gramjsSession']}\n", encoding="utf-8"
    )

    client = TelegramClient(StringSession(string.save()), api=API.TelegramDesktop)
    if account.get("telegramId"):
        client.UserId = int(account["telegramId"])
    if new_session:
        await client.connect()
        tdesk = await TDesktop.FromTelethon(client, flag=CreateNewSession, api=API.TelegramDesktop)
        await client.disconnect()
    else:
        if not account.get("telegramId"):
            raise RuntimeError("нет telegram_id в базе, офлайн tdata собрать нельзя")
        tdesk = await TDesktop.FromTelethon(client, flag=UseCurrentSession, api=API.TelegramDesktop)
    tdesk.SaveTData(str(folder / "tdata"))


async def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out_dir = Path(sys.argv[2])
    new_session = "--new" in sys.argv[3:]
    ok = 0
    for account in data["accounts"]:
        label = account.get("name") or account["id"]
        try:
            await backup_account(account, out_dir, new_session)
            ok += 1
            print(f"OK  {label}")
        except Exception as err:  # one broken account must not stop the rest
            print(f"ERR {label}: {type(err).__name__}: {err}")
    print(f"Готово: {ok} из {len(data['accounts'])} → {out_dir}")


asyncio.run(main())
