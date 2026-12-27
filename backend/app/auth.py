"""Accounts: scrypt password hashes and random session tokens (only a hash of each token is stored)."""
import hashlib
import hmac
import secrets
import sqlite3
import threading
import time
from collections import defaultdict, deque
from datetime import date

from fastapi import Request

from . import config, db
from .errors import ApiError

COOKIE = "session"
_attempts = defaultdict(deque)
_known = set()              # (address, email) pairs with a correct login since the server started
_lock = threading.Lock()
N, R, P = 2 ** 14, 8, 1


def hash_password(password):
    salt = secrets.token_bytes(16)
    return salt.hex() + ":" + hashlib.scrypt(password.encode(), salt=salt, n=N, r=R, p=P).hex()


def check_password(password, stored):
    salt, digest = stored.split(":")
    got = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=N, r=R, p=P).hex()
    return hmac.compare_digest(got, digest)


# Checked when the email is unknown, so the reply takes the same time either way.
_DUMMY = hash_password(secrets.token_hex(8))


def limit(key, most=10, window=300):
    with _lock:
        now = time.monotonic()
        if len(_attempts) > 5000:
            for old in [k for k, v in _attempts.items() if not v or now - v[-1] > 900]:
                del _attempts[old]
        seen = _attempts[key]
        while seen and now - seen[0] > window:
            seen.popleft()
        if len(seen) >= most:
            raise ApiError(429, "TOO_MANY_ATTEMPTS", "Too many attempts. Wait five minutes, then try again.")
        seen.append(now)


def forgive(key):
    """Take back one attempt, for example after a correct password."""
    with _lock:
        if _attempts.get(key):
            _attempts[key].pop()


def age_upper_bound(user):
    return date.today().year - user["birth_year"]


def is_minor(user):
    """Only the birth year is stored, so a person who may still be 17 counts as a minor."""
    return age_upper_bound(user) <= 18


def register(email, password, name, birth_year, guardian_email, guardian_consent, client):
    limit(f"register:{client}", most=20)
    email = email.strip().lower()
    age = date.today().year - birth_year
    if age <= config.MIN_AGE:       # may still be 12
        raise ApiError(403, "AGE_NOT_SUPPORTED",
                       "This version cannot accept athletes who are, or may be, under 13. It has no verified parental consent.")
    if age <= 18 and not (guardian_email and guardian_consent):
        raise ApiError(400, "GUARDIAN_REQUIRED",
                       "Athletes under 18 need a parent or guardian: send guardian_email and guardian_consent=true.")
    if db.one("SELECT id FROM users WHERE email=?", email):
        raise ApiError(409, "EMAIL_IN_USE", "An account with this email exists. Log in instead.")
    user_id = db.new_id()
    try:
        db.insert("users", id=user_id, email=email, password=hash_password(password), name=name.strip(),
                  birth_year=birth_year, guardian_email=guardian_email, created=db.now())
    except sqlite3.IntegrityError as e:             # two requests at the same moment
        raise ApiError(409, "EMAIL_IN_USE", "An account with this email exists. Log in instead.") from e
    return db.one("SELECT * FROM users WHERE id=?", user_id)


def login(email, password, client):
    email = email.strip().lower()
    # Only wrong passwords count: each attempt is counted first and taken back when the password is correct.
    keys = {f"login:{client}": (50, 300), f"login:{client}:{email}": (10, 300)}
    if (client, email) not in _known:
        # Guesses from many addresses. An address where this athlete logged in before is not affected, so that a stranger
        # cannot lock the athlete out there.
        keys[f"account:{email}"] = (30, 900)
    for key, (most, window) in keys.items():
        limit(key, most, window)
    user = db.one("SELECT * FROM users WHERE email=?", email)
    ok = check_password(password, user["password"] if user else _DUMMY)
    if not user or not ok:
        raise ApiError(401, "BAD_LOGIN", "The email or password is not correct.")
    for key in keys:
        forgive(key)
    with _lock:
        if len(_known) > 5000:
            _known.clear()
        _known.add((client, email))
    return user


def change_password(user, current, new, client):
    """Every session ends, also a stolen one. The caller starts a new session for this device."""
    limit(f"password:{user['id']}")
    if not check_password(current, user["password"]):
        raise ApiError(403, "BAD_PASSWORD", "The current password is not correct.")
    forgive(f"password:{user['id']}")
    db.update("users", user["id"], password=hash_password(new))
    db.run("DELETE FROM sessions WHERE user_id=?", user["id"])
    with _lock:
        _known.clear()
        _known.add((client, user["email"]))


def new_session(user_id):
    token = secrets.token_urlsafe(32)
    db.insert("sessions", token_hash=_digest(token), user_id=user_id, expires=db.now() + config.SESSION_DAYS * 86400)
    return token


def _digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _token(request: Request):
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return request.cookies.get(COOKIE)


def end_session(request: Request):
    token = _token(request)
    if token:
        db.run("DELETE FROM sessions WHERE token_hash=?", _digest(token))


def current_user(request: Request):
    """FastAPI dependency: the logged-in user, from a bearer token (apps) or the cookie (website)."""
    token = _token(request)
    user = token and db.one("SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?",
                            _digest(token), db.now())
    if not user:
        raise ApiError(401, "NOT_LOGGED_IN", "Log in first.")
    return user


def public(user):
    return {"id": user["id"], "email": user["email"], "name": user["name"], "plan": user["plan"], "is_minor": is_minor(user)}
