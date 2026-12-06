#!/usr/bin/python3 -I
"""A stand-in Secret Service (org.freedesktop.secrets) for tests. It holds only the items it is given
on the command line (JSON file), answers like gnome-keyring does for go-keyring, and logs every call
to the file named by STANDIN_SS_LOG. Usage: secret-service.py items.json  (inside a private D-Bus session)."""
import json, os, sys
import dbus, dbus.service
import dbus.mainloop.glib
from gi.repository import GLib

LOG = os.environ.get("STANDIN_SS_LOG")
def log(*a):
    if LOG:
        with open(LOG, "a") as f: f.write(" ".join(str(x) for x in a) + "\n")

dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
name = dbus.service.BusName("org.freedesktop.secrets", bus)
items = json.load(open(sys.argv[1]))  # [{"attributes": {...}, "secret": "..."}]
COL = "/org/freedesktop/secrets/collection/login"
ALIAS = "/org/freedesktop/secrets/aliases/default"
def item_path(i): return COL + "/" + str(i + 1)
def match(attrs): return [item_path(i) for i, it in enumerate(items) if all(it["attributes"].get(str(k)) == str(v) for k, v in attrs.items())]
PROPS = "org.freedesktop.DBus.Properties"
# The dh-ietf1024-sha256-aes128-cbc-pkcs7 session some clients (Codex's keyring crate) insist on.
SESSION = {"key": None}
KEYS = {}
COUNT = [0]
P = int("FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7EDEE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381FFFFFFFFFFFFFFFF", 16)
def dh_open(client_pub):
    import os as _os
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives import hashes
    priv = int.from_bytes(_os.urandom(64), "big") % (P - 2) + 1
    pub = pow(2, priv, P)
    shared = pow(int.from_bytes(client_pub, "big"), priv, P).to_bytes(128, "big")
    COUNT[0] += 1
    path = "/org/freedesktop/secrets/session/s%d" % COUNT[0]
    KEYS[path] = HKDF(algorithm=hashes.SHA256(), length=16, salt=None, info=b"").derive(shared)
    SESSION["key"] = KEYS[path]
    return pub.to_bytes(128, "big"), path
def enc(value, session=None):
    import os as _os
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives import padding
    iv = _os.urandom(16); pad = padding.PKCS7(128).padder(); data = pad.update(value) + pad.finalize()
    e = Cipher(algorithms.AES(KEYS.get(str(session), SESSION["key"])), modes.CBC(iv)).encryptor()
    return iv, e.update(data) + e.finalize()
def dec(iv, blob, session=None):
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives import padding
    d = Cipher(algorithms.AES(KEYS.get(str(session), SESSION["key"])), modes.CBC(bytes(iv))).decryptor(); raw = d.update(bytes(blob)) + d.finalize()
    u = padding.PKCS7(128).unpadder(); return u.update(raw) + u.finalize()

class Item(dbus.service.Object):
    def __init__(self, i): self.i = i; dbus.service.Object.__init__(self, bus, item_path(i))
    @dbus.service.method("org.freedesktop.Secret.Item", in_signature="(oayays)", out_signature="")
    def SetSecret(self, secret):
        value = (dec(secret[1], secret[2], secret[0]) if SESSION["key"] else bytes(secret[2])).decode()
        log("SetSecret", self.i)
        items[self.i]["secret"] = value
        save_items()
    @dbus.service.method("org.freedesktop.Secret.Item", in_signature="", out_signature="o")
    def Delete(self):
        log("Delete", self.i)
        return dbus.ObjectPath("/")
    @dbus.service.method("org.freedesktop.Secret.Item", in_signature="o", out_signature="(oayays)")
    def GetSecret(self, session):
        log("GetSecret", self.i, session)
        iv, blob = enc(items[self.i]["secret"].encode(), session) if SESSION["key"] else (b"", items[self.i]["secret"].encode())
        return (session, dbus.Array(list(iv), signature="y"), dbus.Array(list(blob), signature="y"), "text/plain")
    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, iface, prop):
        return {"Locked": dbus.Boolean(False), "Attributes": dbus.Dictionary(items[self.i]["attributes"], signature="ss"), "Label": "stand-in"}[prop]
    @dbus.service.method(PROPS, in_signature="s", out_signature="a{sv}")
    def GetAll(self, iface): return {"Locked": dbus.Boolean(False), "Attributes": dbus.Dictionary(items[self.i]["attributes"], signature="ss"), "Label": "stand-in"}

