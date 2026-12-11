"""
Personal Finance Tracker - Flask + SQLite backend

Run the website :  python server.py
See user stats  :  python server.py stats

Every user has their own account. Every expense row stores the user_id of its
owner, and every query filters by the logged-in user, so users can never see
each other's data.
"""
import json
import os
import re
import secrets
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "finance.db")
KEY_PATH = os.path.join(BASE, ".secret_key")

CATS = ["Food", "Transport", "Shopping", "Bills", "Health", "Entertainment", "Education", "Other"]
DEFAULT_BUDGET = 12000
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def load_secret():
    """Secret key signs the login cookie. Created once and reused."""
    if os.environ.get("SECRET_KEY"):
        return os.environ["SECRET_KEY"]
    if not os.path.exists(KEY_PATH):
        with open(KEY_PATH, "w") as f:
            f.write(secrets.token_hex(32))
    with open(KEY_PATH) as f:
        return f.read().strip()


app = Flask(__name__, static_folder=os.path.join(BASE, "public"), static_url_path="")
app.secret_key = load_secret()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=bool(os.environ.get("HTTPS")),  # set HTTPS=1 when deployed with https
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)

# ---------------------------------------------------------------- database
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    email         TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    budget        REAL    NOT NULL DEFAULT 12000,
    backup        TEXT,
    created_at    TEXT    NOT NULL,
    last_login    TEXT
);
CREATE TABLE IF NOT EXISTS expenses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date        TEXT    NOT NULL,
    amount      REAL    NOT NULL,
    category    TEXT    NOT NULL,
    description TEXT    NOT NULL,
    created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_user_date ON expenses(user_id, date);
"""


def db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


def now():
    return datetime.utcnow().isoformat(timespec="seconds")


# ---------------------------------------------------------------- helpers
def err(msg, code=400):
    return jsonify({"error": msg}), code


def current_user():
    uid = session.get("uid")
    if not uid:
        return None
    return db().execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()


def login_required(fn):
    from functools import wraps

    @wraps(fn)
    def wrapper(*a, **kw):
        user = current_user()
        if user is None:
            session.clear()
            return err("Please log in.", 401)
        g.user = user
        return fn(*a, **kw)

    return wrapper


@app.before_request
def csrf_guard():
    # A custom header cannot be sent by another website without CORS approval,
    # so requiring it blocks cross-site (CSRF) requests.
    if request.path.startswith("/api/") and request.method in ("POST", "PUT", "DELETE"):
        if request.headers.get("X-Requested-With") != "pft":
            return err("Bad request.", 400)


@app.after_request
def security_headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


# very small in-memory limiter against password guessing
_fails = {}


def too_many_attempts(key):
    t = time.time()
    _fails[key] = [x for x in _fails.get(key, []) if t - x < 300]
    return len(_fails[key]) >= 5


def note_fail(key):
    _fails.setdefault(key, []).append(time.time())


def expense_out(r):
    return {"id": str(r["id"]), "date": r["date"], "amount": r["amount"],
            "category": r["category"], "description": r["description"]}


def clean_expense(d, allow_future=False):
    """Validate one expense. Returns (record, error_message)."""
    if not isinstance(d, dict):
        return None, "Invalid expense."
    try:
        dt = datetime.strptime(str(d.get("date", "")), "%Y-%m-%d").date()
    except ValueError:
        return None, "Date is invalid."
    if dt > date.today() and not allow_future:
        return None, "Date cannot be in the future."
    amount = d.get("amount")
    if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not (0 < amount <= 10_000_000):
        return None, "Amount must be a number between 0 and 1,00,00,000."
    cat = d.get("category")
    if cat not in CATS:
        return None, "Please choose a valid category."
    desc = str(d.get("description", "")).strip()
    if not (3 <= len(desc) <= 100):
        return None, "Description must be 3 to 100 characters."
    return {"date": dt.isoformat(), "amount": round(float(amount), 2), "category": cat, "description": desc}, None


def snapshot(uid):
    """Keep one 'undo' copy of the user's expenses before a risky change."""
    rows = db().execute(
        "SELECT date, amount, category, description FROM expenses WHERE user_id = ?", (uid,)
    ).fetchall()
    db().execute("UPDATE users SET backup = ? WHERE id = ?", (json.dumps([dict(r) for r in rows]), uid))