made = {}
def save_items():  # noqa
    json.dump(items, open(sys.argv[1], "w"))

class Collection(dbus.service.Object):
    @dbus.service.method("org.freedesktop.Secret.Collection", in_signature="a{sv}(oayays)b", out_signature="oo")
    def CreateItem(self, props, secret, replace):
        attrs = {str(k): str(v) for k, v in dict(props.get("org.freedesktop.Secret.Item.Attributes", {})).items()}
        value = (dec(secret[1], secret[2], secret[0]) if SESSION["key"] else bytes(secret[2])).decode()
        log("CreateItem", json.dumps(attrs, sort_keys=True), "replace" if replace else "new")
        hit = [i for i, it in enumerate(items) if it["attributes"] == attrs]
        if hit: items[hit[0]]["secret"] = value; i = hit[0]
        else:
            items.append({"attributes": attrs, "secret": value}); i = len(items) - 1; Item(i)
        save_items()
        return (dbus.ObjectPath(item_path(i)), dbus.ObjectPath("/"))
    @dbus.service.method("org.freedesktop.Secret.Collection", in_signature="a{ss}", out_signature="ao")
    def SearchItems(self, attrs):
        log("SearchItems", json.dumps(dict(attrs), sort_keys=True))
        return dbus.Array([dbus.ObjectPath(p) for p in match(attrs)], signature="o")
    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, iface, prop):
        return {"Locked": dbus.Boolean(False), "Label": "login", "Items": dbus.Array([dbus.ObjectPath(item_path(i)) for i in range(len(items))], signature="o")}[prop]
    @dbus.service.method(PROPS, in_signature="s", out_signature="a{sv}")
    def GetAll(self, iface): return {"Locked": dbus.Boolean(False), "Label": "login"}

class Service(dbus.service.Object):
    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="sv", out_signature="vo")
    def OpenSession(self, algorithm, inp):
        log("OpenSession", algorithm)
        if str(algorithm).startswith("dh-"):
            pub, path = dh_open(bytes(inp))
            return (dbus.Array(list(pub), signature="y", variant_level=1), dbus.ObjectPath(path))
        return (dbus.String("", variant_level=1), dbus.ObjectPath("/org/freedesktop/secrets/session/s1"))
    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="a{ss}", out_signature="aoao")
    def SearchItems(self, attrs):
        log("SearchItems(service)", json.dumps(dict(attrs), sort_keys=True))
        return (dbus.Array([dbus.ObjectPath(p) for p in match(attrs)], signature="o"), dbus.Array([], signature="o"))
    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="ao", out_signature="aoo")
    def Unlock(self, objs):
        log("Unlock", [str(o) for o in objs])
        return (dbus.Array(objs, signature="o"), dbus.ObjectPath("/"))
    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="s", out_signature="o")
    def ReadAlias(self, alias): log("ReadAlias", alias); return dbus.ObjectPath(ALIAS if alias == "default" else "/")
    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="aoo", out_signature="a{o(oayays)}")
    def GetSecrets(self, objs, session):
        log("GetSecrets", [str(o) for o in objs])
        out = {}
        for o in objs:
            i = int(str(o).rsplit("/", 1)[1]) - 1
            iv, blob = enc(items[i]["secret"].encode(), session) if SESSION["key"] else (b"", items[i]["secret"].encode())
            out[dbus.ObjectPath(o)] = (session, dbus.Array(list(iv), signature="y"), dbus.Array(list(blob), signature="y"), "text/plain")
        return out
    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, iface, prop): return dbus.Array([dbus.ObjectPath(COL)], signature="o")
    @dbus.service.method(PROPS, in_signature="s", out_signature="a{sv}")
    def GetAll(self, iface): return {"Collections": dbus.Array([dbus.ObjectPath(COL)], signature="o")}

Service(bus, "/org/freedesktop/secrets")
Collection(bus, COL); Collection(bus, ALIAS)
for i in range(len(items)): Item(i)
print("ready", flush=True)
GLib.MainLoop().run()