def replace_expenses(uid, records):
    db().execute("DELETE FROM expenses WHERE user_id = ?", (uid,))
    db().executemany(
        "INSERT INTO expenses (user_id, date, amount, category, description, created_at) VALUES (?,?,?,?,?,?)",
        [(uid, r["date"], r["amount"], r["category"], r["description"], now()) for r in records],
    )


# ---------------------------------------------------------------- auth API
@app.post("/api/signup")
def signup():
    d = request.get_json(silent=True) or {}
    name = str(d.get("name", "")).strip()
    email = str(d.get("email", "")).strip().lower()
    password = str(d.get("password", ""))
    if not (2 <= len(name) <= 50):
        return err("Name must be 2 to 50 characters.")
    if not EMAIL_RE.match(email) or len(email) > 120:
        return err("Enter a valid email address.")
    if not (8 <= len(password) <= 128):
        return err("Password must be at least 8 characters.")
    try:
        cur = db().execute(
            "INSERT INTO users (name, email, password_hash, budget, created_at, last_login) VALUES (?,?,?,?,?,?)",
            (name, email, generate_password_hash(password), DEFAULT_BUDGET, now(), now()),
        )
        db().commit()
    except sqlite3.IntegrityError:
        return err("An account with this email already exists. Try logging in.", 409)
    session.clear()
    session.permanent = True
    session["uid"] = cur.lastrowid
    return jsonify({"ok": True, "user": {"name": name, "email": email}})


@app.post("/api/login")
def login():
    d = request.get_json(silent=True) or {}
    email = str(d.get("email", "")).strip().lower()
    password = str(d.get("password", ""))
    key = (request.remote_addr or "?") + "|" + email
    if too_many_attempts(key):
        return err("Too many failed attempts. Please wait a few minutes and try again.", 429)
    user = db().execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None or not check_password_hash(user["password_hash"], password):
        note_fail(key)
        return err("Incorrect email or password.", 401)
    _fails.pop(key, None)
    db().execute("UPDATE users SET last_login = ? WHERE id = ?", (now(), user["id"]))
    db().commit()
    session.clear()
    session.permanent = True
    session["uid"] = user["id"]
    return jsonify({"ok": True, "user": {"name": user["name"], "email": user["email"]}})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/me")
def me():
    user = current_user()
    if user is None:
        return err("Not logged in.", 401)
    return jsonify({"user": {"name": user["name"], "email": user["email"]}})


# ---------------------------------------------------------------- data API
@app.get("/api/data")
@login_required
def all_data():
    u = g.user
    rows = db().execute(
        "SELECT * FROM expenses WHERE user_id = ? ORDER BY date DESC, id DESC", (u["id"],)
    ).fetchall()
    return jsonify({
        "user": {"name": u["name"], "email": u["email"]},
        "budget": u["budget"],
        "hasBackup": bool(u["backup"]),
        "expenses": [expense_out(r) for r in rows],
    })


@app.post("/api/expenses")
@login_required
def add_expense():
    rec, e = clean_expense(request.get_json(silent=True))
    if e:
        return err(e)
    snapshot(g.user["id"])
    cur = db().execute(
        "INSERT INTO expenses (user_id, date, amount, category, description, created_at) VALUES (?,?,?,?,?,?)",
        (g.user["id"], rec["date"], rec["amount"], rec["category"], rec["description"], now()),
    )
    db().commit()
    return jsonify({"id": str(cur.lastrowid), **rec}), 201


@app.put("/api/expenses/<int:eid>")
@login_required
def edit_expense(eid):
    rec, e = clean_expense(request.get_json(silent=True))
    if e:
        return err(e)
    snapshot(g.user["id"])
    cur = db().execute(
        "UPDATE expenses SET date=?, amount=?, category=?, description=? WHERE id=? AND user_id=?",
        (rec["date"], rec["amount"], rec["category"], rec["description"], eid, g.user["id"]),
    )
    db().commit()
    if cur.rowcount == 0:
        return err("Expense not found.", 404)
    return jsonify({"id": str(eid), **rec})


@app.delete("/api/expenses/<int:eid>")
@login_required
def delete_expense(eid):
    snapshot(g.user["id"])
    cur = db().execute("DELETE FROM expenses WHERE id=? AND user_id=?", (eid, g.user["id"]))
    db().commit()
    if cur.rowcount == 0:
        return err("Expense not found.", 404)
    return jsonify({"ok": True})


@app.put("/api/budget")
@login_required
def set_budget():
    d = request.get_json(silent=True) or {}
    v = d.get("budget")
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not (0 < v <= 100_000_000):
        return err("Enter a valid budget greater than 0.")
    db().execute("UPDATE users SET budget = ? WHERE id = ?", (float(v), g.user["id"]))
    db().commit()
    return jsonify({"budget": float(v)})


@app.post("/api/restore")
@login_required
def restore_backup_file():
    d = request.get_json(silent=True) or {}
    items = d.get("expenses")
    if not isinstance(items, list) or len(items) > 5000:
        return err("Invalid backup file.")
    records = []
    for it in items:
        rec, e = clean_expense(it, allow_future=True)
        if e:
            return err("Invalid backup file. Nothing was changed.")
        records.append(rec)
    snapshot(g.user["id"])
    replace_expenses(g.user["id"], records)
    b = d.get("budget")
    if isinstance(b, (int, float)) and not isinstance(b, bool) and 0 < b <= 100_000_000:
        db().execute("UPDATE users SET budget = ? WHERE id = ?", (float(b), g.user["id"]))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/restore-previous")
@login_required
def restore_previous():
    if not g.user["backup"]:
        return err("There is no previous version to restore.", 404)
    records = json.loads(g.user["backup"])
    replace_expenses(g.user["id"], records)
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/clear")
@login_required
def clear_all():
    snapshot(g.user["id"])
    db().execute("DELETE FROM expenses WHERE user_id = ?", (g.user["id"],))
    db().commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------- pages
@app.get("/")
def home():
    return send_from_directory(app.static_folder, "index.html")


# ---------------------------------------------------------------- admin CLI
def print_stats():
    init_db()
    conn = sqlite3.connect(DB_PATH)
    week_ago = (datetime.utcnow() - timedelta(days=7)).isoformat(timespec="seconds")
    users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    new7 = conn.execute("SELECT COUNT(*) FROM users WHERE created_at >= ?", (week_ago,)).fetchone()[0]
    active7 = conn.execute("SELECT COUNT(*) FROM users WHERE last_login >= ?", (week_ago,)).fetchone()[0]
    exp_n, exp_sum = conn.execute("SELECT COUNT(*), COALESCE(SUM(amount),0) FROM expenses").fetchone()
    print("=" * 64)
    print(f" Total users          : {users}")
    print(f" New in last 7 days   : {new7}")
    print(f" Active in last 7 days: {active7}")
    print(f" Total expenses saved : {exp_n}  (Rs {exp_sum:,.2f})")
    print("=" * 64)
    rows = conn.execute(
        """SELECT u.name, u.email, u.created_at, u.last_login,
                  COUNT(e.id), COALESCE(SUM(e.amount), 0)
           FROM users u LEFT JOIN expenses e ON e.user_id = u.id
           GROUP BY u.id ORDER BY u.created_at"""
    ).fetchall()
    print(f"{'Name':<18}{'Email':<28}{'Joined':<12}{'Last login':<12}{'Exp':>5}{'Total (Rs)':>14}")
    for n, em, cr, ll, c, s in rows:
        print(f"{n[:17]:<18}{em[:27]:<28}{cr[:10]:<12}{(ll or '-')[:10]:<12}{c:>5}{s:>14,.2f}")
    conn.close()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "stats":
        print_stats()
    else:
        init_db()
        print("Open http://127.0.0.1:5000 in your browser")
        app.run(host="127.0.0.1", port=5000, debug=False)
else:
    init_db()
