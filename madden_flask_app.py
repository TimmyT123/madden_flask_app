# madden_flask_app_v9_13.py
# Version: 9.13
# WURD Champions: use a permanent name archive, preserve IDs for title counts.
# AP: owner credential stays private; accept scoped temporary codes, reject stale saves, preserve AP tracking.
# WURD Champions: add Madden 27 history and all-era totals; feature the latest available champion.
# Anthem: gate homepage player by the live export, before historical navigation overrides.
# Added shared practice feedback registration.
# Schedule: display proposal, confirmation and broadcast team attribution.
# Flyer: validate live team IDs and records; restore home/away from weekly schedule.
# Modified sections: Corrected default and hardcoded fallback league IDs to active WURD league 1886931.

from flask import Flask, request, jsonify, url_for, redirect, make_response
from flask import send_from_directory

from datetime import datetime
import os
import json
import hmac
import sqlite3
import secrets
from contextlib import closing
import requests
from threading import Timer
from hashlib import sha256
from threading import Lock
from time import time
import re

from config import UPLOAD_FOLDER

import services.webhook_helpers as webhook_helpers
from services.power_rankings import build_power_rankings

from parsers.schedule_parser import parse_schedule_data
from parsers.rosters_parser import parse_rosters_data, rebuild_parsed_rosters
from parsers.league_parser import parse_league_info_data
from parsers.passing_parser import parse_passing_stats
from parsers.standings_parser import parse_standings_data
from parsers.defense_parser import parse_defense_stats
from parsers.enrich_helpers import enrich_with_pos_jersey

from services.webhook_helpers import _atomic_write_json

from flask import render_template
from urllib.parse import urlparse, parse_qs

from collections import Counter, defaultdict

from pathlib import Path

import csv
from html import escape

try:
    import fcntl
except ImportError:
    fcntl = None

from pathlib import Path
import tempfile

from dotenv import load_dotenv
load_dotenv(dotenv_path=Path(__file__).with_name(".env"), override=True)

from services.webhook_service import process_webhook_data


print("🚀 Running Madden Flask App!")

DISCORD_HIGHLIGHT_WEBHOOK_URL = os.getenv("DISCORD_HIGHLIGHT_WEBHOOK_URL")
DISCORD_RECAP_WEBHOOK_URL = os.getenv("DISCORD_RECAP_WEBHOOK_URL")

WURD_RECRUIT_DISCORD_INVITE = os.getenv("WURD_RECRUIT_DISCORD_INVITE", "")

# Shared source of truth for Discord-owned teams.
# time_madden_old.py refreshes this file from current Discord nicknames.
WURD24_USERS_FILE = Path(
    os.getenv(
        "WURD24_USERS_FILE",
        "/home/pi/projects/time_madden_old/wurd24users.csv"
    )
).expanduser()

# Private Call of Duty knife-throw practice page. Set this in .env.
KNIFE_PRACTICE_PIN = os.getenv("KNIFE_PRACTICE_PIN", "").strip()
KNIFE_PRACTICE_COOKIE = "wurd_knife_practice_access"

app = Flask(__name__)
app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER
os.makedirs(UPLOAD_FOLDER, exist_ok=True)

DEFAULT_LEAGUE_ID = "1886931"
DEFAULT_SEASON = "season_0"
DEFAULT_WEEK = "week_1"

# --- Madden 27 live team-number wheel ---------------------------------------
# The Discord drawing bot and this Flask app must point at the SAME JSON file.
# If they run from different folders, set TEAM_ORDER_STATE_FILE to the same
# absolute path in both .env and .env.teamdraw.
TEAM_ORDER_STATE_FILE = Path(
    os.getenv(
        "TEAM_ORDER_STATE_FILE",
        str(Path(__file__).with_name("team_order_state.json")),
    )
).expanduser()
TEAM_DRAW_TOTAL_NUMBERS = 32


def normalize_period(value, default="week_1"):
    if value is None:
        return default

    value = str(value).strip().lower()

    if value.startswith("pre_") or value.startswith("week_"):
        return value

    # Optional shortcuts:
    # ?week=pre4 or ?week=pre-4
    if value.startswith("pre"):
        num = re.sub(r"\D", "", value)
        return f"pre_{num}" if num else default

    # Plain number means regular season week
    return f"week_{value}"

def rehydrate_latest_state():
    latest_path = os.path.join(app.config["UPLOAD_FOLDER"], "_latest.json")

    if not os.path.exists(latest_path):
        print("⚠️ No _latest.json found on startup.")
        return

    try:
        with open(latest_path, "r", encoding="utf-8") as f:
            saved = json.load(f)

        league = saved.get("league")
        season = saved.get("season")
        week   = saved.get("week")

        if not all([league, season, week]):
            print("⚠️ _latest.json incomplete.")
            return

        league_data["latest_league"] = league
        league_data["latest_season"] = season
        league_data["latest_week"]   = week

        print(f"✅ Rehydrated latest state → {league} {season} {week}")

    except Exception as e:
        print(f"❌ Failed to rehydrate state: {e}")

def validate_rosters_on_boot():
    league = league_data.get("latest_league")
    if not league:
        return

    path = os.path.join(
        app.config["UPLOAD_FOLDER"],
        league,
        "season_global",
        "week_global",
        "parsed_rosters.json"
    )

    if not os.path.exists(path):
        print("⚠️ No parsed_rosters.json found on boot.")
        return

    try:
        with open(path, "r", encoding="utf-8") as f:
            players = json.load(f)

        if not isinstance(players, list):
            raise ValueError("Roster file not list")

        team_ids = {str(p.get("teamId")) for p in players if p.get("teamId")}
        print(f"✅ Boot roster validation OK → players={len(players)}, teams={len(team_ids)}")

    except Exception as e:
        print(f"🚨 Roster corrupted on boot: {e}")


league_data = {}
rehydrate_latest_state()
validate_rosters_on_boot()


batch_written = {
    "league": False,
    "stats": False,
    "roster": False
}


POST_ROUND_TO_WEEK = {
    1: 19,  # Wild Card
    2: 20,  # Divisional
    3: 21,  # Conference Championship
    4: 22,  # Super Bowl (some leagues may use 4 here)
}

PLAYOFF_ADVANCE_HIDDEN_WEEKS = {19, 20, 21, 22, 23}

# --- Roster debounce state ---
_roster_pending: dict[str, list] = {}   # {league_id: [ {data, raw, len} , ... ]}
_roster_timers: dict[str, Timer] = {}   # {league_id: Timer}
_roster_state: dict[str, dict] = {}     # {league_id: {"last_hash": str, "last_len": int}}
_roster_lock = Lock()


# --- AP Users storage (admin-editable) ---------------------------------------
# Owner credential is never shared with Discord or stored by the AP web UI.
# Fail closed rather than accepting the old insecure default.
ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "")
AP_ACCESS_DB = Path(os.getenv(
    "WURD_AP_ACCESS_DB", "/home/pi/projects/time_madden_old/data/ap_access.sqlite3"
)).expanduser().resolve()
AP_ACCESS_ROLE_FRESH_SECONDS = 120  # Must match the bot's role lease.
AP_CODE_RE = re.compile(r"ap_[A-Za-z0-9_-]{43}")

AP_USERS_PATH = Path("/home/pi/projects/time_madden_old/ap_users.json")
trigger_path = AP_USERS_PATH.parent / "_ap_trigger.json"
AP_USERS_LOCK = AP_USERS_PATH.with_suffix(".lock")

UID_RE = re.compile(r"^\d{16,22}$")  # Discord snowflakes are 17–19 digits typically

def _uid_str(v) -> str:
    return str(v).strip()

def _validate_uid(uid: str):
    if not UID_RE.match(uid):
        raise ValueError("user_id must be a numeric string (16–22 digits)")

def _ap_lock_call(fn, *args, **kwargs):
    if fcntl is None:
        return fn(*args, **kwargs)
    AP_USERS_LOCK.parent.mkdir(parents=True, exist_ok=True)
    with open(AP_USERS_LOCK, "w") as lockf:
        fcntl.flock(lockf, fcntl.LOCK_EX)
        try:
            return fn(*args, **kwargs)
        finally:
            fcntl.flock(lockf, fcntl.LOCK_UN)

def _ap_read_all():
    if not AP_USERS_PATH.exists():
        return []
    with open(AP_USERS_PATH, "r", encoding="utf-8") as f:
        rows = json.load(f) or []
    out = []
    for r in rows:
        if isinstance(r, dict) and "user_id" in r:
            r = dict(r)
            r["user_id"] = _uid_str(r["user_id"])
            if "start" not in r:
                r["start"] = ""   # keep explicit blank for downstream logic
        out.append(r)
    return out

def _ap_write_all(rows: list[dict]):
    # atomic write to avoid partial/corrupted JSON
    AP_USERS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(AP_USERS_PATH.parent), prefix=".ap_users.", text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as w:
            json.dump(rows, w, ensure_ascii=False, indent=2)
            w.flush(); os.fsync(w.fileno())
        os.replace(tmp, AP_USERS_PATH)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass

def _ap_upsert(entry: dict):
    for k in ("user_id", "display", "reason", "until", "notes"):
        if k not in entry:
            raise ValueError(f"Missing field: {k}")

    # coerce & validate
    entry = dict(entry)
    entry["user_id"] = _uid_str(entry["user_id"])
    _validate_uid(entry["user_id"])

    # required
    datetime.strptime(entry["until"], "%Y-%m-%d")

    # optional: start
    start_s = (entry.get("start") or "").strip()
    if start_s:
        datetime.strptime(start_s, "%Y-%m-%d")
    else:
        # keep explicit blank so other services can 'treat missing as today'
        entry["start"] = ""

    def _inner():
        rows = _ap_read_all()
        for i, r in enumerate(rows):
            if _uid_str(r.get("user_id")) == entry["user_id"]:
                rows[i] = {**r, **entry}
                _ap_write_all(rows)
                return rows[i]
        rows.append(entry)
        _ap_write_all(rows)
        return entry

    return _ap_lock_call(_inner)


def _ap_update_fields(user_id: str, **fields):
    if "until" in fields and fields["until"]:
        datetime.strptime(fields["until"], "%Y-%m-%d")
    if "start" in fields and (fields["start"] or "").strip():
        datetime.strptime(fields["start"].strip(), "%Y-%m-%d")

    user_id = _uid_str(user_id)
    _validate_uid(user_id)

    def _inner():
        rows = _ap_read_all()
        for i, r in enumerate(rows):
            if _uid_str(r.get("user_id")) == user_id:
                r = {**r, **fields}
                # ensure all requireds remain, and keep start present (may be "")
                for k in ("user_id", "display", "reason", "until", "notes"):
                    if k not in r:
                        raise ValueError(f"Missing field after update: {k}")
                r["user_id"] = _uid_str(r["user_id"])
                _validate_uid(r["user_id"])
                datetime.strptime(r["until"], "%Y-%m-%d")
                if "start" not in r:
                    r["start"] = r.get("start", "")
                rows[i] = r
                _ap_write_all(rows)
                return r
        return None

    return _ap_lock_call(_inner)


def _ap_remove(user_id: str) -> bool:
    user_id = _uid_str(user_id)
    _validate_uid(user_id)

    def _inner():
        rows = _ap_read_all()
        new_rows = [r for r in rows if _uid_str(r.get("user_id")) != user_id]
        if len(new_rows) != len(rows):
            _ap_write_all(new_rows)
            return True
        return False

    return _ap_lock_call(_inner)

def _admin_ok(*, allow_ap_code: bool = False) -> bool:
    """Owner token or a current, AP-only temporary bearer code.

    Only AP list/batch endpoints accept temporary codes. The bot is the
    only writer to the private SQLite DB; stale role verification fails closed.
    """
    supplied = request.headers.get("X-Admin-Token", "")
    if not supplied or len(supplied) > 1024:
        return False
    if ADMIN_TOKEN and ADMIN_TOKEN != "change-me" and hmac.compare_digest(
        supplied.encode("utf-8"), ADMIN_TOKEN.encode("utf-8")
    ):
        return True
    if not allow_ap_code or not AP_CODE_RE.fullmatch(supplied):
        return False
    digest = sha256(supplied.encode("ascii")).hexdigest()
    now = int(time())
    try:
        # Read-only mode: do not create a file if the bot has never issued a code.
        uri = AP_ACCESS_DB.as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=2)) as conn:
            row = conn.execute(
                "SELECT user_id FROM ap_access_codes WHERE token_hash = ? "
                "AND expires_at > ? AND verified_at >= ? AND verified_at <= ?",
                (digest, now, now - AP_ACCESS_ROLE_FRESH_SECONDS, now),
            ).fetchone()
        return row is not None
    except (sqlite3.Error, OSError, ValueError):
        return False


@app.after_request
def _ap_no_cache(response):
    if request.path == "/admin/ap-users" or request.path.startswith("/admin/ap-users/"):
        response.headers["Cache-Control"] = "no-store, private"
        response.headers["Referrer-Policy"] = "no-referrer"
    return response


def _ap_list_revision(rows: list[dict]) -> str:
    # Exclude bot-maintained tracking metadata from the edit revision; the
    # latest metadata is preserved during Save All under the data lock.
    fields = ("user_id", "display", "reason", "start", "until", "notes")
    editable = [{k: str(row.get(k, "") or "") for k in fields} for row in rows]
    payload = json.dumps(editable, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return '"' + sha256(payload.encode("utf-8")).hexdigest() + '"'


# --- AP Users Admin UI (browser) ---------------------------------------------
@app.get("/admin/ap-users/ui")
def ap_users_ui():
    # simple Jinja render of a static HTML page
    return render_template("ap_users_admin.html")

# --- AP Users Admin JSON API -----------------------------------------------
from flask import abort

@app.get("/admin/ap-users")
def ap_users_list():
    if not _admin_ok(allow_ap_code=True):
        abort(401)
    rows = _ap_lock_call(_ap_read_all)
    response = jsonify(rows)
    response.headers["ETag"] = _ap_list_revision(rows)
    return response


def _normalize_ap_batch_row(raw: dict) -> dict:
    """Validate and normalize one AP row for the Save All endpoint."""
    if not isinstance(raw, dict):
        raise ValueError("Each AP entry must be an object")

    row = {
        "user_id": _uid_str(raw.get("user_id", "")),
        "display": str(raw.get("display", "")).strip(),
        "reason": str(raw.get("reason", "")).strip(),
        "start": str(raw.get("start", "")).strip(),
        "until": str(raw.get("until", "")).strip(),
        "notes": str(raw.get("notes", "")).strip(),
    }

    _validate_uid(row["user_id"])

    if not row["display"]:
        raise ValueError(f"Display is required for {row['user_id']}")
    if not row["reason"]:
        raise ValueError(f"Reason is required for {row['user_id']}")
    if not row["until"]:
        raise ValueError(f"Until date is required for {row['user_id']}")

    until_date = datetime.strptime(row["until"], "%Y-%m-%d").date()

    # Old entries may not have a recorded start date. Preserve that blank
    # rather than inventing a historical date. New entries receive today in UI.
    if row["start"]:
        start_date = datetime.strptime(row["start"], "%Y-%m-%d").date()
        if start_date > until_date:
            raise ValueError(
                f"Start date cannot be after until date for {row['user_id']}"
            )

    return row


@app.put("/admin/ap-users/batch")
def ap_users_save_all():
    """
    Replace the complete AP list atomically, then notify Discord exactly once.
    The admin page stages edits/deletions locally until this endpoint is called.
    """
    if not _admin_ok(allow_ap_code=True):
        abort(401)

    # Both the user and the web page must be current before a full-list write.
    # Do not permit an old UI or stale draft to silently overwrite other admins.
    expected_revision = request.headers.get("If-Match", "")
    if not expected_revision:
        return jsonify({"error": "Refresh the AP list before saving (missing list revision)."}), 428

    try:
        payload = request.get_json(force=True) or {}
        raw_rows = payload.get("rows")

        if not isinstance(raw_rows, list):
            raise ValueError("rows must be a list")

        rows = []
        seen_user_ids = set()

        for raw in raw_rows:
            row = _normalize_ap_batch_row(raw)
            uid = row["user_id"]

            if uid in seen_user_ids:
                raise ValueError(f"Duplicate user_id: {uid}")

            seen_user_ids.add(uid)
            rows.append(row)

        def _inner():
            existing = _ap_read_all()
            if _ap_list_revision(existing) != expected_revision:
                return None
            # Preserve bot-owned AP start/advance markers and any existing
            # non-editable metadata. Never accept these fields from the browser.
            by_user = {str(row.get("user_id")): row for row in existing}
            merged = [{**by_user.get(str(row["user_id"]), {}), **row} for row in rows]
            _ap_write_all(merged)
            return merged

        saved_rows = _ap_lock_call(_inner)
        if saved_rows is None:
            return jsonify({
                "error": "Another administrator changed the AP list. Your draft was not saved. "
                         "Review the latest list before applying your changes again."
            }), 409

        # This is the only browser-admin action that queues a Discord bulletin.
        queued = set_ap_trigger_ready()
        response = jsonify({
            "ok": True,
            "count": len(saved_rows),
            "rows": saved_rows,
            "bulletin_queued": queued,
        })
        response.headers["ETag"] = _ap_list_revision(saved_rows)
        return response, 200

    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.post("/admin/ap-users")
def ap_users_upsert():
    """Legacy single-row save. It no longer triggers a Discord post."""
    if not _admin_ok(allow_ap_code=False):
        abort(401)
    try:
        payload = request.get_json(force=True) or {}

        if "user_id" in payload:
            payload["user_id"] = _uid_str(payload["user_id"])

        if not payload.get("start"):
            payload["start"] = datetime.now().strftime("%Y-%m-%d")

        saved = _ap_upsert(payload)
        return jsonify(saved), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.patch("/admin/ap-users/<user_id>")
def ap_users_update(user_id):
    """Legacy single-row edit. It no longer triggers a Discord post."""
    if not _admin_ok(allow_ap_code=False):
        abort(401)
    try:
        user_id = _uid_str(user_id)
        fields = request.get_json(force=True) or {}

        if "start" in fields and not fields.get("start"):
            fields["start"] = datetime.now().strftime("%Y-%m-%d")

        saved = _ap_update_fields(user_id, **fields)
        if not saved:
            return jsonify({"error": "not found"}), 404

        return jsonify(saved), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.delete("/admin/ap-users/<user_id>")
def ap_users_delete(user_id):
    """Legacy single-row delete. It no longer triggers a Discord post."""
    if not _admin_ok(allow_ap_code=False):
        abort(401)

    ok = _ap_remove(_uid_str(user_id))
    return ("", 204) if ok else (jsonify({"error": "not found"}), 404)


def _load_json_safe(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None

def _standings_items(data):
    if not data:
        return []

    if isinstance(data, dict):
        return (
            data.get("standings")
            or data.get("parsed_standings")
            or data.get("teamStandingsInfoList")
            or data.get("teamStandingInfoList")
            or data.get("teams")
            or data.get("items")
            or []
        )

    if isinstance(data, list):
        return data

    return []


def standings_have_real_records(path: str) -> bool:
    """
    Legacy/lightweight check used elsewhere in the app.

    The final-season archive uses the much stricter
    validate_final_snapshot_sources() check below.
    """
    data = _load_json_safe(path)
    teams = _standings_items(data)

    teams_with_games = 0

    for team in teams:
        if not isinstance(team, dict):
            continue

        try:
            wins = int(team.get("wins") or 0)
            losses = int(team.get("losses") or 0)
            ties = int(team.get("ties") or 0)
        except Exception:
            wins = losses = ties = 0

        if wins + losses + ties > 0:
            teams_with_games += 1

    return teams_with_games >= 20


def final_snapshot_folder(root_dir: str, season: str) -> str:
    return os.path.join(root_dir, str(season), "final")


def final_snapshot_meta_path(root_dir: str, season: str) -> str:
    return os.path.join(final_snapshot_folder(root_dir, season), "_archive_meta.json")


def final_snapshot_exists(root_dir: str, season: str) -> bool:
    """
    Backward-compatible snapshot test used by historical page rendering.

    Older/manual snapshots (including recovered historical seasons) may not
    have the v7 `complete: true` flag, so the presence of _archive_meta.json
    still means "use this historical archive" for display purposes.
    """
    if not season or not str(season).startswith("season_"):
        return False

    return os.path.exists(final_snapshot_meta_path(root_dir, season))


def final_snapshot_is_complete(root_dir: str, season: str) -> bool:
    """True only for a v7+ archive that completed all validation and copy steps."""
    meta_path = final_snapshot_meta_path(root_dir, season)
    meta = _load_json_safe(meta_path)

    if not isinstance(meta, dict) or meta.get("complete") is not True:
        return False

    final_folder = final_snapshot_folder(root_dir, season)
    required = (
        "parsed_standings.json",
        "standings.json",
        "team_map.json",
        "parsed_league_info.json",
        "league.json",
    )

    return all(os.path.exists(os.path.join(final_folder, name)) for name in required)


def _season_index_from_name(season: str):
    m = re.fullmatch(r"season_(\d+)", str(season or ""))
    return int(m.group(1)) if m else None


def _team_id(item) -> str:
    if not isinstance(item, dict):
        return ""
    value = item.get("teamId")
    if value is None:
        value = item.get("id")
    return str(value or "").strip()


def _record_tuple(item):
    if not isinstance(item, dict):
        return (0, 0, 0)

    def _i(*keys):
        for key in keys:
            value = item.get(key)
            if value not in (None, ""):
                try:
                    return int(value)
                except Exception:
                    pass
        return 0

    return (
        _i("wins", "overallWins", "totalWins"),
        _i("losses", "overallLosses", "totalLosses"),
        _i("ties", "overallTies", "totalTies"),
    )


def _extract_roster_players(data):
    if isinstance(data, dict):
        return (
            data.get("rosterInfoList")
            or data.get("players")
            or data.get("items")
            or []
        )
    if isinstance(data, list):
        return data
    return []


def _find_week18_team_totals(week18_folder: str):
    """
    Find the Week 18 team-stat payload without depending on one exact filename.
    A valid candidate contains many rows with teamId + totalWins.
    """
    folder = Path(week18_folder)
    if not folder.is_dir():
        return None, []

    preferred = list(folder.glob("*week_reg_18_team.json"))
    candidates = preferred + [p for p in folder.glob("*.json") if p not in preferred]

    def collect(obj, out):
        if isinstance(obj, dict):
            if "teamId" in obj and "totalWins" in obj:
                out.append(obj)
            for value in obj.values():
                collect(value, out)
        elif isinstance(obj, list):
            for value in obj:
                collect(value, out)

    for candidate in candidates:
        try:
            data = _load_json_safe(str(candidate))
            rows = []
            collect(data, rows)
            unique_ids = {_team_id(row) for row in rows if _team_id(row)}
            if len(unique_ids) >= 32:
                return str(candidate), rows
        except Exception:
            continue

    return None, []


def validate_final_snapshot_sources(league_id: str, season: str) -> dict:
    """
    Strict pre-flight validation for the automatic final-season archive.

    We only call a season safely archived when:
      * all 32 standings rows exist and each team has 17 regular-season games,
      * Week 18 team totals independently confirm those same records,
      * the team map and league-team info cover all 32 team IDs,
      * a roster payload exists,
      * Weeks 1-18 and the stat files used by the website are present.

    This prevents the exact failure mode where a stale/new-season global file
    is frozen as though it were the completed prior season.
    """
    league_id = str(league_id or "")
    season = str(season or "")

    root = os.path.join(app.config["UPLOAD_FOLDER"], league_id)
    global_folder = os.path.join(root, "season_global", "week_global")
    season_folder = os.path.join(root, season)
    week18_folder = os.path.join(season_folder, "week_18")

    errors = []
    warnings = []

    parsed_standings_path = os.path.join(global_folder, "parsed_standings.json")
    standings_path = os.path.join(global_folder, "standings.json")
    league_path = os.path.join(global_folder, "league.json")
    parsed_league_path = os.path.join(global_folder, "parsed_league_info.json")
    team_map_path = os.path.join(root, "team_map.json")

    for label, path in (
        ("parsed standings", parsed_standings_path),
        ("raw standings", standings_path),
        ("league", league_path),
        ("parsed league info", parsed_league_path),
        ("team map", team_map_path),
    ):
        if not os.path.exists(path):
            errors.append(f"Missing {label}: {path}")

    standings_data = _load_json_safe(parsed_standings_path)
    standings_rows = [x for x in _standings_items(standings_data) if isinstance(x, dict)]
    standings_by_id = {}
    duplicate_standing_ids = []

    for row in standings_rows:
        tid = _team_id(row)
        if not tid:
            continue
        if tid in standings_by_id:
            duplicate_standing_ids.append(tid)
        standings_by_id[tid] = row

    if len(standings_by_id) != 32:
        errors.append(f"Expected 32 unique standings teams, found {len(standings_by_id)}")

    if duplicate_standing_ids:
        errors.append("Duplicate standings team IDs: " + ", ".join(sorted(set(duplicate_standing_ids))))

    bad_game_counts = []
    for tid, row in standings_by_id.items():
        w, l, t = _record_tuple(row)
        games = w + l + t
        if games != 17:
            bad_game_counts.append(f"{tid}:{w}-{l}-{t} ({games} games)")

    if bad_game_counts:
        errors.append(
            "Final standings are not complete 17-game records: "
            + ", ".join(bad_game_counts[:10])
            + (" ..." if len(bad_game_counts) > 10 else "")
        )

    team_map = _load_json_safe(team_map_path)
    team_map_ids = set()
    if isinstance(team_map, dict):
        team_map_ids = {str(k) for k in team_map.keys()}
    else:
        errors.append("team_map.json is not a dictionary")

    missing_from_team_map = sorted(set(standings_by_id) - team_map_ids)
    if missing_from_team_map:
        errors.append(
            "Standings IDs missing from team_map.json: "
            + ", ".join(missing_from_team_map[:10])
            + (" ..." if len(missing_from_team_map) > 10 else "")
        )

    parsed_league = _load_json_safe(parsed_league_path)
    league_teams = []
    if isinstance(parsed_league, dict):
        league_teams = (
            parsed_league.get("leagueTeamInfoList")
            or parsed_league.get("teamInfoList")
            or parsed_league.get("teams")
            or []
        )

    league_team_ids = {_team_id(x) for x in league_teams if _team_id(x)}
    if len(league_team_ids) != 32:
        errors.append(f"Expected 32 teams in parsed_league_info.json, found {len(league_team_ids)}")

    missing_from_league_info = sorted(set(standings_by_id) - league_team_ids)
    if missing_from_league_info:
        errors.append(
            "Standings IDs missing from parsed league info: "
            + ", ".join(missing_from_league_info[:10])
            + (" ..." if len(missing_from_league_info) > 10 else "")
        )

    roster_candidates = [
        os.path.join(global_folder, "parsed_rosters.json"),
        os.path.join(global_folder, "rosters.json"),
    ]
    roster_path = next((x for x in roster_candidates if os.path.exists(x)), None)
    roster_count = 0
    if roster_path:
        roster_count = len(_extract_roster_players(_load_json_safe(roster_path)))
        if roster_count <= 0:
            errors.append(f"Roster file is empty/unreadable: {roster_path}")
    else:
        errors.append("Missing roster snapshot source (parsed_rosters.json or rosters.json)")

    missing_week_folders = []
    missing_week_files = []
    week_file_summary = {}

    for week_num in range(1, 19):
        week_name = f"week_{week_num}"
        week_folder = os.path.join(season_folder, week_name)

        if not os.path.isdir(week_folder):
            missing_week_folders.append(week_name)
            continue

        alternatives = {
            "schedule": ("parsed_schedule.json",),
            "passing": ("passing.json",),
            "receiving": ("receiving.json",),
            "rushing": ("parsed_rushing.json", "rushing.json"),
            "defense": ("parsed_defense.json", "defense.json"),
        }

        found_for_week = {}
        for category, names in alternatives.items():
            found = next((name for name in names if os.path.exists(os.path.join(week_folder, name))), None)
            found_for_week[category] = found
            if not found:
                missing_week_files.append(f"{week_name}:{category}")

        week_file_summary[week_name] = found_for_week

    if missing_week_folders:
        errors.append("Missing regular-season week folders: " + ", ".join(missing_week_folders))

    if missing_week_files:
        errors.append(
            "Missing regular-season stat/schedule files: "
            + ", ".join(missing_week_files[:20])
            + (" ..." if len(missing_week_files) > 20 else "")
        )

    team_totals_path, team_total_rows = _find_week18_team_totals(week18_folder)
    team_totals_by_id = {}

    for row in team_total_rows:
        tid = _team_id(row)
        if tid:
            team_totals_by_id[tid] = row

    if not team_totals_path:
        errors.append("Could not find a Week 18 team-stat file containing all 32 team totals")
    elif len(team_totals_by_id) != 32:
        errors.append(f"Week 18 team totals contain {len(team_totals_by_id)} unique teams, expected 32")

    expected_season_index = _season_index_from_name(season)
    team_total_bad_games = []
    team_total_bad_season = []
    record_mismatches = []

    for tid, row in team_totals_by_id.items():
        w, l, t = _record_tuple(row)
        if w + l + t != 17:
            team_total_bad_games.append(f"{tid}:{w}-{l}-{t}")

        if expected_season_index is not None:
            try:
                row_season = int(row.get("seasonIndex"))
            except Exception:
                row_season = None
            if row_season != expected_season_index:
                team_total_bad_season.append(f"{tid}:{row_season}")

        if tid in standings_by_id and _record_tuple(standings_by_id[tid]) != (w, l, t):
            record_mismatches.append(
                f"{tid}:standings={_record_tuple(standings_by_id[tid])},teamstats={(w,l,t)}"
            )

    if team_total_bad_games:
        errors.append(
            "Week 18 team totals do not show 17 games for every team: "
            + ", ".join(team_total_bad_games[:10])
            + (" ..." if len(team_total_bad_games) > 10 else "")
        )

    if team_total_bad_season:
        errors.append(
            f"Week 18 team totals do not match {season}: "
            + ", ".join(team_total_bad_season[:10])
            + (" ..." if len(team_total_bad_season) > 10 else "")
        )

    if record_mismatches:
        errors.append(
            "Global parsed standings do not match Week 18 Madden team totals: "
            + ", ".join(record_mismatches[:10])
            + (" ..." if len(record_mismatches) > 10 else "")
        )

    return {
        "ok": not errors,
        "league": league_id,
        "season": season,
        "errors": errors,
        "warnings": warnings,
        "counts": {
            "standings_teams": len(standings_by_id),
            "team_map_teams": len(team_map_ids),
            "league_info_teams": len(league_team_ids),
            "roster_players": roster_count,
            "week18_team_totals": len(team_totals_by_id),
            "regular_season_week_folders": 18 - len(missing_week_folders),
        },
        "sources": {
            "parsed_standings": parsed_standings_path,
            "standings": standings_path,
            "league": league_path,
            "parsed_league_info": parsed_league_path,
            "team_map": team_map_path,
            "roster": roster_path,
            "week18_team_totals": team_totals_path,
        },
        "week_files": week_file_summary,
    }


def resolve_league_file(root_dir: str, season: str | None, filename: str) -> str:
    """
    Historical season:
        Use uploads/<league>/season_X/final/<filename> if it exists.

    Current live season:
        ALWAYS use the normal global/current file, even if a stale or
        accidentally-created season_X/final snapshot exists.

    This prevents a bad current-season snapshot from overriding fresh
    Companion/webhook data.
    """
    requested_league = os.path.basename(os.path.normpath(root_dir))
    latest_league = str(league_data.get("latest_league") or "")
    latest_season = str(league_data.get("latest_season") or "")
    requested_season = str(season or "")

    is_current_live_season = (
        requested_league == latest_league
        and requested_season == latest_season
    )

    if requested_season.startswith("season_") and not is_current_live_season:
        snapshot_path = os.path.join(root_dir, requested_season, "final", filename)
        if os.path.exists(snapshot_path):
            return snapshot_path

    if filename == "team_map.json":
        return os.path.join(root_dir, "team_map.json")

    return os.path.join(root_dir, "season_global", "week_global", filename)


def archive_season_final_snapshot(league_id: str, season: str, trigger_week: str | None = None) -> dict:
    """
    Build a validated, atomic final-season archive.

    The archive is first built in a temporary sibling folder.  Only after all
    validation/copy steps succeed is it promoted to `final/`.  Any pre-existing
    incomplete `final/` is renamed rather than overwritten.
    """
    import shutil

    league_id = str(league_id)
    season = str(season)

    root = os.path.join(app.config["UPLOAD_FOLDER"], league_id)
    season_folder = os.path.join(root, season)
    global_folder = os.path.join(root, "season_global", "week_global")
    final_folder = final_snapshot_folder(root, season)

    if final_snapshot_is_complete(root, season):
        return {
            "skipped": True,
            "reason": "complete snapshot already exists",
            "meta_path": final_snapshot_meta_path(root, season),
        }

    validation = validate_final_snapshot_sources(league_id, season)
    if not validation.get("ok"):
        return {
            "skipped": True,
            "reason": "snapshot validation failed",
            "validation": validation,
        }

    os.makedirs(season_folder, exist_ok=True)
    tmp_folder = tempfile.mkdtemp(prefix=".final_tmp_", dir=season_folder)
    backup_folder = None

    try:
        files_to_copy = [
            (os.path.join(global_folder, "standings.json"), os.path.join(tmp_folder, "standings.json")),
            (os.path.join(global_folder, "parsed_standings.json"), os.path.join(tmp_folder, "parsed_standings.json")),
            (os.path.join(global_folder, "league.json"), os.path.join(tmp_folder, "league.json")),
            (os.path.join(global_folder, "parsed_league_info.json"), os.path.join(tmp_folder, "parsed_league_info.json")),
            (os.path.join(root, "team_map.json"), os.path.join(tmp_folder, "team_map.json")),
        ]

        for roster_name in ("rosters.json", "parsed_rosters.json"):
            src = os.path.join(global_folder, roster_name)
            if os.path.exists(src):
                files_to_copy.append((src, os.path.join(tmp_folder, roster_name)))

        copied = []
        for src, dst in files_to_copy:
            shutil.copy2(src, dst)
            copied.append(os.path.basename(dst))

        # Freeze the final regular-season stat payloads as an extra safety copy.
        week18_src = os.path.join(season_folder, "week_18")
        week18_dst = os.path.join(tmp_folder, "week_18")
        shutil.copytree(week18_src, week18_dst)

        regular_weeks = []
        for week_num in range(1, 19):
            week_name = f"week_{week_num}"
            week_path = os.path.join(season_folder, week_name)
            if os.path.isdir(week_path):
                regular_weeks.append(week_name)

        archive_index = {
            "league": league_id,
            "season": season,
            "regular_season_weeks_preserved_in_season_folder": regular_weeks,
            "final_week_stats_copy": "week_18",
            "global_files_frozen": copied,
        }
        _atomic_write_json(os.path.join(tmp_folder, "_season_archive_index.json"), archive_index)

        # Confirm the copied core files are readable before publishing final/.
        for name in ("parsed_standings.json", "standings.json", "team_map.json", "parsed_league_info.json", "league.json"):
            copied_path = os.path.join(tmp_folder, name)
            if _load_json_safe(copied_path) is None:
                raise RuntimeError(f"Copied snapshot file is unreadable: {copied_path}")

        meta = {
            "league": league_id,
            "season": season,
            "trigger": "week_19_23_auto_snapshot",
            "trigger_week": normalize_period(trigger_week) if trigger_week else None,
            "archived_at": datetime.now().isoformat(timespec="seconds"),
            "complete": True,
            "validation": validation,
            "copied": copied,
            "week18_copied": True,
        }
        _atomic_write_json(os.path.join(tmp_folder, "_archive_meta.json"), meta)

        if os.path.exists(final_folder):
            stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            backup_folder = f"{final_folder}_INCOMPLETE_{stamp}"
            os.replace(final_folder, backup_folder)

        os.replace(tmp_folder, final_folder)
        tmp_folder = None

        if backup_folder:
            meta["previous_incomplete_snapshot_moved_to"] = backup_folder
            _atomic_write_json(os.path.join(final_folder, "_archive_meta.json"), meta)

        return meta

    except Exception as exc:
        if tmp_folder and os.path.isdir(tmp_folder):
            shutil.rmtree(tmp_folder, ignore_errors=True)
        return {
            "skipped": True,
            "reason": f"snapshot copy failed: {exc}",
            "validation": validation,
        }


def auto_archive_final_snapshot_if_ready(league_id: str, season: str, week: str):
    """
    Try throughout the playoff window (Weeks 19-23), not just once.

    If validation is not ready on the first Week 19 webhook, later webhooks
    retry automatically.  Once a complete v7 snapshot exists, attempts stop.
    """
    if not league_id or not season or not week:
        return None

    week = normalize_period(week)
    m = re.fullmatch(r"week_(\d+)", week)
    if not m:
        return None

    week_num = int(m.group(1))
    if week_num < 19 or week_num > 23:
        return None

    if not str(season).startswith("season_"):
        return None

    root = os.path.join(app.config["UPLOAD_FOLDER"], str(league_id))
    if final_snapshot_is_complete(root, season):
        return {
            "skipped": True,
            "reason": "complete snapshot already exists",
            "meta_path": final_snapshot_meta_path(root, season),
        }

    result = archive_season_final_snapshot(league_id, season, trigger_week=week)

    if result:
        if result.get("skipped"):
            reason = result.get("reason")
            print(f"🟡 Final snapshot not ready yet for {league_id} {season} {week}: {reason}")
            validation = result.get("validation") or {}
            for error in (validation.get("errors") or [])[:5]:
                print(f"   ↳ {error}")
        else:
            print(
                f"✅ Auto-snapshotted COMPLETE final season files for "
                f"{league_id} {season} {week}"
            )

    return result


def _hash_bytes(b: bytes) -> str:
    return sha256(b).hexdigest()

def _queue_roster_write(league_id: str, data: dict, raw_body: bytes, output_dir: str):
    """
    Debounce roster writes for a league; after a short window, write only the largest payload.
    Also avoids re-writing if content hash is unchanged.
    """
    with _roster_lock:
        buf = _roster_pending.setdefault(league_id, [])
        buf.append({
            "data": data,
            "raw": raw_body,
            "len": len(
                data.get("rosterInfoList")
                or data.get("players")
                or data.get("items")
                or []
            ),
        })

        # reset timer
        t = _roster_timers.get(league_id)
        if t:
            t.cancel()

        def _flush():
            with _roster_lock:
                entries = _roster_pending.pop(league_id, [])

                if not entries:
                    return

                best = max(entries, key=lambda e: e["len"])
                new_hash = _hash_bytes(best["raw"])
                st = _roster_state.get(league_id, {})

                if st.get("last_hash") == new_hash:
                    print("🟡 Roster unchanged; skipping write.")
                    return

                os.makedirs(output_dir, exist_ok=True)
                out = os.path.join(output_dir, "rosters.json")

                _atomic_write_json(out, best["data"])

                print(f"✅ Roster written once after debounce → {out} (players={best['len']})")

                _roster_state[league_id] = {
                    "last_hash": new_hash,
                    "last_len": best["len"]
                }

                parse_rosters_data(best["data"], "roster", output_dir)

                _roster_cache.pop(league_id, None)

        _roster_timers[league_id] = Timer(2.0, _flush)  # 2s debounce window
        _roster_timers[league_id].start()



def set_ap_trigger_ready():
    def _inner():
        # A generation marker lets the bot acknowledge a particular request
        # without accidentally clearing another Save All made during posting.
        data = {"ready": True, "generation": secrets.token_hex(16)}
        _atomic_write_json(str(trigger_path), data)

    try:
        _ap_lock_call(_inner)
        print("🔥 AP trigger set to READY")
        return True
    except Exception as e:
        print(f"❌ Failed to set AP trigger: {e}")
        return False

def _upsert_rosters(league_folder: str, incoming: list[dict]) -> list[dict]:
    """Merge incoming roster batch with existing league-wide rosters.json."""
    path = os.path.join(league_folder, "rosters.json")

    # 1) load current
    current: list[dict] = []
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            current = (raw.get("rosterInfoList") if isinstance(raw, dict) else raw) or []
        except Exception:
            current = []

    # 2) index by a stable key (prefer rosterId, fallback to playerId, else composite)
    def key(p):
        return str(
            p.get("rosterId")
            or p.get("playerId")
            or f"{p.get('teamId')}_{p.get('jerseyNum')}_{p.get('lastName')}_{p.get('firstName')}"
        )

    by_id = {key(p): p for p in current}
    for p in incoming or []:
        by_id[key(p)] = p   # last write wins per player

    merged = list(by_id.values())

    # 3) write back atomically
    payload = {"success": True, "rosterInfoList": merged}
    _atomic_write_json(path, payload)

    print(f"🧩 Upserted rosters: had {len(current)}, added/updated {len(incoming or [])}, now {len(merged)}")
    return merged




def _load_team_map(league_id):
    p = os.path.join(app.config['UPLOAD_FOLDER'], str(league_id), 'team_map.json')
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}

NEW_RECRUITS_WEBHOOK_URL = os.getenv("NEW_RECRUITS_WEBHOOK_URL")

TIMEZONES = ["PT", "AZ", "MT", "CT", "ET"]

def _clean_field(v: str, max_len: int = 120) -> str:
    if v is None:
        return ""
    v = str(v).strip()
    return v[:max_len]

def _validate_payload(form: dict):
    """Return (clean, errors)."""
    errors = {}
    clean = {
        "first_name": _clean_field(form.get("first_name"), 60),
        "last_name": _clean_field(form.get("last_name"), 60),
        "discord_username": _clean_field(form.get("discord_username"), 80),
        "timezone": _clean_field(form.get("timezone"), 8).upper(),
        "platform_id": _clean_field(form.get("platform_id"), 60),
        "ea_id": _clean_field(form.get("ea_id"), 60),
        "favorite_teams": _clean_field(form.get("favorite_teams"), 200),
        "skill_level": _clean_field(form.get("skill_level"), 30),
        "schedule_handling": _clean_field(form.get("schedule_handling"), 400),
        "rule_disagreement": _clean_field(form.get("rule_disagreement"), 400),
        "ack_rules": form.get("ack_rules"),
        "ack_connection": form.get("ack_connection"),
        "referrer": _clean_field(form.get("referrer"), 100),
        "website": _clean_field(form.get("website"), 60),  # honeypot
    }

    if not clean["first_name"]:
        errors["first_name"] = "First name is required."
    if not clean["last_name"]:
        errors["last_name"] = "Last name is required."
    if not clean["discord_username"]:
        errors["discord_username"] = "Discord username is required."
    if clean["timezone"] not in TIMEZONES:
        errors["timezone"] = "Please pick a valid time zone (PT/AZ/MT/CT/ET)."
    if not clean["platform_id"]:
        errors["platform_id"] = "PS/Xbox ID is required."
    if not clean["ea_id"]:
        errors["ea_id"] = "EA ID is required."
    if not clean["skill_level"]:
        errors["skill_level"] = "Please select a skill level."
    if not clean["schedule_handling"]:
        errors["schedule_handling"] = "This question is required."
    if not clean["rule_disagreement"]:
        errors["rule_disagreement"] = "This question is required."
    if clean["ack_rules"] != "yes":
        errors["ack_rules"] = "You must acknowledge the league rules."
    if clean["ack_connection"] != "yes":
        errors["ack_connection"] = "You must confirm you have a stable internet connection."
    if clean["website"]:
        errors["__spam__"] = "Spam detected."

    return clean, errors

def _post_new_recruit_to_discord(clean: dict):
    """Send to Discord (same thread), with a visible separator before each applicant."""
    if not NEW_RECRUITS_WEBHOOK_URL:
        return False, "Missing NEW_RECRUITS_WEBHOOK_URL"

    # A bold, readable separator line (code block so it stands out)
    SEP = "```\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n```"

    lines = [
        SEP,  # <-- separator first so it appears between applicants
        "**New Recruit Application**",
        f"**Name:** {escape(clean['first_name'])} {escape(clean['last_name'])}",
        f"**Discord Username:** {escape(clean['discord_username'])}",
        f"**Time Zone:** {escape(clean['timezone'])}",
        f"**PS/Xbox ID:** {escape(clean['platform_id'])}",
        f"**EA ID:** {escape(clean['ea_id'])}",
        f"**Favorite Teams:** {escape(clean['favorite_teams']) or '—'}",
        f"**Skill Level:** {escape(clean['skill_level'])}",
        f"**Scheduling Response:** {escape(clean['schedule_handling'])}",
        f"**Rule Disagreement Response:** {escape(clean['rule_disagreement'])}",
        f"**Referrer:** {escape(clean['referrer']) or '—'}",
        ""  # trailing newline for breathing room
    ]
    content = "\n".join(lines)

    # If you’re already posting into a single thread, keep it simple:
    params = {"wait": "true"}          # do NOT include thread_name here
    payload = {"content": content, "allowed_mentions": {"parse": []}}

    try:
        r = requests.post(NEW_RECRUITS_WEBHOOK_URL, params=params, json=payload, timeout=15)
        if r.status_code in (200, 204):
            return True, ""
        return False, f"Discord webhook error: {r.status_code} {r.text[:300]}"
    except Exception as e:
        return False, str(e)

def _append_registration_csv(clean: dict):
    league_id = league_data.get("latest_league", "new")
    folder = os.path.join(app.config['UPLOAD_FOLDER'], str(league_id))
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "new_recruits.csv")
    new_row = [
        datetime.utcnow().isoformat(timespec='seconds') + "Z",
        clean["first_name"], clean["last_name"], clean["discord_username"], clean["timezone"],
        clean["platform_id"], clean["ea_id"], clean["favorite_teams"],
        clean["skill_level"],
        clean["schedule_handling"],
        clean["rule_disagreement"],
        clean["referrer"],
    ]
    header = [
        "submitted_at", "first_name", "last_name", "discord_username", "timezone",
        "platform_id", "ea_id", "favorite_teams", "skill_level",
        "schedule_handling", "rule_disagreement", "referrer"
    ]

    # Migrate the existing recruit CSV once if it was created before the
    # Discord username field existed. Old rows keep a blank value.
    if os.path.exists(path):
        with open(path, "r", newline="", encoding="utf-8") as f:
            existing_rows = list(csv.reader(f))

        if existing_rows:
            old_header = existing_rows[0]
            if "discord_username" not in old_header:
                old_data = existing_rows[1:]
                old_index = {name: i for i, name in enumerate(old_header)}

                migrated_rows = []
                for row in old_data:
                    migrated_rows.append([
                        row[old_index[name]] if name in old_index and old_index[name] < len(row) else ""
                        for name in header
                    ])

                with open(path, "w", newline="", encoding="utf-8") as f:
                    w = csv.writer(f)
                    w.writerow(header)
                    w.writerows(migrated_rows)

    write_header = not os.path.exists(path) or os.path.getsize(path) == 0
    with open(path, "a", newline='', encoding="utf-8") as f:
        w = csv.writer(f)
        if write_header:
            w.writerow(header)
        w.writerow(new_row)


@app.route("/recruits/new", methods=["GET", "POST"])
def new_recruit():
    if request.method == "POST":
        clean, errors = _validate_payload(request.form)
        if errors:
            return render_template("register.html", tz_list=TIMEZONES, errors=errors, data=clean), 400
        _append_registration_csv(clean)
        ok, err = _post_new_recruit_to_discord(clean)
        if not ok:
            return render_template("register_result.html", success=False, message=err), 502
        return render_template("register_result.html", success=True, message="Thanks! Our admins will review and contact you soon.")
    return render_template("register.html", tz_list=TIMEZONES, errors={}, data={})

ADVANCE_INFO_FILE = "/home/pi/projects/advance_info.json"

def load_advance_info():
    try:
        with open(ADVANCE_INFO_FILE, "r") as f:
            return json.load(f)
    except:
        return None

def team_logo(team_id):
    """Return /static/logos/<TeamName>.png (fallback to wurd_logo.png)."""
    league_id = league_data.get("latest_league")
    name = None

    try:
        tm_path = Path(app.config["UPLOAD_FOLDER"]) / str(league_id) / "team_map.json"
        if tm_path.exists():
            data = json.loads(tm_path.read_text(encoding="utf-8"))
            entry = (
                data.get(str(team_id))
                if isinstance(data, dict)
                else next((t for t in data if str(t.get("teamId")) == str(team_id)), None)
            )
            if entry:
                name = entry.get("teamName") or entry.get("displayName") or entry.get("name")
    except Exception:
        pass

    if not name:
        return url_for("static", filename="images/wurd_logo.png")

    # make a safe candidate like "NewYorkGiants" -> "NewYorkGiants.png"
    safe = re.sub(r"[^A-Za-z0-9]", "", name)

    # pick the first file that exists (case-sensitive on Linux)
    logo_dir = Path(app.root_path) / "static" / "logos"
    for candidate in (f"{name}.png", f"{safe}.png"):
        if (logo_dir / candidate).exists():
            return url_for("static", filename=f"logos/{candidate}")

    return url_for("static", filename="images/wurd_logo.png")

# Make jersey_num usable in Jinja
@app.template_global()
def jersey_num(player):
    """
    Return a player's jersey number as a string.
    Checks top-level first, then player['_raw'], then shallow-deep search.
    Keeps '0' valid, treats -1/None/'' as missing.
    """
    KEYS = ("jerseyNum", "uniformNumber", "jerseyNumber", "jersey", "number")

    def _get(obj, k):
        if isinstance(obj, dict):
            return obj.get(k)
        return getattr(obj, k, None)

    def pick_from(obj):
        if not obj:
            return None
        for k in KEYS:
            v = _get(obj, k)
            if v is not None and str(v).strip() != "":
                return v
        return None

    # 1) top-level
    found = pick_from(player)

    # 2) _raw payload (if you attach it to your row)
    raw = _get(player, "_raw")
    if found is None:
        found = pick_from(raw)

    # 3) last resort: shallow-deep scan across player and _raw
    if found in (None, ""):
        stack = []
        if isinstance(player, (dict, list, tuple)):
            stack.append(player)
        if isinstance(raw, (dict, list, tuple)) and raw is not player:
            stack.append(raw)
        while stack:
            cur = stack.pop()
            if isinstance(cur, dict):
                for k, v in cur.items():
                    if k in KEYS and v not in (None, "", -1):
                        found = v
                        stack.clear()
                        break
                    if isinstance(v, (dict, list, tuple)):
                        stack.append(v)
            elif isinstance(cur, (list, tuple)):
                stack.extend(cur)

    # Debug (safe)
    if app.config.get("DEBUG_JERSEYS"):
        name = _get(player, "playerName") or _get(player, "name") or _get(player, "displayName") or ""
        print(f"[jersey_num] {name!r} -> {found!r}")

    if found in (None, "", -1):
        return ""
    try:
        return str(int(str(found).strip()))  # normalize 12/"12"/" 12 "
    except Exception:
        return str(found).strip()

# Jinja globals
app.jinja_env.globals.update(jersey_num=jersey_num, team_logo=team_logo)



def _load_json(p):
    with open(p, "r", encoding="utf-8") as f:
        return json.load(f)

def load_team_records(root_dir: str, season: str | None = None) -> dict[str, tuple[int, int, int]]:
    """
    Returns {teamId(str): (wins, losses, ties)}.

    If a season snapshot exists, use:
        uploads/<league>/season_X/final/parsed_standings.json

    Otherwise use current/global:
        uploads/<league>/season_global/week_global/parsed_standings.json
    """
    candidates = [
        resolve_league_file(root_dir, season, "parsed_standings.json"),
        resolve_league_file(root_dir, season, "standings.json"),
    ]

    # Remove duplicate paths while preserving order.
    seen = set()
    candidates = [p for p in candidates if not (p in seen or seen.add(p))]

    records: dict[str, tuple[int, int, int]] = {}

    def coerce_int(x, default=0):
        try:
            return int(x)
        except Exception:
            return default

    for path in candidates:
        if not os.path.exists(path):
            continue

        try:
            data = _load_json(path)
        except Exception:
            continue

        lists_to_scan = []

        if isinstance(data, dict):
            for k in ("parsed_standings", "standings", "teams", "teamStandingsInfoList", "teamStandingInfoList", "items"):
                if isinstance(data.get(k), list):
                    lists_to_scan.append(data[k])

        if isinstance(data, list):
            lists_to_scan.append(data)

        for lst in lists_to_scan:
            for item in lst:
                if not isinstance(item, dict):
                    continue

                tid = item.get("teamId") or item.get("teamID") or item.get("id")

                if tid is None:
                    continue

                tid = str(tid)

                w = item.get("wins") or item.get("overallWins") or item.get("totalWins") or 0
                l = item.get("losses") or item.get("overallLosses") or item.get("totalLosses") or 0
                t = item.get("ties") or item.get("overallTies") or item.get("totalTies") or 0

                records[tid] = (coerce_int(w), coerce_int(l), coerce_int(t))

        if records:
            break

    return records

def get_prev_next_week(league_id: str, season: str, week: str) -> tuple[str | None, str | None]:
    """
    Works for:
    pre_1 -> pre_2 -> pre_3 -> pre_4 -> week_1 -> week_2...
    """
    try:
        season_dir = os.path.join(app.config['UPLOAD_FOLDER'], str(league_id), season)

        periods = [
            p for p in os.listdir(season_dir)
            if os.path.isdir(os.path.join(season_dir, p))
            and is_valid_period(p)
        ]

        periods.sort(key=period_sort_key)

        if week not in periods:
            return (None, None)

        i = periods.index(week)
        prev_period = periods[i - 1] if i > 0 else None
        next_period = periods[i + 1] if i < len(periods) - 1 else None

        return prev_period, next_period

    except Exception:
        return (None, None)

def make_label_with_record(team_id_str: str, team_map: dict, records: dict, prefer="name") -> str:
    """
    Build 'Name (W-L)' or 'Name (W-L-T)' if ties > 0.
    prefer: 'name' (default) or 'abbr'
    """
    tm = team_map.get(team_id_str, {})
    name = (tm.get("name") or "").strip() if isinstance(tm, dict) else ""
    abbr = (tm.get("abbr") or "").strip() if isinstance(tm, dict) else ""
    base = (name if prefer=="name" else abbr) or name or abbr or f"Team{team_id_str}"

    wlt = records.get(team_id_str)
    if isinstance(wlt, tuple) and len(wlt) == 3:
        w,l,t = wlt
        if w is not None and l is not None:
            return f"{base} ({w}-{l}-{t})" if t and t > 0 else f"{base} ({w}-{l})"
    return base


# --- helpers ---
def _read_json_from_app_root(filename, default=None):
    path = os.path.join(app.root_path, filename)
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    return default if default is not None else []

def _normalize(records):
    """Map mixed keys to a consistent shape for templates/leaderboards."""
    out = []

    for r in records or []:
        year = int(r.get("year", 0))
        team = r.get("team", "")
        uid = str(r.get("id") or r.get("discord_id") or "").strip() or None
        handle = r.get("handle")
        alias = r.get("alias", "")

        # Use sort_order when present, otherwise fall back to year
        sort_order_raw = r.get("sort_order")
        sort_order = int(sort_order_raw) if sort_order_raw not in (None, "") else year

        out.append({
            "year": year,
            "sort_order": sort_order,
            "team": team,
            "id": uid,
            "handle": handle,
            "alias": alias,
            "historical_name": r.get("historical_name") or r.get("name")
        })

    # sort ascending by sort_order, fallback already handled above
    out.sort(key=lambda x: x["sort_order"])
    return out

CHAMPION_NAMES_FILE = "wurd_champion_names.json"

def _known_champion_name(value):
    if not isinstance(value, str):
        return ""
    value = value.strip()
    if not value or value.isdecimal() or re.fullmatch(r"<@!?\d+>", value):
        return ""
    if value.casefold().startswith(("deleted user", "deleted_user", "unknown user")):
        return ""
    return value


def _champion_name_mapping(filename):
    try:
        data = _read_json_from_app_root(filename, {})
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        app.logger.warning("Unable to read champion name source %s", filename)
        return {}


def _format_member_name(members, user_id):
    info = members.get(user_id)
    if isinstance(info, dict):
        for field in ("nickname", "display_name", "username"):
            if name := _known_champion_name(info.get(field)):
                return name
    return _known_champion_name(info)


def enrich_with_names(records, members, archive=None):
    archive = archive or {}
    # Record names/aliases can also identify another win by the same account.
    by_id = {}
    for c in records:
        if c.get("id"):
            for field in ("historical_name", "alias", "handle"):
                if name := _known_champion_name(c.get(field)):
                    by_id.setdefault(c["id"], name)
                    break
    for c in records:
        uid = c.get("id")
        if not uid:
            c["name"] = _known_champion_name(c.get("historical_name")) or _known_champion_name(c.get("alias")) or _known_champion_name(c.get("handle"))
            continue
        entry = archive.get(uid, {})
        if isinstance(entry, str):
            entry = {"historical_name": entry}
        if not isinstance(entry, dict):
            entry = {}
        name = (
            _known_champion_name(entry.get("manual_name"))
            or _format_member_name(members, uid)
            or _known_champion_name(c.get("historical_name"))
            or _known_champion_name(entry.get("historical_name"))
            or by_id.get(uid)
            or _known_champion_name(entry.get("username"))
        )
        c["name_pending"] = not bool(name)
        c["name"] = name or "Name not yet recovered"
    return records


def build_leaderboards(champions, members=None):
    from collections import Counter
    team_counts = Counter(c["team"] for c in champions if c.get("team"))
    def user_key(c):
        return c.get("id") or (f"@{c['handle']}" if c.get("handle") else None)

    user_counts = Counter(k for c in champions if (k := user_key(c)))
    user_rows = []
    for key, titles in user_counts.most_common():
        rows = [c for c in champions if user_key(c) == key]
        name = next((c["name"] for c in rows if c.get("name") and not c.get("name_pending")), "")
        alias = next((c["alias"] for c in rows if c.get("alias") and c["alias"] != name), "")
        user_rows.append({
            "display_name": name or "Name not yet recovered",
            "id": None if key.startswith("@") else key,
            "name_pending": not bool(name),
            "alias": alias,
            "titles": titles,
        })

    return [{"team": t, "titles": n} for t, n in team_counts.most_common()], user_rows


# --- end helpers ---

CHAMPIONS_PATH = os.path.join(app.root_path, "wurd_champions_m25.json")

def load_wurd_champions():
    # keep your existing API fallback logic for m25
    if os.path.exists(CHAMPIONS_PATH):
        with open(CHAMPIONS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
    else:
        data = [
            { "year": 2024, "team": "Detroit Lions",         "discord_id": "1221155508799668275" },
            { "year": 2025, "team": "Tampa Bay Buccaneers",  "discord_id": "960385056776527955" },
            { "year": 2026, "team": "Tampa Bay Buccaneers",  "discord_id": "960385056776527955" },
            { "year": 2027, "team": "Tampa Bay Buccaneers",  "discord_id": "960385056776527955" },
            { "year": 2028, "team": "Washington Commanders", "discord_id": "1274884416187007110", "alias": "dttmkammo" },
            { "year": 2029, "team": "Tampa Bay Buccaneers",  "discord_id": "960385056776527955" },
            { "year": 2030, "team": "Tampa Bay Buccaneers",  "discord_id": "960385056776527955" }
        ]
    # normalize keys for consistency
    for c in data:
        c["year"] = int(c["year"])
        # expose "id" so templates/leaderboards can use it
        if c.get("discord_id") and not c.get("id"):
            c["id"] = c["discord_id"]
    data.sort(key=lambda x: int(x.get("sort_order", x["year"])))
    return data

@app.route("/qb-practice")
def qb_practice():
    return render_template("qb_practice.html")

@app.route("/api/qb-practice-start", methods=["POST"])
def qb_practice_start():
    data = request.get_json(silent=True) or {}

    log_entry = {
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "user_agent": request.headers.get("User-Agent"),
        "mode": data.get("mode"),
        "speed": data.get("speed"),
        "drill_length": data.get("drillLength"),
    }

    os.makedirs("logs", exist_ok=True)

    with open("logs/qb_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})

@app.route("/r2-practice")
@app.route("/r2_practice")
def r2_practice():
    return render_template("r2_practice.html")


@app.route("/api/r2-practice-start", methods=["POST"])
def r2_practice_start():
    data = request.get_json(silent=True) or {}

    log_entry = {
        "event": "start",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "user_agent": request.headers.get("User-Agent"),
        "mode": data.get("mode"),
        "drill_type": data.get("drillType"),
        "difficulty": data.get("difficulty"),
        "drill_length": data.get("drillLength"),
    }

    os.makedirs("logs", exist_ok=True)
    with open("logs/r2_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})


@app.route("/api/r2-practice-result", methods=["POST"])
def r2_practice_result():
    data = request.get_json(silent=True) or {}

    log_entry = {
        "event": "result",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "mode": data.get("mode"),
        "drill_type": data.get("drillType"),
        "difficulty": data.get("difficulty"),
        "drill_length": data.get("drillLength"),
        "plays": data.get("plays"),
        "perfect": data.get("perfect"),
        "early": data.get("early"),
        "late": data.get("late"),
        "wrong_direction": data.get("wrongDirection"),
        "discipline": data.get("discipline"),
        "average_reaction": data.get("averageReaction"),
        "best_streak": data.get("bestStreak"),
    }

    os.makedirs("logs", exist_ok=True)
    with open("logs/r2_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})

@app.route("/switch-stick-practice")
def switch_stick_practice():
    return render_template("switch_stick_practice.html")


@app.route("/controller-input")
def controller_input():
    return render_template("controller_input.html")


def _knife_practice_cookie_value() -> str:
    """Return a cookie value that automatically changes when the PIN changes."""
    raw = f"{KNIFE_PRACTICE_PIN}|wurd-knife-practice"
    return sha256(raw.encode("utf-8")).hexdigest()


def _knife_practice_has_access() -> bool:
    supplied = request.cookies.get(KNIFE_PRACTICE_COOKIE, "")
    expected = _knife_practice_cookie_value()
    return bool(supplied) and hmac.compare_digest(supplied, expected)


@app.route("/knife-practice", methods=["GET", "POST"])
def knife_practice():
    """Hidden, PIN-protected knife practice page. It is not linked in the menus."""
    if not KNIFE_PRACTICE_PIN:
        return (
            "KNIFE_PRACTICE_PIN is not configured. Add it to .env and restart Flask.",
            503,
        )

    if request.args.get("logout") == "1":
        response = make_response(redirect(url_for("knife_practice")))
        response.delete_cookie(KNIFE_PRACTICE_COOKIE)
        return response

    if _knife_practice_has_access():
        return render_template("knife_practice.html")

    error = ""

    if request.method == "POST":
        submitted_pin = (request.form.get("pin") or "").strip()

        if hmac.compare_digest(submitted_pin, KNIFE_PRACTICE_PIN):
            response = make_response(redirect(url_for("knife_practice")))
            forwarded_https = request.headers.get("X-Forwarded-Proto", "").lower() == "https"
            response.set_cookie(
                KNIFE_PRACTICE_COOKIE,
                _knife_practice_cookie_value(),
                max_age=60 * 60 * 24 * 30,
                httponly=True,
                samesite="Lax",
                secure=request.is_secure or forwarded_https,
            )
            return response

        error = "Incorrect PIN."

    status = 401 if error else 200
    return render_template("knife_practice_login.html", error=error), status


@app.route("/api/knife-practice-start", methods=["POST"])
def knife_practice_start():
    if not _knife_practice_has_access():
        abort(401)

    data = request.get_json(silent=True) or {}
    log_entry = {
        "event": "start",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "user_agent": request.headers.get("User-Agent"),
        "mode": data.get("mode"),
        "drill_type": data.get("drillType"),
        "target_speed": data.get("targetSpeed"),
        "target_size": data.get("targetSize"),
        "sensitivity": data.get("sensitivity"),
        "drill_length": data.get("drillLength"),
    }

    os.makedirs("logs", exist_ok=True)
    with open("logs/knife_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})


@app.route("/api/knife-practice-result", methods=["POST"])
def knife_practice_result():
    if not _knife_practice_has_access():
        abort(401)

    data = request.get_json(silent=True) or {}
    log_entry = {
        "event": "result",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "mode": data.get("mode"),
        "drill_type": data.get("drillType"),
        "target_speed": data.get("targetSpeed"),
        "target_size": data.get("targetSize"),
        "sensitivity": data.get("sensitivity"),
        "drill_length": data.get("drillLength"),
        "hits": data.get("hits"),
        "throws": data.get("throws"),
        "escaped": data.get("escaped"),
        "center_hits": data.get("centerHits"),
        "rounds_completed": data.get("roundsCompleted"),
        "accuracy": data.get("accuracy"),
        "average_reaction": data.get("averageReaction"),
        "best_streak": data.get("bestStreak"),
    }

    os.makedirs("logs", exist_ok=True)
    with open("logs/knife_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})


@app.route("/api/switch-stick-practice-start", methods=["POST"])
def switch_stick_practice_start():
    data = request.get_json(silent=True) or {}

    log_entry = {
        "event": "start",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "user_agent": request.headers.get("User-Agent"),
        "mode": data.get("mode"),
        "reaction_window": data.get("reactionWindow"),
        "drill_length": data.get("drillLength"),
    }

    os.makedirs("logs", exist_ok=True)

    with open("logs/switch_stick_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})


@app.route("/api/switch-stick-practice-result", methods=["POST"])
def switch_stick_practice_result():
    data = request.get_json(silent=True) or {}

    log_entry = {
        "event": "result",
        "time": datetime.now().isoformat(timespec="seconds"),
        "ip": request.headers.get("X-Forwarded-For", request.remote_addr),
        "mode": data.get("mode"),
        "reaction_window": data.get("reactionWindow"),
        "drill_length": data.get("drillLength"),
        "score": data.get("score"),
        "attempts": data.get("attempts"),
        "accuracy": data.get("accuracy"),
        "average_reaction": data.get("averageReaction"),
        "best_streak": data.get("bestStreak"),
    }

    os.makedirs("logs", exist_ok=True)

    with open("logs/switch_stick_practice.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry) + "\n")

    return jsonify({"ok": True})

@app.route("/user-catch-pick-practice")
def user_catch_pick_practice():
    return render_template("user_catch_pick_practice.html")


@app.route("/wurd_champions")
def wurd_champions():
    m24_raw = _read_json_from_app_root("wurd_champions_m24.json", [])
    m25_raw = _read_json_from_app_root("wurd_champions_m25.json", [])
    m26_raw = _read_json_from_app_root("wurd_champions_m26.json", [])
    m27_raw = _read_json_from_app_root("wurd_champions_m27.json", [])

    m24 = _normalize(m24_raw)
    m25 = _normalize(m25_raw)
    m26 = _normalize(m26_raw)
    m27 = _normalize(m27_raw)

    members = _champion_name_mapping("/home/pi/projects/discord_members.json")
    archive = _champion_name_mapping(CHAMPION_NAMES_FILE)
    all_champs = m24 + m25 + m26 + m27
    enrich_with_names(all_champs, members, archive)
    team_rows, user_rows = build_leaderboards(all_champs, members)

    # Eras take precedence over franchise years, which can overlap across editions.
    # Each era is already sorted by sort_order (or year) by _normalize.
    latest_edition, latest_champ = next(
        ((edition, records[-1]) for edition, records in
         (("Madden 27", m27), ("Madden 26", m26), ("Madden 25", m25), ("Madden 24", m24))
         if records),
        (None, None),
    )

    def champ_owner_key(c):
        if c.get("id"):
            return ("id", str(c["id"]))
        if c.get("handle"):
            return ("handle", c["handle"].strip().lower())
        return None

    latest_titles = 0
    if latest_champ:
        key = champ_owner_key(latest_champ)
        latest_titles = sum(1 for c in all_champs if key and champ_owner_key(c) == key) or 1

    return render_template("champions.html",
                           m24=m24, m25=m25, m26=m26, m27=m27,
                           latest_edition=latest_edition,
                           latest_champ=latest_champ,
                           latest_titles=latest_titles,
                           team_rows=team_rows, user_rows=user_rows)

# Optional: JSON API (kept as your m25 endpoint)
@app.route("/api/wurd/champions")
def wurd_champions_api():
    return jsonify(load_wurd_champions())

def _join_team_name_keys(info: dict) -> set[str]:
    """Return normalized team-name keys used to match wurd24users.csv."""
    values = [
        info.get("nickName"),
        info.get("name"),
        info.get("displayName"),
        info.get("teamName"),
    ]

    keys = set()
    for value in values:
        if not value:
            continue

        cleaned = re.sub(r"[^A-Z0-9 ]+", "", str(value).upper()).strip()
        if not cleaned:
            continue

        keys.add(cleaned)

        # Handles team_map names such as "Cincinnati Bengals" while
        # wurd24users.csv stores the nickname "Bengals".
        parts = cleaned.split()
        if parts:
            keys.add(parts[-1])

    return keys


def _load_claimed_wurd_teams() -> tuple[set[str], str | None]:
    """Read Discord-owned teams written by time_madden_old.py."""
    try:
        with WURD24_USERS_FILE.open("r", encoding="utf-8") as f:
            claimed = {
                re.sub(r"[^A-Z0-9 ]+", "", line.strip().upper()).strip()
                for line in f
                if line.strip()
            }
        return claimed, None
    except FileNotFoundError:
        return set(), f"Available-team file not found: {WURD24_USERS_FILE}"
    except Exception as e:
        return set(), f"Could not read available-team file: {e}"


def _join_rank(value):
    try:
        rank = int(value)
        return rank if rank > 0 else None
    except (TypeError, ValueError):
        return None


def build_join_available_teams():
    """
    Build every currently open WURD team for /join.

    Ownership source: time_madden_old.py -> wurd24users.csv
    Madden data source: current Flask uploads (team map, standings, roster, OVR).
    """
    league = str(league_data.get("latest_league") or DEFAULT_LEAGUE_ID)
    season = league_data.get("latest_season") or DEFAULT_SEASON
    root = os.path.join(app.config["UPLOAD_FOLDER"], league)

    team_map = _load_json_safe(os.path.join(root, "team_map.json")) or {}
    if not isinstance(team_map, dict) or not team_map:
        return [], "Team map is not available yet."

    claimed, claim_error = _load_claimed_wurd_teams()
    if claim_error:
        # Fail closed: if we cannot verify ownership, do not advertise all
        # 32 teams as available by mistake.
        return [], claim_error

    records = load_team_records(root, season)
    standings = load_standings_map(league, season)
    team_ovr = load_team_ovr_by_id(league)
    roster = load_roster_index(league).get("players", [])

    available = []

    for raw_tid, raw_info in team_map.items():
        tid = str(raw_tid)
        info = raw_info if isinstance(raw_info, dict) else {}

        team_keys = _join_team_name_keys(info)
        if team_keys & claimed:
            continue

        name = (
            info.get("name")
            or info.get("nickName")
            or info.get("displayName")
            or info.get("teamName")
            or f"Team {tid}"
        )

        # Standings normally match teamId. Fall back to name/abbr for any
        # Madden export where IDs differ between payloads.
        standing = standings.get(tid) or {}
        if not standing:
            wanted_names = {
                str(name).strip().lower(),
                str(info.get("displayName") or "").strip().lower(),
                str(info.get("nickName") or "").strip().lower(),
            } - {""}
            wanted_abbr = str(info.get("abbr") or info.get("teamAbbr") or "").strip().lower()

            for row in standings.values():
                if not isinstance(row, dict):
                    continue
                row_names = {
                    str(row.get("teamName") or "").strip().lower(),
                    str(row.get("name") or "").strip().lower(),
                } - {""}
                row_abbr = str(row.get("teamAbbr") or row.get("abbr") or "").strip().lower()
                if wanted_names & row_names or (wanted_abbr and wanted_abbr == row_abbr):
                    standing = row
                    break

        w, l, t = records.get(tid, (0, 0, 0))
        record = f"{w}-{l}" if not t else f"{w}-{l}-{t}"

        top_players = sorted(
            [p for p in roster if str(p.get("teamId")) == tid],
            key=lambda p: int(p.get("ovr") or 0),
            reverse=True,
        )[:3]

        available.append({
            "teamId": tid,
            "name": name,
            "abbr": info.get("abbr") or info.get("teamAbbr") or "",
            "division": info.get("divisionName") or standing.get("divisionName") or "",
            "record": record,
            "ovr": team_ovr.get(tid),
            "offense_rank": _join_rank(standing.get("offTotalYdsRank")),
            "defense_rank": _join_rank(standing.get("defTotalYdsRank")),
            "logo": team_logo(tid),
            "roster_url": url_for("rosters", league=league, team=tid),
            "top_players": [
                {
                    "name": p.get("name") or "Unknown",
                    "pos": p.get("pos") or "",
                    "ovr": p.get("ovr") or 0,
                }
                for p in top_players
            ],
        })

    available.sort(key=lambda t: (t.get("division") or "ZZZ", str(t.get("name") or "")))
    return available, None


@app.route("/join")
def join_wurd():
    available_teams, availability_error = build_join_available_teams()

    # Show recruits the league's actual current period (Preseason Week X / Week X).
    # league_data is normally kept current by the webhook and rehydrated from
    # uploads/_latest.json on startup. Read _latest.json as a final fallback.
    current_period = league_data.get("latest_week")

    if not current_period:
        latest_path = os.path.join(app.config["UPLOAD_FOLDER"], "_latest.json")
        if os.path.exists(latest_path):
            try:
                with open(latest_path, "r", encoding="utf-8") as f:
                    saved = json.load(f) or {}
                current_period = saved.get("week")
            except Exception as e:
                app.logger.warning("Could not read current week for /join: %s", e)

    if current_period:
        current_period = normalize_period(current_period)
        current_week_label = period_display_name(current_period)
    else:
        current_week_label = "Week unavailable"

    return render_template(
        "join.html",
        discord_invite=WURD_RECRUIT_DISCORD_INVITE,
        available_teams=available_teams,
        available_team_count=len(available_teams),
        availability_error=availability_error,
        league=league_data.get("latest_league") or DEFAULT_LEAGUE_ID,
        current_week=current_week_label,
    )


@app.route('/')
def home():
    base_path = app.config['UPLOAD_FOLDER']

    advance_info = load_advance_info()

    # ✅ authoritative values (set by webhooks)
    latest_league_id = league_data.get("latest_league")
    latest_season    = league_data.get("latest_season")
    latest_week      = league_data.get("latest_week")

    # 🔁 Restore latest league from disk (survives reboot)
    latest_path = os.path.join(base_path, "_latest.json")
    if os.path.exists(latest_path):
        try:
            with open(latest_path, "r", encoding="utf-8") as f:
                saved = json.load(f)
                latest_league_id = saved.get("league") or latest_league_id
                latest_season    = saved.get("season") or latest_season
                latest_week      = saved.get("week") or latest_week

                league_data["latest_league"] = latest_league_id
                league_data["latest_season"] = latest_season
                league_data["latest_week"]   = latest_week
        except Exception as e:
            print(f"⚠️ Failed to load _latest.json: {e}", flush=True)

    # Capture the live stage before any historical browsing overrides it.
    # Fail closed if the export is missing, malformed, or not a WURD playoff week.
    live_export = _load_json_safe(latest_path)
    show_wurd_anthem = (
        isinstance(live_export, dict)
        and str(live_export.get("league")) == DEFAULT_LEAGUE_ID
        and bool(re.fullmatch(r"season_\d+", str(live_export.get("season", ""))))
        and live_export.get("week") in ("week_19", "week_20", "week_21", "week_23")
    )

    selected_league = request.args.get("league")
    selected_season = request.args.get("season")
    selected_week = request.args.get("week")

    if selected_league:
        latest_league_id = selected_league

    if selected_season:
        latest_season = selected_season

    if selected_week:
        latest_week = normalize_period(selected_week)

    # 🔁 Fallback ONLY if app has never seen a webhook
    if not latest_league_id:
        league_dirs = [
            d for d in os.listdir(base_path)
            if os.path.isdir(os.path.join(base_path, d))
               and d.isdigit()
               and not d.startswith("774")
        ]

        if DEFAULT_LEAGUE_ID in league_dirs:
            latest_league_id = DEFAULT_LEAGUE_ID
            latest_season = latest_season or DEFAULT_SEASON
            latest_week = latest_week or DEFAULT_WEEK
        elif league_dirs:
            league_dirs.sort()
            latest_league_id = league_dirs[0]
            # DO NOT write into league_data here

            # NOTE:
            # league_data["latest_*"] is AUTHORITATIVE and updated ONLY by webhooks.
            # UI navigation must NEVER modify these values.
            # Historical browsing will be implemented via query params only.

    leagues = []

    if os.path.exists(base_path):
        for league_id in os.listdir(base_path):
            league_path = os.path.join(base_path, league_id)
            if not os.path.isdir(league_path):
                continue

            seasons = []
            for season in os.listdir(league_path):
                season_path = os.path.join(league_path, season)
                if not os.path.isdir(season_path):
                    continue

                weeks = [
                    w for w in os.listdir(season_path)
                    if os.path.isdir(os.path.join(season_path, w))
                       and is_valid_period(w)
                ]
                weeks.sort(key=period_sort_key)

                seasons.append({'name': season, 'weeks': weeks})

            leagues.append({'id': league_id, 'seasons': seasons})

    # 🔁 Fallback: if new league has no cached season/week yet, infer from disk
    if latest_league_id and (not latest_season or not latest_week):
        league_path = os.path.join(base_path, latest_league_id)

        seasons = sorted(
            [s for s in os.listdir(league_path) if re.match(r'^season_\d+$', s)],
            key=lambda x: int(x.replace("season_", "")),
            reverse=True
        )

        if seasons:
            latest_season = seasons[0]
            season_path = os.path.join(league_path, latest_season)

            weeks = sorted(
                [w for w in os.listdir(season_path) if is_valid_period(w)],
                key=period_sort_key,
                reverse=True
            )

            if weeks:
                latest_week = weeks[0]

            # 🔒 update memory so next request is clean
            league_data["latest_season"] = latest_season
            league_data["latest_week"] = latest_week

    # display helpers
    if latest_week and latest_week.startswith("week_"):
        latest_week_display = int(latest_week.replace("week_", ""))
        current_week = latest_week_display
    else:
        latest_week_display = "?"
        current_week = 0

    show_advance_info = current_week not in PLAYOFF_ADVANCE_HIDDEN_WEEKS

    #print("DEBUG leagues:", leagues, flush=True)
    # print("DEBUG latest:", latest_league_id, latest_season, latest_week, flush=True)

    latest_week_label = period_display_name(latest_week) if latest_week else "Unknown"

    if latest_week and latest_week.startswith("week_"):
        current_week = int(latest_week.replace("week_", ""))
    else:
        current_week = 0

    return render_template(
        'index.html',
        leagues=leagues,
        latest_league=latest_league_id,
        latest_season=latest_season,
        latest_week=latest_week,
        latest_week_label=latest_week_label,
        latest_week_display=latest_week_display,
        current_week=current_week,
        advance_info=advance_info,
        show_advance_info=show_advance_info,
        show_wurd_anthem=show_wurd_anthem
    )


@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400
    file = request.files['file']
    if file.filename == '':
        return 'No selected file', 400

    filepath = os.path.join(app.config['UPLOAD_FOLDER'], file.filename)
    file.save(filepath)
    with open(filepath) as f:
        data = json.load(f)
        league_data.clear()
        league_data.update(data)
    return 'File uploaded and data loaded', 200


@app.route('/uploads/<filename>')
def uploaded_file(filename):
    return send_from_directory(app.config['UPLOAD_FOLDER'], filename)

@app.route('/power-rankings')
def power_rankings_page():
    """Public WURD Power Rankings page using the same JSON as !powerrankings."""
    league = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID

    path = os.path.join(
        app.config["UPLOAD_FOLDER"],
        str(league),
        "power_rankings.json"
    )

    data = None
    error = None

    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception as e:
            error = f"Could not load the current Power Rankings: {e}"
    else:
        error = "Power Rankings are not available yet. Check back after more games are played."

    rankings = (data or {}).get("rankings") or []
    week = (data or {}).get("week") or league_data.get("latest_week") or ""

    if week:
        try:
            week_label = period_display_name(week)
        except Exception:
            week_label = str(week).replace("week_", "Week ").replace("pre_", "Preseason Week ")
    else:
        week_label = "Current Week"

    return render_template(
        "power_rankings.html",
        league=league,
        week_label=week_label,
        rankings=rankings[:10],
        error=error,
    )


@app.get("/api/power-rankings/build")
def api_build_power_rankings():
    league = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID
    season = request.args.get("season") or league_data.get("latest_season")
    week = request.args.get("week") or league_data.get("latest_week")

    try:
        data = build_power_rankings(
            upload_folder=app.config["UPLOAD_FOLDER"],
            league_id=league,
            season=season,
            week=week,
            top_n=10
        )
        return jsonify(data)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.get("/api/power-rankings")
def api_power_rankings():
    league = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID

    path = os.path.join(
        app.config["UPLOAD_FOLDER"],
        str(league),
        "power_rankings.json"
    )

    if not os.path.exists(path):
        return jsonify({
            "error": "power_rankings.json not found",
            "league": league
        }), 404

    try:
        with open(path, "r", encoding="utf-8") as f:
            return jsonify(json.load(f))
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route('/api/teams', methods=['GET'])
def get_teams():

    league = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID
    season = request.args.get("season") or league_data.get("latest_season")

    if not league:
        return jsonify({'error': 'No league loaded'}), 404

    root = str(os.path.join(app.config['UPLOAD_FOLDER'], league))

    league_info_path = resolve_league_file(root, season, "parsed_league_info.json")

    if not os.path.exists(league_info_path):
        return jsonify({'error': 'parsed_league_info.json missing'}), 404

    try:
        # ---- load teams ----
        with open(league_info_path, "r", encoding="utf-8") as f:
            data = json.load(f)

        teams = (
            data.get("leagueTeamInfoList")
            or data.get("teamInfoList")
            or []
        )

        # ---- load standings ----
        records = load_team_records(root, season)  # <-- YOU ALREADY HAVE THIS FUNCTION

        # ---- enrich teams with records ----
        for team in teams:
            tid = str(team.get("teamId") or team.get("id") or "")

            w, l, t = records.get(tid, (0, 0, 0))

            team["wins"] = w
            team["losses"] = l
            team["ties"] = t

            total = w + l + t
            team["winPct"] = round(w / total, 3) if total > 0 else 0

        return jsonify(teams)

    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/teams/<team_name>', methods=['GET'])
def get_team(team_name):
    for team in league_data.get('teams', []):

        team_name_field = (
            team.get('name') or
            team.get('teamName') or
            team.get('displayName') or
            team.get('teamAbbrev') or
            ''
        )

        if team_name_field.lower() == team_name.lower():
            return jsonify(team)

    return jsonify({'message': 'Team not found'}), 404


@app.route('/api/schedule', methods=['GET'])
def get_schedule():
    return jsonify(league_data.get('schedule', []))


@app.get("/api/flyer/game")
def flyer_game():
    """Build a flyer using *current-season* league IDs, records and home/away order.

    Fail closed rather than printing a plausible poster with fallback teams or
    previous-season team IDs. No arithmetic ID offsets are assumed here.
    """
    league = request.args.get("league") or league_data.get("latest_league")
    season = request.args.get("season") or league_data.get("latest_season")
    week = normalize_period(request.args.get("week") or league_data.get("latest_week") or "week_1")
    home_id = str(request.args.get("home") or "")
    away_id = str(request.args.get("away") or "")

    # Rehydrate from disk if in-memory state is incomplete.
    if not all((league, season)):
        saved = _load_json_safe(os.path.join(app.config["UPLOAD_FOLDER"], "_latest.json")) or {}
        league = league or saved.get("league")
        season = season or saved.get("season")
        if not request.args.get("week"):
            week = normalize_period(saved.get("week") or week)

    if not league or not str(season or "").startswith("season_") or not is_valid_period(week):
        return jsonify({"error": "Missing/invalid live league, season or period"}), 400
    if not home_id or not away_id or home_id == away_id:
        return jsonify({"error": "Two different team IDs are required"}), 400

    root = os.path.join(app.config["UPLOAD_FOLDER"], str(league))
    info_path = resolve_league_file(root, season, "parsed_league_info.json")
    league_info = _load_json_safe(info_path) or {}
    teams = (league_info.get("leagueTeamInfoList") or league_info.get("teamInfoList") or league_info.get("teams") or [])
    by_id = {str(t.get("teamId") or t.get("id")): t for t in teams if isinstance(t, dict)}

    missing = [tid for tid in (home_id, away_id) if tid not in by_id]
    if missing:
        app.logger.error("Flyer IDs not in live %s %s league data: %s", league, season, missing)
        return jsonify({"error": "Team ID not found in current league data", "ids": missing}), 422

    # The thread title's first team is NOT necessarily the schedule's home team.
    # For regular-season games, use the exported schedule as the authority.
    if week.startswith("week_") and 1 <= period_number(week) <= 18:
        schedule_path = os.path.join(root, str(season), week, "parsed_schedule.json")
        schedule = _load_json_safe(schedule_path)
        if isinstance(schedule, dict):
            schedule = schedule.get("schedule") or schedule.get("games") or schedule.get("items")
        if not isinstance(schedule, list):
            return jsonify({"error": "Current week schedule unavailable"}), 503
        translation = resolve_schedule_team_ids(schedule, by_id)
        if not translation:
            return jsonify({"error": "Schedule IDs could not be verified against current league"}), 422
        matches = [g for g in schedule if isinstance(g, dict) and
                   {translation.get(str(g.get("homeTeamId"))),
                    translation.get(str(g.get("awayTeamId")))} == {home_id, away_id}]
        if len(matches) != 1:
            return jsonify({"error": "Matchup not uniquely found in this week's schedule"}), 422
        home_id = translation[str(matches[0]["homeTeamId"])]
        away_id = translation[str(matches[0]["awayTeamId"])]

    records = load_team_records(root, season)
    if home_id not in records or away_id not in records:
        return jsonify({"error": "Current season standings unavailable for matchup"}), 503

    roster = load_roster_index(str(league), season)["players"]

    def team_block(team_id):
        info = by_id[team_id]
        w, l, t = records[team_id]
        rating = info.get("teamOvr")
        if rating is None:
            rating = info.get("teamOverall")
        if rating is None:
            rating = info.get("ovr")
        name = info.get("name") or info.get("teamName") or info.get("nickName")
        if not name or rating is None:
            raise ValueError(f"Missing current name/rating for team {team_id}")

        # Normalized roster may use the current ID or roster namespace.
        roster_ids = {team_id}
        try:
            roster_ids.add(str(int(team_id) + 131072))
        except ValueError:
            pass
        players = sorted(
            [p for p in roster if str(p.get("teamId")) in roster_ids],
            key=lambda p: p.get("ovr") or 0, reverse=True,
        )[:3]
        return {
            "teamId": team_id,
            "name": name,
            "user": info.get("user") or info.get("userName") or "CPU",
            "record": f"{w}-{l}" if not t else f"{w}-{l}-{t}",
            "ovr": rating,
            "top_players": [
                {"name": p["name"], "pos": p["pos"], "ovr": p["ovr"]}
                for p in players
            ],
        }

    try:
        home = team_block(home_id)
        away = team_block(away_id)
    except (ValueError, KeyError, TypeError) as exc:
        app.logger.error("Flyer team data incomplete: %s", exc)
        return jsonify({"error": "Current flyer team data incomplete"}), 503

    return jsonify({
        "league": league, "season": season,
        "week": period_number(week), "period": week,
        "period_label": period_display_name(week),
        "home": home, "away": away,
    })


@app.get("/api/health/flyer")
def flyer_health():
    league = league_data.get("latest_league")
    season = league_data.get("latest_season")
    week   = league_data.get("latest_week")

    # 🔁 Auto-heal from disk if memory missing
    if not all([league, season, week]):
        latest_path = os.path.join(app.config["UPLOAD_FOLDER"], "_latest.json")
        if os.path.exists(latest_path):
            try:
                with open(latest_path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                    league = saved.get("league")
                    season = saved.get("season")
                    week   = saved.get("week")

                    # restore memory cache
                    league_data["latest_league"] = league
                    league_data["latest_season"] = season
                    league_data["latest_week"]   = week
            except Exception as e:
                return jsonify({
                    "status": "FAIL",
                    "reason": f"Could not read _latest.json: {e}"
                }), 500

    if not all([league, season, week]):
        return jsonify({
            "status": "FAIL",
            "reason": "Missing latest league/season/week"
        }), 500

    root = os.path.join(app.config["UPLOAD_FOLDER"], league)

    # Check team_map
    team_map = _load_json_safe(os.path.join(root, "team_map.json"))
    if not team_map:
        return jsonify({"status": "FAIL", "reason": "team_map.json missing"}), 500

    # Check roster index
    roster_index = load_roster_index(league)
    if not roster_index["players"]:
        return jsonify({"status": "FAIL", "reason": "No players loaded"}), 500

    # Check OVR
    ovr_map = load_team_ovr_by_id(league)
    if not ovr_map:
        return jsonify({"status": "FAIL", "reason": "Team OVR not loaded"}), 500

    # Check standings
    records = load_team_records(root)
    if not records:
        return jsonify({"status": "FAIL", "reason": "Standings not loaded"}), 500

    return jsonify({
        "status": "OK",
        "league": league,
        "season": season,
        "week": week,
        "teams": len(team_map),
        "players": len(roster_index["players"])
    })


@app.get("/api/archive/status")
def archive_status():
    """Read-only, sanitized archive readiness/status check for Week 19+."""
    league = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID
    season = request.args.get("season") or league_data.get("latest_season") or DEFAULT_SEASON

    root = os.path.join(app.config["UPLOAD_FOLDER"], str(league))
    meta = _load_json_safe(final_snapshot_meta_path(root, season))

    meta_summary = None
    if isinstance(meta, dict):
        meta_validation = meta.get("validation") if isinstance(meta.get("validation"), dict) else {}
        meta_summary = {
            "trigger": meta.get("trigger"),
            "trigger_week": meta.get("trigger_week"),
            "archived_at": meta.get("archived_at") or meta.get("recovered_at"),
            "complete": meta.get("complete"),
            "counts": meta_validation.get("counts"),
        }

    response = {
        "league": str(league),
        "season": str(season),
        "snapshot_exists": final_snapshot_exists(root, season),
        "snapshot_complete_v7": final_snapshot_is_complete(root, season),
        "meta": meta_summary,
    }

    latest_league = str(league_data.get("latest_league") or "")
    latest_season = str(league_data.get("latest_season") or "")
    is_current = str(league) == latest_league and str(season) == latest_season

    if is_current or not response["snapshot_exists"]:
        validation = validate_final_snapshot_sources(str(league), str(season))
        upload_root = os.path.abspath(app.config["UPLOAD_FOLDER"])

        def clean_message(message):
            return str(message).replace(upload_root, "uploads")

        response["source_validation"] = {
            "ok": validation.get("ok"),
            "counts": validation.get("counts"),
            "errors": [clean_message(x) for x in (validation.get("errors") or [])],
            "warnings": [clean_message(x) for x in (validation.get("warnings") or [])],
        }

    return jsonify(response)


@app.route('/webhook', defaults={'subpath': ''}, methods=['POST'])
@app.route('/webhook/<path:subpath>', methods=['POST'])
def webhook(subpath):
    print(f"🔔 Webhook hit! Subpath: {subpath}")

    try:
        data = request.get_json(force=True)
    except Exception as e:
        print(f"❌ Failed to parse JSON: {e}")
        return 'Invalid JSON', 400

    # Extract headers and body inside the request context
    headers = dict(request.headers)
    body = request.data

    # V7 archive safety net:
    # Before this webhook is allowed to change the in-memory/current global
    # season state, give the previous playoff season one more chance to archive.
    # This is especially important on the webhook that transitions into a new season.
    previous_league = league_data.get("latest_league") or find_league_in_subpath(subpath)
    previous_season = league_data.get("latest_season")
    previous_week = league_data.get("latest_week")

    try:
        auto_archive_final_snapshot_if_ready(previous_league, previous_season, previous_week)
    except Exception as e:
        print(f"⚠️ Pre-webhook final snapshot attempt failed: {e}")

    # 🚫 Removed threading — now it runs immediately in order
    process_webhook_data(
        data,
        subpath,
        headers,
        body,
        app,
        league_data
    )

    try:
        league = league_data.get("latest_league") or find_league_in_subpath(subpath)
        season = league_data.get("latest_season")
        week = league_data.get("latest_week")

        # Try again after processing.  On the first Week 19 webhook the pre-check
        # may still see Week 18; this post-check catches the newly-entered playoffs.
        auto_archive_final_snapshot_if_ready(league, season, week)

        if league:
            build_power_rankings(
                upload_folder=app.config["UPLOAD_FOLDER"],
                league_id=league,
                season=season,
                week=week,
                top_n=10
            )
            print(f"✅ Power rankings rebuilt for league {league} {season} {week}")
    except Exception as e:
        print(f"⚠️ final snapshot failed or Power rankings rebuild skipped/failed: {e}")

    return 'OK', 200


PERIOD_RE = re.compile(r"^(pre|week)_(\d+)$")
SEASON_RE = re.compile(r"^season_(\d+)$")

def period_sort_key(period: str):
    """
    Sort order:
    pre_1, pre_2, pre_3, pre_4, week_1, week_2, ...
    """
    m = PERIOD_RE.match(str(period))
    if not m:
        return (99, 999)

    phase, num = m.group(1), int(m.group(2))
    phase_order = 0 if phase == "pre" else 1
    return (phase_order, num)

def is_valid_period(period: str) -> bool:
    return bool(PERIOD_RE.match(str(period)))

def period_display_name(period: str) -> str:
    m = PERIOD_RE.match(str(period))
    if not m:
        return str(period)

    phase, num = m.group(1), int(m.group(2))
    return f"Preseason Week {num}" if phase == "pre" else f"Week {num}"

def period_number(period: str) -> int:
    m = PERIOD_RE.match(str(period))
    return int(m.group(2)) if m else 0

def is_preseason(period: str) -> bool:
    return str(period).startswith("pre_")

def get_latest_season_week():
    base_path = app.config['UPLOAD_FOLDER']
    if not os.path.isdir(base_path):
        return None  # nothing to do

    for league_id in os.listdir(base_path):
        league_path = os.path.join(base_path, league_id)
        if not os.path.isdir(league_path):
            continue

        # Only seasons that match season_<digits>, sort numerically (not lexicographically)
        seasons_nums = []
        for s in os.listdir(league_path):
            m = SEASON_RE.match(s)
            if m:
                seasons_nums.append((int(m.group(1)), s))
        if not seasons_nums:
            continue

        seasons_nums.sort(key=lambda t: t[0], reverse=True)
        latest_season_num, latest_season = seasons_nums[0]

        weeks_path = os.path.join(league_path, latest_season)
        if not os.path.isdir(weeks_path):
            continue

        period_entries = []
        for w in os.listdir(weeks_path):
            if is_valid_period(w):
                period_entries.append((period_sort_key(w), w))

        if not period_entries:
            continue

        period_entries.sort(key=lambda t: t[0], reverse=True)
        latest_week_name = period_entries[0][1]

        # ⚠️ READ-ONLY helper: DO NOT mutate league_data here
        return league_id, latest_season, latest_week_name

    return None


def find_league_in_subpath(subpath):
    candidates = [
        seg for seg in (subpath or "").split("/")
        if seg.isdigit() and 6 <= len(seg) <= 12
    ]
    return candidates[-1] if candidates else None


def _fmt_player(name, pos=None, jersey=None):
    name = name or "Unknown"
    j = ""
    try:
        if jersey not in (None, "", -1):
            j = f" #{int(str(jersey).strip())}"
    except Exception:
        j = f" #{str(jersey).strip()}" if jersey else ""
    p = f" ({pos})" if pos else ""
    return f"{name}{j}{p}"


#  PROCESS_WEBHOOK_DATA was here

@app.route('/debug', methods=['GET'])
def get_debug_file():
    debug_path = os.path.join(app.config['UPLOAD_FOLDER'], 'webhook_debug.txt')
    if not os.path.exists(debug_path):
        return "No debug file found yet!", 404
    with open(debug_path) as f:
        return f"<pre>{f.read()}</pre>"


@app.route('/uploads', methods=['GET'])
def list_uploaded_files():
    files = os.listdir(app.config['UPLOAD_FOLDER'])
    return render_template('uploads.html', files=files)


def post_highlight_to_discord(message, file_path=None):
    data = {"content": message}
    files = {}
    if file_path and os.path.exists(file_path):
        files["file"] = open(file_path, "rb")
    response = requests.post(DISCORD_HIGHLIGHT_WEBHOOK_URL, data=data, files=files)
    if response.status_code == 204:
        print("✅ Highlight posted to Discord!")
    else:
        print(f"❌ Failed to post to Discord: {response.status_code} {response.text}")


@app.route("/summary/<game_id>")
def view_summary(game_id):
    league = request.args.get("league")
    season = request.args.get("season")
    week = request.args.get("week")

    if not all([league, season, week]):
        return "Missing parameters", 400

    base_path = os.path.join(
        app.config["UPLOAD_FOLDER"],
        league,
        season,
        week
    )

    summaries_path = os.path.join(base_path, "game_summaries.json")

    if not os.path.exists(summaries_path):
        return "No summaries found", 404

    with open(summaries_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    for game in data.get("games", []):
        if str(game.get("gameId")) == str(game_id):
            return render_template("recap.html", game=game)

    return "Summary not found", 404


FA_IDS = {"0", "32", "-1", "1000"}        #
FA_NAMES = {"free agents", "fa", "free-agents", "freeagents"}

def is_free_agent(p, valid_team_ids):
    tid = str(p.get("teamId") or "").strip()
    if tid in FA_IDS:
        return True
    tname = (p.get("teamName") or "").strip().lower()
    if ("free" in tname) and ("agent" in tname):
        return True
    return tid not in valid_team_ids

def sort_key(p):
    # same sort you use below (OVR then SPD)
    return (int(p.get("ovr") or 0), int(p.get("spd") or 0))

def ui_player(p, _dev_to_label):
    # apply your dev-label mapping for consistent UI
    q = dict(p)
    q["dev"] = _dev_to_label(p.get("dev"))
    return q

def enrich_with_pos_jersey_for_season(players, league: str, season: str | None):
    """
    Use the live roster for the live season, but use the archived roster for
    historical seasons.  If an older legacy snapshot has no roster, leave the
    historical row alone rather than enriching it with the wrong current roster.
    """
    if not players or not league:
        return players

    root = os.path.join(app.config['UPLOAD_FOLDER'], str(league))
    requested_season = str(season or "")
    latest_league = str(league_data.get("latest_league") or "")
    latest_season = str(league_data.get("latest_season") or "")

    is_historical = (
        requested_season.startswith("season_")
        and not (
            str(league) == latest_league
            and requested_season == latest_season
        )
        and final_snapshot_exists(root, requested_season)
    )

    if not is_historical:
        return enrich_with_pos_jersey(players, league)

    idx = load_roster_index(str(league), requested_season)
    rplayers = idx.get("players", [])
    if not rplayers:
        return players

    pos_by_roster = {}
    pos_by_pid = {}
    pos_by_name_team = {}
    jersey_by_roster = {}
    jersey_by_pid = {}
    jersey_by_name_team = {}

    for rp in rplayers:
        raw = rp.get("_raw") or {}
        pos = rp.get("pos") or rp.get("position") or raw.get("position") or raw.get("pos")
        jersey = (
            rp.get("jerseyNum") or raw.get("jerseyNum")
            or raw.get("uniformNumber") or raw.get("jerseyNumber")
            or raw.get("jersey") or raw.get("number")
        )
        rid = str(raw.get("rosterId") or raw.get("id") or "")
        pid = str(raw.get("playerId") or rp.get("playerId") or "")
        name = rp.get("name") or raw.get("fullName") or raw.get("playerName")
        tid = str(rp.get("teamId") or raw.get("teamId") or raw.get("team") or "")

        if pos:
            if rid:
                pos_by_roster[rid] = pos
            if pid:
                pos_by_pid[pid] = pos
            if name and tid:
                pos_by_name_team[(name, tid)] = pos

        if jersey not in (None, "", -1):
            if rid:
                jersey_by_roster[rid] = jersey
            if pid:
                jersey_by_pid[pid] = jersey
            if name and tid:
                jersey_by_name_team[(name, tid)] = jersey

    for row in players:
        rid = str(row.get("rosterId") or row.get("id") or "")
        pid = str(row.get("playerId") or "")
        name = row.get("playerName") or row.get("fullName") or row.get("name")
        tid = str(row.get("teamId") or row.get("team") or "")

        if not (row.get("position") or row.get("pos")):
            pos = (
                pos_by_roster.get(rid)
                or pos_by_pid.get(pid)
                or pos_by_name_team.get((name, tid))
            )
            if pos:
                row["position"] = pos

        if not row.get("jerseyNum"):
            jersey = (
                jersey_by_roster.get(rid)
                or jersey_by_pid.get(pid)
                or jersey_by_name_team.get((name, tid))
            )
            if jersey not in (None, "", -1):
                row["jerseyNum"] = jersey

    return players

@app.get("/stats-hash")
def stats_hash():
    return jsonify({"hash": webhook_helpers.current_stats_hash})


@app.route('/stats')
def show_stats():
    # Get league/season/week from query or cache
    league = request.args.get("league") or league_data.get("latest_league") or "1886931"

    if not league_data.get("latest_season") or not league_data.get("latest_week"):
        get_latest_season_week()

    season = request.args.get("season") or league_data.get("latest_season") or "season_0"
    week = normalize_period(
        request.args.get("week") or league_data.get("latest_week") or "week_1"
    )

    season = season if str(season).startswith("season_") else f"season_{season}"
    week = normalize_period(week)

    try:
        base_path = os.path.join(app.config['UPLOAD_FOLDER'], league, season, week)
        filepath  = os.path.join(base_path, "passing.json")

        players = []
        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
            players = data.get("playerPassingStatInfoList", [])

        # team names
        teams = {}
        root_dir = os.path.join(app.config['UPLOAD_FOLDER'], league)
        team_map_path = resolve_league_file(root_dir, season, "team_map.json")
        if os.path.exists(team_map_path):
            with open(team_map_path, "r", encoding="utf-8") as tf:
                teams = json.load(tf)
        for p in players:
            team_id = str(p.get("teamId"))
            p["team"] = teams.get(team_id, {}).get("name", "Unknown")

        # ⭐ ADD THIS: enrich with position + jersey from the roster
        try:
            enrich_with_pos_jersey_for_season(players, league, season)
        except Exception as e:
            app.logger.warning("enrich_with_pos_jersey failed: %s", e)

    except FileNotFoundError:
        app.logger.warning(f"Passing file not found: {filepath}")
        players = []
    except Exception as e:
        app.logger.exception(f"❌ Error loading stats: {e}")
        players = []

    prev_week, next_week = get_prev_next_week(league, season, week)

    return render_template("stats.html",
                           players=players,
                           season=season,
                           week=week,
                           league=league,
                           prev_week=prev_week,
                           next_week=next_week)


@app.route('/receiving')
def show_receiving_stats():
    league = request.args.get("league")

    if not league_data.get("latest_season") or not league_data.get("latest_week"):
        get_latest_season_week()

    # Fix folder names
    season = request.args.get("season") or league_data.get("latest_season") or "season_0"
    week = normalize_period(
        request.args.get("week") or league_data.get("latest_week") or "week_1"
    )

    season = season if str(season).startswith("season_") else f"season_{season}"
    week = normalize_period(week)

    print(f"league: {league}")
    print(f"season: {season}")
    print(f"week: {week}")

    if not league or not season or not week:
        return "Missing league, season, or week", 400

    try:
        base_path = os.path.join(app.config['UPLOAD_FOLDER'], league, season, week)
        filepath = os.path.join(base_path, "receiving.json")

        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
            players = data.get("playerReceivingStatInfoList", [])

        # Load team names
        root_dir = os.path.join(app.config['UPLOAD_FOLDER'], league)
        team_map_path = resolve_league_file(root_dir, season, "team_map.json")
        teams = {}
        if os.path.exists(team_map_path):
            with open(team_map_path, "r", encoding="utf-8") as f:
                teams = json.load(f)

        # Inject team name into each player
        for p in players:
            team_id = str(p.get("teamId"))
            team_info = teams.get(team_id, {})
            p["team"] = team_info.get("name", "Unknown")

        # Fill jerseyNum + position from roster data
        try:
            enrich_with_pos_jersey_for_season(players, league, season)
        except Exception as e:
            print(f"enrich_with_pos_jersey failed: {e}")

    except Exception as e:
        print(f"❌ Error loading receiving stats: {e}")
        players = []

    prev_week, next_week = get_prev_next_week(league, season, week)

    return render_template("receiving.html",
                           players=players,
                           season=season,
                           week=week,
                           league=league,
                           prev_week=prev_week,
                           next_week=next_week
                           )


@app.route('/rushing')
def show_rushing_stats():
    league = request.args.get("league")

    if not league_data.get("latest_season") or not league_data.get("latest_week"):
        get_latest_season_week()

    season = request.args.get("season") or league_data.get("latest_season") or "season_0"
    week = normalize_period(
        request.args.get("week") or league_data.get("latest_week") or "week_1"
    )

    season = season if str(season).startswith("season_") else f"season_{season}"
    week = normalize_period(week)

    print(f"league: {league}")
    print(f"season: {season}")
    print(f"week: {week}")

    if not league or not season or not week:
        return "Missing league, season, or week", 400

    try:
        base_path = os.path.join(app.config['UPLOAD_FOLDER'], league, season, week)
        filepath = os.path.join(base_path, "parsed_rushing.json")

        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
            # works for both list and dict outputs:
            players = data if isinstance(data, list) else data.get("playerRushingStatInfoList", [])

        # Load team names
        root_dir = os.path.join(app.config['UPLOAD_FOLDER'], league)
        team_map_path = resolve_league_file(root_dir, season, "team_map.json")
        teams = {}
        if os.path.exists(team_map_path):
            with open(team_map_path, "r", encoding="utf-8") as f:
                teams = json.load(f)

        # Inject team name into each player
        for p in players:
            team_id = str(p.get("teamId"))
            team_info = teams.get(team_id, {})
            p["team"] = team_info.get("name", "Unknown")

    except Exception as e:
        print(f"❌ Error loading rushing stats: {e}")
        players = []

    # Fill jerseyNum + position from roster data
    try:
        enrich_with_pos_jersey_for_season(players, league, season)
    except Exception as e:
        print(f"enrich_with_pos_jersey failed: {e}")

    prev_week, next_week = get_prev_next_week(league, season, week)

    return render_template("rushing.html",
                           players=players,
                           season=season,
                           week=week,
                           league=league,
                           prev_week=prev_week,
                           next_week=next_week
                           )

@app.route('/defense')
def show_defense_stats():
    league = request.args.get("league")

    if not league_data.get("latest_season") or not league_data.get("latest_week"):
        get_latest_season_week()

    season = request.args.get("season") or league_data.get("latest_season") or "season_0"
    week = normalize_period(
        request.args.get("week") or league_data.get("latest_week") or "week_1"
    )

    season = season if str(season).startswith("season_") else f"season_{season}"
    week = normalize_period(week)

    if not league or not season or not week:
        return "Missing league, season, or week", 400

    try:
        base_path = os.path.join(app.config['UPLOAD_FOLDER'], league, season, week)

        # Prefer parsed output if present
        parsed_path = os.path.join(base_path, "parsed_defense.json")
        raw_path    = os.path.join(base_path, "defense.json")

        players = []
        if os.path.exists(parsed_path):
            with open(parsed_path, "r", encoding="utf-8") as f:
                players = json.load(f) or []
        elif os.path.exists(raw_path):
            with open(raw_path, "r", encoding="utf-8") as f:
                data = json.load(f) or {}
                players = data.get("playerDefensiveStatInfoList", []) or []
        else:
            players = []

        # Enrich with position via roster index (defense payload lacks pos)
        idx = load_roster_index(league, season)
        rplayers = idx.get("players", [])

        # Build fast lookups from roster -> position and jersey
        pos_by_roster = {}
        pos_by_pid = {}
        pos_by_name_team = {}

        jersey_by_roster = {}
        jersey_by_pid = {}
        jersey_by_name_team = {}

        for rp in rplayers:
            raw = rp.get("_raw") or {}
            pos = rp.get("pos") or rp.get("position") or raw.get("position") or raw.get("pos")

            jersey = (
                    rp.get("jerseyNum") or raw.get("jerseyNum")
                    or raw.get("uniformNumber") or raw.get("jerseyNumber")
                    or raw.get("jersey") or raw.get("number")
            )

            rid = str(raw.get("rosterId") or raw.get("id") or "")
            pid = str(raw.get("playerId") or "")
            name = (rp.get("name") or raw.get("fullName") or raw.get("playerName"))
            tid = str(rp.get("teamId") or raw.get("teamId") or raw.get("team") or "")

            if pos:
                if rid: pos_by_roster[rid] = pos
                if pid: pos_by_pid[pid] = pos
                if name and tid: pos_by_name_team[(name, tid)] = pos

            if jersey not in (None, "", -1):
                if rid: jersey_by_roster[rid] = jersey
                if pid: jersey_by_pid[pid] = jersey
                if name and tid: jersey_by_name_team[(name, tid)] = jersey

        # Fill missing position/jersey on defense rows
        for p in players:
            if not (p.get("position") or p.get("pos")):
                rid = str(p.get("rosterId") or p.get("playerId") or p.get("id") or "")
                pid = str(p.get("playerId") or "")
                name = p.get("playerName") or p.get("fullName") or p.get("name")
                tid = str(p.get("teamId") or p.get("team") or "")
                pos = (pos_by_roster.get(rid)
                       or pos_by_pid.get(pid)
                       or pos_by_name_team.get((name, tid)))
                if pos:
                    p["position"] = pos

            if not p.get("jerseyNum"):
                rid = str(p.get("rosterId") or p.get("playerId") or p.get("id") or "")
                pid = str(p.get("playerId") or "")
                name = p.get("playerName") or p.get("fullName") or p.get("name")
                tid = str(p.get("teamId") or p.get("team") or "")
                jersey = (jersey_by_roster.get(rid)
                          or jersey_by_pid.get(pid)
                          or jersey_by_name_team.get((name, tid)))
                if jersey not in (None, "", -1):
                    p["jerseyNum"] = jersey  # enables jersey_num(p)

        # Load team names
        teams = {}
        root_dir = os.path.join(app.config['UPLOAD_FOLDER'], league)
        team_map_path = resolve_league_file(root_dir, season, "team_map.json")
        if os.path.exists(team_map_path):
            with open(team_map_path, "r", encoding="utf-8") as f:
                teams = json.load(f)

        # Inject team display name
        for p in players:
            team_id = str(p.get("teamId"))
            p["team"] = (teams.get(team_id, {}) or {}).get("name", "Unknown")

    except Exception as e:
        print(f"❌ Error loading defensive stats: {e}")
        players = []

    prev_week, next_week = get_prev_next_week(league, season, week)

    return render_template("defense.html",
                           players=players,
                           season=season,
                           week=week,
                           league=league,
                           prev_week=prev_week,
                           next_week=next_week)


def load_standings_map(league_id: str, season: str | None = None) -> dict[str, dict]:
    """
    Merge raw standings.json (rich fields) with parsed_standings.json (your summary).
    Raw adds fields like offPassYdsRank/defTotalYdsRank/tODiff, parsed adds wins/seed/etc.
    """
    root = os.path.join(app.config['UPLOAD_FOLDER'], league_id)

    def _load(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return None

    def _index_items(data):
        if not data:
            return {}
        if isinstance(data, dict):
            items = (data.get("standings") or
                     data.get("teamStandingInfoList") or
                     data.get("teams") or
                     data.get("items") or [])
        elif isinstance(data, list):
            items = data
        else:
            items = []
        out = {}
        for it in items:
            if isinstance(it, dict):
                tid = str(it.get("teamId") or it.get("id") or "")
                if tid:
                    out[tid] = it
        return out

    raw_path = resolve_league_file(root, season, "standings.json")
    parsed_path = resolve_league_file(root, season, "parsed_standings.json")

    raw_idx    = _index_items(_load(raw_path))       # has off*/def*/pts*Rank/tODiff/etc
    parsed_idx = _index_items(_load(parsed_path))    # has wins/losses/pct/seed/rank/etc

    if not raw_idx and not parsed_idx:
        # last-ditch: also check league files if someone saved teamStandingInfoList there
        for fn in ("parsed_league_info.json", "league.json"):
            fall_idx = _index_items(_load(resolve_league_file(root, season, fn)))
            if fall_idx:
                return fall_idx
        return {}

    # Prefer parsed as the base (keeps your simplified fields), then enrich with raw
    merged = dict(parsed_idx)
    for tid, raw_row in raw_idx.items():
        if tid in merged:
            merged[tid] = {**raw_row, **merged[tid]}  # raw brings extra keys, parsed can override basics
        else:
            merged[tid] = raw_row

    return merged

def fmt_cap(v):
    try:
        return f"{int(v)/1_000_000:.1f} M"
    except Exception:
        return "N/A"

def _fix_overflow_cap(v):
    # handle occasional unsigned overflow coming from exports
    try:
        iv = int(str(v))
        return iv - 4_294_967_296 if iv > 2_000_000_000 else iv
    except Exception:
        return v

def fmt_signed(n):
    try:
        v = int(n)
        return f"+{v}" if v > 0 else str(v)
    except Exception:
        return "—"

@app.route("/rookies")
def rookie_preseason_stats():
    league = request.args.get("league") or league_data.get("latest_league") or "1886931"
    season = request.args.get("season") or league_data.get("latest_season") or "season_0"

    season = season if str(season).startswith("season_") else f"season_{season}"

    # Preseason Week 4 is cut week, so use real preseason game weeks
    preseason_weeks = ["pre_1", "pre_2", "pre_3"]

    # Load roster index
    roster_index = load_roster_index(league)
    roster_players = roster_index.get("players", [])

    rookie_lookup = {}

    def player_key_from_roster(p):
        raw = p.get("_raw") or {}
        return str(
            raw.get("rosterId")
            or raw.get("playerId")
            or p.get("rosterId")
            or p.get("playerId")
            or f"{p.get('name')}_{p.get('teamId')}"
        )

    # Build rookie lookup from rosters
    for p in roster_players:
        raw = p.get("_raw") or {}

        def first_present(*values):
            """
            Return the first value that is not None and not blank.
            Important: keep 0, because yearsPro=0 means rookie.
            """
            for v in values:
                if v is not None and str(v).strip() != "":
                    return v
            return None

        years_pro = first_present(
            p.get("yearsPro"),
            raw.get("yearsPro"),
            p.get("proYears"),
            raw.get("proYears"),
            p.get("years"),
            raw.get("years"),
        )

        rookie_year = first_present(
            p.get("rookieYear"),
            raw.get("rookieYear"),
        )

        is_rookie = False

        try:
            is_rookie = int(years_pro) == 0
        except Exception:
            # fallback if yearsPro is missing but rookieYear exists
            try:
                is_rookie = int(rookie_year) >= 2025
            except Exception:
                is_rookie = False

        if is_rookie:
            key = player_key_from_roster(p)
            rookie_lookup[key] = {
                "key": key,
                "name": (
                    p.get("name")
                    or p.get("fullName")
                    or p.get("playerName")
                    or f"{p.get('firstName', '')} {p.get('lastName', '')}".strip()
                    or "Unknown"
                ),
                "teamId": str(p.get("teamId") or raw.get("teamId") or ""),
                "pos": p.get("pos") or p.get("position") or raw.get("position") or "",
                "jersey": p.get("jerseyNum") or raw.get("jerseyNum") or "",
            }

    # Load team names
    team_map_path = os.path.join(app.config["UPLOAD_FOLDER"], league, "team_map.json")
    team_map = {}
    if os.path.exists(team_map_path):
        with open(team_map_path, "r", encoding="utf-8") as f:
            team_map = json.load(f)

    def team_name(team_id):
        return (team_map.get(str(team_id), {}) or {}).get("name", "Unknown")

    def stat_player_key(row):
        return str(
            row.get("rosterId")
            or row.get("playerId")
            or row.get("id")
            or f"{row.get('playerName') or row.get('name')}_{row.get('teamId')}"
        )

    leaders = {}

    def ensure_player(key, row):
        info = rookie_lookup.get(key)
        if not info:
            return None

        if key not in leaders:
            leaders[key] = {
                "name": info["name"],
                "team": team_name(info["teamId"]),
                "pos": info["pos"],
                "jersey": info["jersey"],
                "passYds": 0,
                "passTDs": 0,
                "passINTs": 0,
                "rushYds": 0,
                "rushTDs": 0,
                "recYds": 0,
                "recTDs": 0,
                "tackles": 0,
                "sacks": 0,
                "ints": 0,
                "totalYds": 0,
                "totalTDs": 0,
            }

        return leaders[key]

    for week in preseason_weeks:
        base_path = os.path.join(app.config["UPLOAD_FOLDER"], league, season, week)

        # Passing
        passing_path = os.path.join(base_path, "passing.json")
        if os.path.exists(passing_path):
            with open(passing_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            for row in data.get("playerPassingStatInfoList", []) or []:
                key = stat_player_key(row)
                player = ensure_player(key, row)
                if not player:
                    continue

                player["passYds"] += int(row.get("passYds") or 0)
                player["passTDs"] += int(row.get("passTDs") or 0)
                player["passINTs"] += int(row.get("passINTs") or 0)
                player["totalYds"] += int(row.get("passYds") or 0)
                player["totalTDs"] += int(row.get("passTDs") or 0)

        # Rushing
        rushing_path = os.path.join(base_path, "parsed_rushing.json")
        if os.path.exists(rushing_path):
            with open(rushing_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            rows = data if isinstance(data, list) else data.get("playerRushingStatInfoList", [])
            for row in rows or []:
                key = stat_player_key(row)
                player = ensure_player(key, row)
                if not player:
                    continue

                yds = int(row.get("rushYds") or row.get("yards") or row.get("yds") or 0)
                tds = int(row.get("rushTDs") or row.get("td") or row.get("tds") or 0)

                player["rushYds"] += yds
                player["rushTDs"] += tds
                player["totalYds"] += yds
                player["totalTDs"] += tds

        # Receiving
        receiving_path = os.path.join(base_path, "receiving.json")
        if os.path.exists(receiving_path):
            with open(receiving_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            for row in data.get("playerReceivingStatInfoList", []) or []:
                key = stat_player_key(row)
                player = ensure_player(key, row)
                if not player:
                    continue

                yds = int(row.get("recYds") or row.get("receivingYds") or row.get("yards") or 0)
                tds = int(row.get("recTDs") or row.get("recTds") or row.get("tds") or 0)

                player["recYds"] += yds
                player["recTDs"] += tds
                player["totalYds"] += yds
                player["totalTDs"] += tds

        # Defense
        defense_path = os.path.join(base_path, "parsed_defense.json")
        if os.path.exists(defense_path):
            with open(defense_path, "r", encoding="utf-8") as f:
                rows = json.load(f) or []
            for row in rows:
                key = stat_player_key(row)
                player = ensure_player(key, row)
                if not player:
                    continue

                player["tackles"] += int(row.get("tackles") or 0)
                player["sacks"] += float(row.get("sacks") or 0)
                player["ints"] += int(row.get("ints") or 0)

    rookie_rows = list(leaders.values())

    # Main ranking: total yards + TDs for offense, plus defensive impact
    rookie_rows.sort(
        key=lambda p: (
            p["totalTDs"],
            p["totalYds"],
            p["sacks"],
            p["ints"],
            p["tackles"]
        ),
        reverse=True
    )

    return render_template(
        "rookies.html",
        league=league,
        season=season,
        weeks=preseason_weeks,
        rookies=rookie_rows
    )

@app.route("/teams")
def show_teams():
    league_id = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID
    season = request.args.get("season") or league_data.get("latest_season")

    root = os.path.join(app.config["UPLOAD_FOLDER"], str(league_id))
    path = resolve_league_file(root, season, "parsed_league_info.json")

    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print(f"⚠️ Error loading league info: {e}")
        return "League info not found", 404

    calendar_year = data.get("calendarYear", "Unknown")
    teams = data.get("leagueTeamInfoList", []) or data.get("teamInfoList", [])

    standings = load_standings_map(league_id, season)

    team_map_path = resolve_league_file(root, season, "team_map.json")
    team_map = {}

    if os.path.exists(team_map_path):
        with open(team_map_path, "r", encoding="utf-8") as f:
            team_map = json.load(f)

    # Enrich each team row with cap + standings + user fields
    for team in teams:
        tid = str(team.get("teamId") or team.get("id") or "")
        # Primary: match by teamId
        S = standings.get(tid)

        # Fallbacks when IDs don't match across files
        if not S:
            name = (team.get("name") or team.get("teamName") or "").strip().lower()
            abbr = (team.get("abbr") or team.get("teamAbbr") or "").strip().lower()

            # try exact name match
            S = next(
                (row for row in standings.values()
                 if (str(row.get("teamName") or row.get("name") or "").strip().lower() == name)),
                None
            ) or next(
                # try abbr match if available
                (row for row in standings.values()
                 if (str(row.get("teamAbbr") or row.get("abbr") or "").strip().lower() == abbr and abbr)),
                None
            )

        if not S:
            S = {}  # keep the rest of your code working

        info = team_map.get(tid, {}) if isinstance(team_map, dict) else {}

        # Cap formatting: prefer league row, fall back to standings (S)
        capRoom_raw = team.get("capRoom")
        capAvailable_raw = team.get("capAvailable")
        capSpent_raw = team.get("capSpent")

        if capRoom_raw in (None, "", "N/A"):      capRoom_raw = S.get("capRoom")
        if capAvailable_raw in (None, "", "N/A"): capAvailable_raw = S.get("capAvailable")
        if capSpent_raw in (None, "", "N/A"):     capSpent_raw = S.get("capSpent")

        capRoom = _fix_overflow_cap(capRoom_raw)
        capAvailable = _fix_overflow_cap(capAvailable_raw)
        capSpent = _fix_overflow_cap(capSpent_raw)

        team["capRoomFormatted"] = fmt_cap(capRoom)
        team["capAvailableFormatted"] = fmt_cap(capAvailable)
        team["capSpentFormatted"] = fmt_cap(capSpent)

        # ✅ User/Owner from team_map.json (not from league row)
        team["user"] = (
            info.get("userName")
            or info.get("ownerName")
            or info.get("displayName")
            or info.get("user")         # extra fallback
            or "CPU"
        )

        # Ranks / yards / points / TO diff from standings
        for k in (
                "defPassYds", "defPassYdsRank",
                "defRushYds", "defRushYdsRank",
                "defTotalYds", "defTotalYdsRank",
                "offPassYds", "offPassYdsRank",
                "offRushYds", "offRushYdsRank",
                "offTotalYds", "offTotalYdsRank",
                "ptsAgainstRank", "ptsForRank",
                "tODiff"
        ):
            team[k] = S.get(k)

        team["tODiffPretty"] = fmt_signed(team.get("tODiff"))

        # # debug print statements for the keys
        # if tid not in standings and S:
        #     print(f"ℹ️ ID mismatch resolved by name/abbr: {team.get('name')} (league tid={tid}) "
        #           f"→ standings tid={S.get('teamId')}")
        # if S:
        #     print("Sample standings keys:", sorted(S.keys()))

    # Sort by teamOvr (highest first)
    try:
        teams.sort(key=lambda x: int(x.get("teamOvr", 0)), reverse=True)
    except Exception as e:
        print(f"⚠️ Error sorting by teamOvr: {e}")

    return render_template("teams.html", calendar_year=calendar_year, teams=teams)

def format_cap(value):
    try:
        return f"{round(int(value)/1_000_000, 1)} M"
    except:
        return "N/A"


# ===== ROSTERS =====

INJURY_TYPES = {
    0: "Healthy",
    31: "Foot Fracture",
    59: "Dislocated Knee",
    79: "Broken Tibia",
    85: "Broken Ribs",
    86: "Broken Collarbone",
    87: "Torn Pectoral",
    # …add more as needed, Madden uses a bunch of IDs
}

@app.template_global()
def injury_name(code):
    try:
        code_int = int(code)
    except Exception:
        return str(code) if code is not None else "Injured"

    # ✅ Return mapped name if available, else the raw number
    return INJURY_TYPES.get(code_int, str(code_int))


# cache to avoid re-parsing huge files on every request
_roster_cache = {}  # {league_id: {"mtime": float, "players": [...], "positions": set()}}

def _normalize_player(p: dict) -> dict:
    def g(*keys, default=None):
        for k in keys:
            if k in p and p[k] is not None:
                return p[k]
        return default

    first = g("firstName", "first_name", default="")
    last  = g("lastName", "last_name", default="")
    name  = (first + " " + last).strip() or g("fullName", "name", default="Unknown")

    team_id = str(g("teamId", "teamID", "team", default=""))
    pos     = g("position", "pos", default="UNK")

    jersey  = g("jerseyNum", "uniformNumber", "jerseyNumber", "jersey", "number", default=None)

    ovr = g("overallRating", "ovr", "overall", "playerBestOvr", "playerSchemeOvr", default=0)
    age = g("age", default=None)
    dev = g("devTrait", "developmentTrait", "dev", default=None)

    speed = g("speedRating", "spd", "speed", default=None)
    acc   = g("accelerationRating", "accelRating", "acc", default=None)
    agi   = g("agilityRating", "agi", "agility", default=None)
    strn  = g("strengthRating", "str", "strength", default=None)
    awa   = g("awarenessRating", "awareRating", "awr", default=None)

    thp   = g("throwPowerRating", "throwPower", default=None)
    tha   = g("throwAccRating", "throwAccuracy", "throwAccuracyShort",
              "throwAccShortRating", "throwAccMidRating", "throwAccDeepRating",
              "throwAccShort", "throwAccMid", "throwAccDeep", default=None)

    cat   = g("catching", "catchRating", "catchingRating", default=None)
    cit   = g("catchInTraffic", "cITRating", "catchInTrafficRating", default=None)
    spc   = g("spectacularCatch", "specCatchRating", "spectacularCatchRating", default=None)
    car   = g("carrying", "carryRating", "carryingRating", default=None)
    btk   = g("breakTackleRating", "breakTackle", default=None)

    tak   = g("tackleRating", "tackle", default=None)
    bsh   = g("blockSheddingRating", "blockShedRating", "blockShed", default=None)
    pmv   = g("powerMovesRating", "powerMoves", default=None)
    fmv   = g("finesseMovesRating", "finesseMoves", default=None)
    prc   = g("playRecognitionRating", "playRecRating", "playRec", default=None)
    mcv   = g("manCoverageRating", "manCoverRating", "man", default=None)
    zcv   = g("zoneCoverageRating", "zoneCoverRating", "zone", default=None)
    prs   = g("pressRating", "press", default=None)

    pbk   = g("passBlockRating", "passBlockPowerRating", "passBlockFinesseRating", "pbk", default=None)
    rbk   = g("runBlockRating", "runBlockPowerRating", "runBlockFinesseRating", "rbk", default=None)
    ibl   = g("impactBlocking", "impactBlockRating", "impactBlock", default=None)

    kpw   = g("kickPowerRating", "kickPower", "kpw", default=None)
    kac   = g("kickAccRating", "kickAccuracy", "kac", default=None)

    try:
        ovr = int(ovr)
    except Exception:
        ovr = ovr or 0

    # 🩹 Injury fields (various possible keys from Companion exports)
    inj_len = g("injuryLength", "injuryWeeks", "injury_len", "injury_weeks", default=0)
    inj_type = g("injuryType", "injury", "injuryDesc", "injury_desc", default=None)
    try:
        inj_len_int = int(str(inj_len).strip())
    except Exception:
        inj_len_int = 0

    return {
        "name": name, "teamId": team_id, "pos": pos, "ovr": ovr,
        "jerseyNum": jersey,
        "_raw": p,

        "age": age, "dev": dev,
        "spd": speed, "acc": acc, "agi": agi, "str": strn, "awr": awa,
        "thp": thp, "tha": tha, "cth": cat, "cit": cit, "spc": spc,
        "car": car, "btk": btk,
        "tak": tak, "bsh": bsh, "pmv": pmv, "fmv": fmv, "prc": prc, "mcv": mcv, "zcv": zcv, "prs": prs,
        "pbk": pbk, "rbk": rbk, "ibl": ibl,
        "kpw": kpw, "kac": kac,

        "injuryLength": inj_len_int,  # integer weeks
        "injuryType": inj_type,  # text if present
        "isInjured": inj_len_int > 0,  # handy boolean for templates
    }

def normalize_roster_team_ids(players, league_id, team_map_path):
    """
    Translate roster-team IDs into league/schedule team IDs.

    Madden can expose two team-ID namespaces. For this franchise the
    roster IDs are +131072 from the league/schedule IDs.

    Detect the offset dynamically so we do not depend on a hardcoded value.
    """
    try:
        if not players or not os.path.exists(team_map_path):
            return players

        with open(team_map_path, "r", encoding="utf-8") as f:
            team_map = json.load(f) or {}

        league_ids = sorted(
            int(x)
            for x in team_map.keys()
            if str(x).isdigit()
        )

        roster_ids = sorted({
            int(p.get("teamId"))
            for p in players
            if str(p.get("teamId") or "").isdigit()
        })

        # Only attempt translation when both sides look like complete NFL sets.
        if len(league_ids) < 32 or len(roster_ids) < 32:
            return players

        # With matching namespaces, the sorted IDs have the same structure.
        offset = roster_ids[0] - league_ids[0]

        translated_league_ids = {
            rid - offset for rid in roster_ids
        }

        # Validate before applying anything.
        if not set(league_ids).issubset(translated_league_ids):
            app.logger.warning(
                "Roster team-ID translation rejected: offset=%s",
                offset
            )
            return players

        app.logger.info(
            "Roster team-ID namespace detected: offset=%s",
            offset
        )

        valid_league_ids = set(league_ids)

        for player in players:
            value = player.get("teamId")

            try:
                roster_tid = int(value)
            except (TypeError, ValueError):
                continue

            league_tid = roster_tid - offset

            if league_tid in valid_league_ids:
                player["teamId"] = str(league_tid)

        return players

    except Exception as e:
        app.logger.warning("Roster team-ID normalization failed: %s", e)
        return players


def load_roster_index(league_id: str, season: str | None = None) -> dict:
    """
    Load/normalize a roster for either the live season or an archived season.

    Historical seasons intentionally do NOT fall back to the current/global
    roster.  If the old snapshot predates v7 and has no roster, return an empty
    roster rather than attaching the wrong players/jerseys to historical stats.
    """
    league_id = str(league_id)
    root = os.path.join(app.config['UPLOAD_FOLDER'], league_id)
    requested_season = str(season or "")

    latest_league = str(league_data.get("latest_league") or "")
    latest_season = str(league_data.get("latest_season") or "")
    historical = (
        requested_season.startswith("season_")
        and not (league_id == latest_league and requested_season == latest_season)
        and final_snapshot_exists(root, requested_season)
    )

    if historical:
        base = final_snapshot_folder(root, requested_season)
    else:
        base = os.path.join(root, "season_global", "week_global")

    path_candidates = [
        os.path.join(base, "parsed_rosters.json"),
        os.path.join(base, "rosters.json"),
    ]
    roster_path = next((path for path in path_candidates if os.path.exists(path)), None)
    if not roster_path:
        return {"players": [], "positions": set()}

    mtime = os.path.getmtime(roster_path)
    cache_key = f"{league_id}|{requested_season or '__live__'}|{roster_path}"
    cached = _roster_cache.get(cache_key)
    if cached and cached["mtime"] == mtime:
        return cached

    try:
        with open(roster_path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        app.logger.error("⚠️ Corrupted roster file %s: %s", roster_path, e)
        return {"players": [], "positions": set()}

    players_raw = _extract_roster_players(raw)
    players = [_normalize_player(player) for player in players_raw]

    if historical:
        team_map_path = os.path.join(base, "team_map.json")
    else:
        team_map_path = os.path.join(root, "team_map.json")

    players = normalize_roster_team_ids(
        players,
        league_id,
        team_map_path
    )

    positions = {player["pos"] for player in players if player.get("pos")}
    out = {
        "players": players,
        "positions": positions,
        "mtime": mtime,
        "source": roster_path,
    }
    _roster_cache[cache_key] = out
    return out

def load_team_ovr_by_id(league_id: str) -> dict[str, int]:
    """
    Returns {teamId(str): teamOvr(int)} from parsed_league_info.json.
    Falls back gracefully if the file/keys don't exist.
    """
    base = os.path.join(app.config['UPLOAD_FOLDER'], league_id, "season_global", "week_global")
    path = os.path.join(base, "parsed_league_info.json")
    ovr_map: dict[str, int] = {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f) or {}
        teams = (
            data.get("leagueTeamInfoList")
            or data.get("teamInfoList")
            or data.get("teams")
            or []
        )
        for t in teams:
            tid = str(t.get("teamId") or t.get("id") or "")
            ovr = (
                t.get("teamOvr")
                or t.get("teamOverall")
                or t.get("ovr")
                or t.get("overall")
            )
            if tid:
                try:
                    ovr_map[tid] = int(ovr)
                except Exception:
                    # keep as-is if it can't be coerced
                    ovr_map[tid] = ovr
    except Exception as e:
        print("⚠️ load_team_ovr_by_id: couldn't read parsed_league_info.json:", e)
    return ovr_map

# Position → columns to show (tweak freely)
POSITION_COLUMNS = {
    "QB":  ["name","pos","ovr","age","dev","thp","tha","awr","spd","acc"],
    "HB":  ["name","pos","ovr","age","dev","spd","acc","agi","car","btk","cth"],
    "FB":  ["name","pos","ovr","age","dev","spd","str","car","ibl","rbk"],
    "WR":  ["name","pos","ovr","age","dev","spd","acc","agi","cth","cit","spc"],
    "TE":  ["name","pos","ovr","age","dev","spd","str","cth","cit","rbk","ibl"],
    "LT":  ["name","pos","ovr","age","dev","str","pbk","rbk","ibl","awr"],
    "LG":  ["name","pos","ovr","age","dev","str","pbk","rbk","ibl","awr"],
    "C":   ["name","pos","ovr","age","dev","str","pbk","rbk","ibl","awr"],
    "RG":  ["name","pos","ovr","age","dev","str","pbk","rbk","ibl","awr"],
    "RT":  ["name","pos","ovr","age","dev","str","pbk","rbk","ibl","awr"],
    "LE":  ["name","pos","ovr","age","dev","spd","pmv","fmv","bsh","prc"],
    "RE":  ["name","pos","ovr","age","dev","spd","pmv","fmv","bsh","prc"],
    "DT":  ["name","pos","ovr","age","dev","str","pmv","fmv","bsh","prc"],
    "LOLB":["name","pos","ovr","age","dev","spd","pmv","fmv","bsh","prc","tak"],
    "MLB": ["name","pos","ovr","age","dev","spd","tak","prc","bsh","awr"],
    "ROLB":["name","pos","ovr","age","dev","spd","pmv","fmv","bsh","prc","tak"],
    "CB":  ["name","pos","ovr","age","dev","spd","mcv","zcv","prs","prc"],
    "FS":  ["name","pos","ovr","age","dev","spd","zcv","mcv","prc","tak"],
    "SS":  ["name","pos","ovr","age","dev","spd","zcv","mcv","prc","tak"],
    "K":   ["name","pos","ovr","age","dev","kpw","kac"],   # if you later add keys
    "P":   ["name","pos","ovr","age","dev","kpw","kac"],
}

# default when "Overall" is selected
OVERALL_COLUMNS = ["name","pos","ovr","age","dev","spd","acc","agi","str","awr"]

# human labels for the table header
COLUMN_LABELS = {
    "name":"Player", "pos":"Pos", "ovr":"OVR", "age":"Age", "dev":"Dev",
    "spd":"SPD","acc":"ACC","agi":"AGI","str":"STR","awr":"AWR",
    "thp":"THP","tha":"THA","cth":"CTH","cit":"CIT","spc":"SPC",
    "car":"CAR","btk":"BTK","tak":"TAK","bsh":"BSH","pmv":"PMV","fmv":"FMV",
    "prc":"PRC","mcv":"MCV","zcv":"ZCV","prs":"PRS","pbk":"PBK","rbk":"RBK","ibl":"IBL",
    "kpw":"KPW","kac":"KAC"
}


# dev trait template
DEV_LABELS = {0: "Normal", 1: "Star", 2: "Superstar", 3: "X-Factor"}

@app.route("/rosters")
def rosters():
    league = request.args.get("league") or league_data.get("latest_league") or "1886931"
    team   = request.args.get("team", "NFL")
    pos    = request.args.get("pos", "ALL")
    page   = max(int(request.args.get("page", 1)), 1)
    per    = max(int(request.args.get("per", 100)), 10)

    # load players + positions
    idx = load_roster_index(league)
    all_players = idx["players"]
    positions = ["ALL"] + sorted(list(idx["positions"]))

    league_folder = os.path.join(
        app.config['UPLOAD_FOLDER'],
        league,
        "season_global",
        "week_global"
    )

    parsed_path = os.path.join(league_folder, "parsed_rosters.json")
    if not os.path.exists(parsed_path):
        return "Rosters are still processing, please refresh"

    # --- build valid ids first ---
    team_map_path = os.path.join(app.config['UPLOAD_FOLDER'], league, "team_map.json")
    teams = {}
    if os.path.exists(team_map_path):
        with open(team_map_path, "r", encoding="utf-8") as f:
            teams = json.load(f)

    team_name = None
    team_total_count = None

    team_ovr_by_id = load_team_ovr_by_id(league)

    team_ovr = None
    if team not in ("NFL", "FA"):
        team_ovr = team_ovr_by_id.get(str(team))

    if team not in ("NFL", "FA"):
        team_name = teams.get(str(team), {}).get("name", f"Team {team}")
        team_total_count = sum(1 for p in all_players if str(p.get("teamId")) == str(team))

    valid_team_ids = {str(k) for k in teams.keys()} | {str(i) for i in range(32)}

    # now define the wrapper (bind the set at definition time)
    def is_fa(p, _valid_ids=valid_team_ids):
        return is_free_agent(p, _valid_ids)

    # debug after is_fa exists and valid_team_ids is bound
    fa_buckets = Counter(str(p.get("teamId")) for p in all_players if is_fa(p))
    print("🔎 FA teamId buckets:", fa_buckets)
    print("🔎 Total FAs:", sum(fa_buckets.values()))

    # UI options
    team_options = (
        [{"id": "NFL", "name": "NFL (All Teams)"}, {"id": "FA", "name": "Free Agents"}] +
        [{"id": tid, "name": info.get("name","")} for tid, info in sorted(teams.items(), key=lambda x: x[1].get("name",""))]
    )

    # filtering/sorting/pagination...
    players = list(all_players)
    if team and team != "NFL":
        players = [p for p in players if is_fa(p)] if team == "FA" else [p for p in players if str(p.get("teamId")) == str(team)]
    if pos and pos != "ALL":
        players = [p for p in players if p.get("pos") == pos]
    players.sort(key=sort_key, reverse=True)

    columns = OVERALL_COLUMNS if pos == "ALL" else POSITION_COLUMNS.get(pos, OVERALL_COLUMNS)
    total = len(players); start = (page - 1) * per; end = start + per
    def _dev_to_label(v):
        try: return DEV_LABELS.get(int(v), v)
        except (TypeError, ValueError): return v or ""
    page_players_ui = [ui_player(p, _dev_to_label) for p in players[start:end]]

    for row in page_players_ui:
        row["teamLogo"] = team_logo(row.get("teamId"))

    show_sections = (team == "NFL" and pos == "ALL")
    overall_players_ui = []; free_agents_ui = []; teams_block = []
    if show_sections:
        overall_players_ui = [ui_player(p, _dev_to_label) for p in sorted(all_players, key=sort_key, reverse=True)[:100]]
        fa_list = sorted([p for p in all_players if is_fa(p)], key=sort_key, reverse=True)
        free_agents_ui = [ui_player(p, _dev_to_label) for p in fa_list]

        from collections import defaultdict
        grouped = defaultdict(list)
        for p in all_players:
            if not is_fa(p):
                grouped[str(p.get("teamId"))].append(p)
        for tid, plist in grouped.items():
            plist.sort(key=sort_key, reverse=True)
            tname = teams.get(tid, {}).get("name", f"Team {tid}")
            teams_block.append({"teamId": tid, "teamName": tname,
                                "players": [ui_player(p, _dev_to_label) for p in plist]})
        teams_block.sort(key=lambda t: (t["players"][0].get("ovr") or 0) if t["players"] else 0, reverse=True)

    # show search only on NFL + Overall
    show_search = (team == "NFL" and pos == "ALL")

    # minimal search index (names only is enough for a friendly typeahead)
    search_index = []
    if show_search:
        def _pname(p): return p.get("playerName") or p.get("name") or ""

        search_index = [{"name": _pname(p)} for p in all_players if _pname(p)]

    show_team_logos = (team == "NFL")

    return render_template(
        "rosters.html",
        league=league, team=team, pos=pos,
        positions=positions, teams=team_options,
        columns=columns, column_labels=COLUMN_LABELS,
        players=page_players_ui, total=total, page=page, per=per,
        show_sections=show_sections,
        overall_players=overall_players_ui,
        free_agents=free_agents_ui,
        teams_block=teams_block,
        team_total_count=team_total_count,
        team_name=team_name,
        show_team_logos=show_team_logos,
        show_search=show_search,
        search_index=search_index,
        team_ovr=team_ovr,
    )


def resolve_schedule_team_ids(parsed_schedule: list, league_team_ids) -> dict:
    """Return {schedule ID: league/standings ID}, only for a fully verified namespace.

    Madden can assign schedule IDs a fixed multiple of 131072 away from
    league-info IDs. Never pair IDs with names by sorting incomplete game lists.
    If more than one offset fits, fail closed rather than guess.
    """
    schedule_ids = {
        str(g.get(key))
        for g in parsed_schedule if isinstance(g, dict)
        for key in ("awayTeamId", "homeTeamId")
        if g.get(key) not in (None, "", 0)
    }
    target_ids = {str(tid) for tid in league_team_ids}
    if not schedule_ids or not target_ids:
        return {}
    # Require every schedule ID to resolve; Week 10 includes only 28 of 32 teams.
    candidates = []
    for multiplier in range(-16, 17):
        offset = 131072 * multiplier
        translated = {}
        for sid in schedule_ids:
            try:
                tid = str(int(sid) - offset)
            except (TypeError, ValueError):
                break
            if tid not in target_ids:
                break
            translated[sid] = tid
        if len(translated) == len(schedule_ids):
            candidates.append((offset, translated))
    if len(candidates) == 1:
        return candidates[0][1]
    app.logger.warning(
        "Schedule team ID mapping ambiguous/unavailable: %d candidates for %d IDs",
        len(candidates), len(schedule_ids),
    )
    return {}


def build_schedule_id_fallback_map(league_id: str, parsed_schedule: list, season: str | None = None) -> dict:
    """Map schedule IDs to actual team identities, never by positional zip."""
    root = os.path.join(app.config["UPLOAD_FOLDER"], str(league_id))
    path = resolve_league_file(root, season, "parsed_league_info.json")
    data = _load_json_safe(path) or {}
    teams = (data.get("leagueTeamInfoList") or data.get("teamInfoList") or data.get("teams") or [])
    by_id = {str(t.get("teamId")): t for t in teams if isinstance(t, dict) and t.get("teamId") is not None}
    translation = resolve_schedule_team_ids(parsed_schedule, by_id)
    fallback = {}
    for schedule_id, league_id_key in translation.items():
        team = by_id[league_id_key]
        fallback[schedule_id] = {
            "name": team.get("name") or team.get("teamName") or team.get("nickName") or "",
            "abbr": team.get("abbr") or team.get("abbrName") or team.get("teamAbbr") or "",
            "user": team.get("user") or team.get("userName") or "CPU",
            "teamOvr": team.get("teamOvr"),
            "leagueTeamId": league_id_key,
        }
    return fallback


# Scheduler is Discord-owned; Flask reads a read-only JSON snapshot.
# Configure WURD_GAME_SCHEDULE_FILE identically in bot and Flask .env if needed.
WURD_GAME_SCHEDULE_FILE = Path(os.getenv(
    'WURD_GAME_SCHEDULE_FILE', '/home/pi/projects/time_madden_old/data/game_schedules.json'
))

def _wurd_schedule_aliases(info):
    if not isinstance(info, dict):
        return set()
    aliases = set()
    for key in ('nickName', 'nickname', 'name', 'displayName', 'teamName', 'abbr', 'abbrName', 'teamAbbr'):
        value = info.get(key)
        if value:
            text = str(value).lower()
            aliases.add(re.sub(r'[^a-z0-9]', '', text))
            aliases.add(re.sub(r'[^a-z0-9]', '', text.split()[-1]))
    return aliases - {''}

def _wurd_schedule_actor_names(rec, records, league_id, season, team_map, pair):
    """Infer team ownership from same-season matchup history; never use user order."""
    players = {str(uid) for uid in (rec.get('users') or [])}
    if len(players) != 2:
        return {}
    candidates = {uid: set(pair) for uid in players}
    for other in records.values():
        if not isinstance(other, dict) or str(other.get('league_id')) != str(league_id):
            continue
        if str(other.get('season')) != str(season):
            continue
        names = str(other.get('matchup') or '').lower().split('-')
        if len(names) != 2:
            continue
        ids = []
        for name in names:
            key = re.sub(r'[^a-z0-9]', '', name)
            matches = [str(tid) for tid, info in team_map.items() if key in _wurd_schedule_aliases(info)]
            if len(matches) == 1:
                ids.append(matches[0])
        if len(set(ids)) != 2:
            continue
        for uid in players.intersection(str(u) for u in (other.get('users') or [])):
            candidates[uid].intersection_update(ids)
    a, b = sorted(players)
    assignments = [(x, y) for x in candidates[a] for y in candidates[b] if x != y]
    if len(assignments) != 1:
        return {}
    return {uid: team_map[tid].get('name') or team_map[tid].get('abbr') or ''
            for uid, tid in zip((a, b), assignments[0])}

def _wurd_scheduler_lookup(league_id, season, week, team_map):
    # Older records without season are only considered for the *current* season.
    latest = _load_json_safe(os.path.join(app.config['UPLOAD_FOLDER'], '_latest.json')) or {}
    active = str(latest.get('league')) == str(league_id) and str(latest.get('season')) == str(season)
    records = _load_json_safe(str(WURD_GAME_SCHEDULE_FILE)) or {}
    result = {}
    for rec in records.values():
        if not isinstance(rec, dict):
            continue
        if str(rec.get('league_id') or league_id) != str(league_id):
            continue
        rec_season = rec.get('season')
        if rec_season and str(rec_season) != str(season):
            continue
        if not rec_season and not active:
            continue
        # Support both week_1 and pre_1; legacy records have only the numeric week.
        rec_week = str(rec.get('week') or '')
        if rec_week != str(week).split('_')[-1]:
            continue
        name_parts = str(rec.get('matchup') or '').lower().split('-')
        if len(name_parts) != 2:
            continue
        ids = []
        for name in name_parts:
            key = re.sub(r'[^a-z0-9]', '', name)
            candidates = [str(tid) for tid, info in team_map.items() if key in _wurd_schedule_aliases(info)]
            if len(candidates) != 1:
                break
            ids.append(candidates[0])
        if len(ids) != 2 or ids[0] == ids[1]:
            continue
        pair = frozenset(ids)
        if pair in result:  # Ambiguous duplicate; do not display a possibly wrong kickoff.
            result[pair] = None
            continue
        result[pair] = rec
    return result

@app.route('/schedule')
def show_schedule():
    league_id = request.args.get("league") or league_data.get("latest_league") or "1886931"

    season = request.args.get("season") or league_data.get("latest_season") or "season_0"
    week = normalize_period(
        request.args.get("week") or league_data.get("latest_week") or "week_1"
    )

    season = season if str(season).startswith("season_") else f"season_{season}"
    week = normalize_period(week)

    parsed_schedule = []
    if league_id and season and week:
        schedule_path = os.path.join(
            app.config['UPLOAD_FOLDER'],
            league_id,
            season,
            week,
            "parsed_schedule.json"
        )
        if os.path.exists(schedule_path):
            try:
                with open(schedule_path, encoding="utf-8") as f:
                    parsed_schedule = json.load(f)
            except json.JSONDecodeError:
                print("❌ Failed to parse JSON in schedule file.")

    root_dir = os.path.join(app.config['UPLOAD_FOLDER'], str(league_id))
    league_info = _load_json_safe(resolve_league_file(root_dir, season, "parsed_league_info.json")) or {}
    league_teams = (league_info.get("leagueTeamInfoList") or league_info.get("teamInfoList") or league_info.get("teams") or [])
    canonical_team_map = {
        str(t["teamId"]): {
            "name": t.get("name") or t.get("teamName") or t.get("nickName") or "",
            "abbr": t.get("abbr") or t.get("abbrName") or "",
            "user": t.get("user") or t.get("userName") or "CPU",
        }
        for t in league_teams if isinstance(t, dict) and t.get("teamId") is not None
    }
    # Preserve original game IDs and scores. Add display lookup keys only.
    id_translation = resolve_schedule_team_ids(parsed_schedule, canonical_team_map)
    team_map = dict(canonical_team_map)
    if id_translation:
        for schedule_id, canonical_id in id_translation.items():
            team_map[schedule_id] = dict(canonical_team_map[canonical_id])
    elif parsed_schedule:
        app.logger.warning("Unresolved schedule IDs for %s %s %s", league_id, season, week)

    records = load_team_records(root_dir, season)
    for schedule_id, canonical_id in id_translation.items():
        if canonical_id in records:
            records[schedule_id] = records[canonical_id]

    scheduler_team_map = {sid: team_map[sid] for sid in id_translation}
    scheduler_matchups = _wurd_scheduler_lookup(league_id, season, week, scheduler_team_map)
    actor_records = _load_json_safe(str(WURD_GAME_SCHEDULE_FILE)) or {}

    # Decorate labels (visitor first); choose 'name' or switch to 'abbr'
    prefer = "name"  # change to "abbr" if you want e.g., MIA(15-1)
    for game in parsed_schedule:
        away_id = str(game.get("awayTeamId") or game.get("awayTeam") or game.get("awayId"))
        home_id = str(game.get("homeTeamId") or game.get("homeTeam") or game.get("homeId"))

        game["awayName"] = make_label_with_record(away_id, team_map, records, prefer=prefer)
        game["homeName"] = make_label_with_record(home_id, team_map, records, prefer=prefer)

        game['wurdKickoffDisplay'] = ''
        game['wurdKickoffIso'] = ''
        game['wurdScheduleStatus'] = ''
        game['wurdBroadcastDisplay'] = ''
        game['wurdProposedBy'] = ''
        game['wurdConfirmedBy'] = ''
        game['wurdBroadcastBy'] = ''
        rec = scheduler_matchups.get(frozenset((away_id, home_id)))
        if isinstance(rec, dict):
            kickoff = rec.get('kickoff_utc')
            actor_names = _wurd_schedule_actor_names(rec, actor_records, league_id, season,
                                                     scheduler_team_map, {away_id, home_id})
            history = rec.get('history') or []
            if kickoff:
                for idx in range(len(history) - 1, -1, -1):
                    event = history[idx]
                    if event.get('action') == 'propose' and event.get('kickoff_utc') == kickoff:
                        proposer = str(event.get('by'))
                        game['wurdProposedBy'] = actor_names.get(proposer, 'Unknown team')
                        confirmed = {str(u) for u in (rec.get('confirmed') or [])}
                        if len(confirmed) == 2:
                            for response in reversed(history[idx + 1:]):
                                uid = str(response.get('by'))
                                if response.get('action') == 'confirm' and uid in confirmed and uid != proposer:
                                    game['wurdConfirmedBy'] = actor_names.get(uid, 'Unknown team')
                                    break
                        break
            if kickoff:
                try:
                    from zoneinfo import ZoneInfo
                    from datetime import timezone as _timezone
                    dt = datetime.fromisoformat(str(kickoff).replace('Z', '+00:00'))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=_timezone.utc)
                    az = dt.astimezone(ZoneInfo('America/Phoenix'))
                    game['wurdKickoffDisplay'] = f"{az.strftime('%a, %b')} {az.day}, {az.strftime('%I:%M %p').lstrip('0')} AZ"
                    game['wurdKickoffIso'] = az.isoformat()
                    game['wurdScheduleStatus'] = ('Confirmed' if len(set(rec.get('confirmed', []))) == 2 else ('Expired proposal' if dt <= datetime.now(_timezone.utc) else 'Proposed'))
                    if rec.get('pending_kickoff_utc'):
                        game['wurdScheduleStatus'] += ' • Change pending'
                    advance_info = load_advance_info() or {}
                    advance_raw = advance_info.get('advance_time_iso')
                    if advance_raw:
                        try:
                            advance_dt = datetime.fromisoformat(advance_raw.replace('Z', '+00:00'))
                            if advance_dt.tzinfo is None:
                                advance_dt = advance_dt.replace(tzinfo=ZoneInfo('America/Phoenix'))
                            if dt >= advance_dt:
                                game['wurdScheduleStatus'] += (' • Extension approved' if rec.get('extension_approved_for') == kickoff else ' • Commissioner approval needed')
                        except (ValueError, TypeError):
                            pass
                except (ValueError, TypeError):
                    pass
            broadcasts = rec.get('broadcast') or {}
            players = rec.get('users') or []
            if any(broadcasts.get(str(uid)) is True for uid in players):
                game['wurdBroadcastDisplay'] = 'Broadcast planned'
                game['wurdBroadcastBy'] = ', '.join(sorted(actor_names.get(str(uid), 'Unknown team') for uid in players if broadcasts.get(str(uid)) is True))
            elif players and all(broadcasts.get(str(uid)) is False for uid in players):
                game['wurdBroadcastDisplay'] = 'No broadcast planned'


        # Display the immutable first-completion timestamp recorded by schedule_parser.
        # Keep old completed games blank if they predate timestamp tracking.
        completed_at = game.get("completedAt")
        game["completedDisplay"] = ""
        if completed_at:
            try:
                completed_dt = datetime.fromisoformat(str(completed_at))
                time_text = completed_dt.strftime("%I:%M %p").lstrip("0")
                game["completedDisplay"] = (
                    f"{completed_dt.strftime('%b')} {completed_dt.day}, {completed_dt.year} "
                    f"{time_text} AZ"
                )
            except (TypeError, ValueError):
                # If an unexpected timestamp format ever appears, show the stored
                # value rather than hiding potentially useful completion data.
                game["completedDisplay"] = str(completed_at)

    # ✅ Compute BYE teams once (and hide in playoffs). Include record in BYE label too.
    bye_teams = []

    if str(week).startswith("week_"):
        try:
            week_num = int(str(week).replace("week_", ""))
            if week_num <= 18:
                # Compare a single ID namespace, not unioned schedule/root IDs.
                if id_translation:
                    all_team_ids = set(canonical_team_map)
                    teams_played = set(id_translation.values())
                    bye_team_ids = all_team_ids - teams_played
                    bye_teams = sorted(
                        [make_label_with_record(tid, canonical_team_map, records, prefer=prefer)
                         for tid in bye_team_ids]
                    )
                else:
                    # Unknown ID mapping: a fake 32-team bye list would mislead users.
                    bye_teams = []
        except ValueError:
            print(f"⚠️ Could not parse week value: {week}")

    prev_week, next_week = get_prev_next_week(league_id, season, week)

    return render_template("schedule.html",
                           schedule=parsed_schedule,
                           season=season,
                           week=week,
                           bye_teams=bye_teams,
                           league=league_id,
                           prev_week=prev_week,
                           next_week=next_week,
                           )


@app.route("/standings")
def show_standings():
    try:
        league_id = request.args.get("league") or league_data.get("latest_league") or DEFAULT_LEAGUE_ID

        if not league_data.get("latest_season") or not league_data.get("latest_week"):
            get_latest_season_week()

        season = request.args.get("season") or league_data.get("latest_season")

        root = os.path.join(app.config["UPLOAD_FOLDER"], str(league_id))

        # A final/ snapshot is authoritative only for a historical season.
        # Never let an accidentally-created final/ folder change the behavior
        # of the currently active league/season.
        latest_league = str(league_data.get("latest_league") or "")
        latest_season = str(league_data.get("latest_season") or "")
        is_current_live_season = (
            str(league_id) == latest_league
            and str(season or "") == latest_season
        )
        is_archived_historical = (
            not is_current_live_season
            and final_snapshot_exists(root, season)
        )

        # Archived standings are end-of-regular-season snapshots.
        if request.args.get("week"):
            week = normalize_period(request.args.get("week"))
        elif is_archived_historical:
            week = "week_18"
        else:
            week = normalize_period(league_data.get("latest_week") or "week_1")

        standings_file = resolve_league_file(root, season, "parsed_standings.json")
        team_map_path = resolve_league_file(root, season, "team_map.json")

        teams = []
        divisions = defaultdict(list)
        team_id_to_info = {}

        def safe_int(val):
            try:
                return int(str(val).strip())
            except:
                return 0

        # Load team_map.json
        try:
            with open(team_map_path) as f:
                team_id_to_info = json.load(f)
        except:
            pass

        # Load standings
        if os.path.exists(standings_file):
            with open(standings_file) as f:
                standings_data = json.load(f)
                teams = standings_data.get("standings", [])

            # Update team_map with latest seed/rank
            for team in teams:
                tid = str(team["teamId"])
                info = team_id_to_info.get(tid, {})
                info["rank"] = team.get("rank")
                info["seed"] = team.get("seed")
                team_id_to_info[tid] = info


        # PF/PA source:
        #   * Current preseason: preserve Companion parsed_standings PF/PA.
        #   * Current regular season/playoffs: calculate from saved Weeks 1-18.
        #   * Historical archived season: preserve the archived final PF/PA.
        #
        # Historical schedules can contain stale/force-win results, so an
        # archived season must not have its recovered official PF/PA overwritten.
        is_preseason = str(week).startswith("pre_")
        team_scores = defaultdict(lambda: {"pointsFor": 0, "pointsAgainst": 0})

        if not is_preseason and not is_archived_historical:
            try:
                week_number = int(week.replace("week_", "")) if week.startswith("week_") else int(week)
            except:
                week_number = 0

            # Regular-season standings should exclude playoff scoring.
            score_week_limit = min(week_number, 18)

            for w in range(1, score_week_limit + 1):
                week_folder = os.path.join("uploads", league_id, season, f"week_{w}")
                schedule_path = os.path.join(week_folder, "parsed_schedule.json")

                if os.path.exists(schedule_path):
                    with open(schedule_path) as f:
                        try:
                            weekly_games = json.load(f)
                        except:
                            continue

                        for game in weekly_games:
                            home_id = str(game["homeTeamId"])
                            away_id = str(game["awayTeamId"])
                            home_pts = int(game.get("homeScore", 0))
                            away_pts = int(game.get("awayScore", 0))

                            team_scores[home_id]["pointsFor"] += home_pts
                            team_scores[home_id]["pointsAgainst"] += away_pts

                            team_scores[away_id]["pointsFor"] += away_pts
                            team_scores[away_id]["pointsAgainst"] += home_pts

        # Enhance team data with name, division, and points
        for team in teams:
            tid = str(team["teamId"])
            info = team_id_to_info.get(tid, {})
            team["name"] = info.get("name", "")
            team["divisionName"] = info.get("divisionName", "Unknown Division")

            if is_preseason or is_archived_historical:
                # Preserve PF/PA already stored in parsed_standings.json.
                # For historical seasons these are the recovered official totals.
                team["pointsFor"] = safe_int(team.get("pointsFor"))
                team["pointsAgainst"] = safe_int(team.get("pointsAgainst"))
            else:
                team["pointsFor"] = team_scores[tid]["pointsFor"]
                team["pointsAgainst"] = team_scores[tid]["pointsAgainst"]

            # Clean up streaks that are invalid (e.g., 255 = bugged/unknown)
            try:
                if 200 < int(str(team.get("streak")).strip()) <= 299:
                    team["streak"] = '0'
            except (ValueError, TypeError):
                team["streak"] = '0'

            division_name = team["divisionName"]
            divisions[division_name].append(team)

        # Sort and rank
        teams.sort(key=lambda t: safe_int(t.get("rank")) or 999)
        for div in divisions:
            divisions[div].sort(key=lambda t: safe_int(t.get("rank")) or 999)

        for i, team in enumerate(teams, start=1):
            team["overallRank"] = i

        for div in divisions:
            for i, team in enumerate(divisions[div], start=1):
                team["divisionRank"] = i

        return render_template("standings.html", teams=teams, divisions=divisions)

    except Exception as e:
            import traceback
            error_text = traceback.format_exc()
            print("❌ Standings Error:\n", error_text)
            return f"<pre>{error_text}</pre>", 500

# --- Streamers page ----------------------------------------------------------
@app.route("/streamers")
def streamers_hub():
    league = (request.args.get("league") or "").strip()

    # Try to recover from referrer (?league=... on the previous page)
    if not league and request.referrer:
        try:
            qs = parse_qs(urlparse(request.referrer).query)
            league = (qs.get("league", [None])[0] or "").strip()
        except Exception:
            pass

    # If still missing, auto-pick if there's exactly one league folder
    if not league:
        root = app.config["UPLOAD_FOLDER"]
        leagues = [d for d in os.listdir(root)
                   if os.path.isdir(os.path.join(root, d)) and not d.startswith(".")]
        if len(leagues) == 1:
            league = leagues[0]
        elif len(leagues) > 1:
            # Simple chooser page
            links = "".join(
                f'<li><a href="{url_for("streamers_hub", league=d)}">{d}</a></li>'
                for d in leagues
            )
            return f"<h2>Select league</h2><ul>{links}</ul>", 200

    if not league:
        return "Missing league", 400

    base_league_path = os.path.join(app.config["UPLOAD_FOLDER"], league)
    streamers_path   = os.path.join(base_league_path, "streamers.json")
    team_map_path    = os.path.join(base_league_path, "team_map.json")

    # (Optional) team name lookup
    teams = {}
    if os.path.exists(team_map_path):
        with open(team_map_path, "r", encoding="utf-8") as f:
            teams = json.load(f)

    def build_embed_url(url: str, parent_domain: str):
        """Return an embeddable URL or None if we can't safely embed."""
        if not url:
            return None

        # Twitch channel → embed
        if "twitch.tv" in url:
            m = re.search(r"twitch\.tv/([^/?#]+)", url)
            if m:
                channel = m.group(1)
                # parent must match the domain serving your Flask app
                return f"https://player.twitch.tv/?channel={channel}&parent={parent_domain}&muted=true"
            return None

        # YouTube → embed
        if "youtube.com" in url or "youtu.be" in url:
            if "watch?v=" in url:                  # https://www.youtube.com/watch?v=VIDEOID
                vid = url.split("watch?v=")[1].split("&")[0]
                return f"https://www.youtube.com/embed/{vid}"
            if "youtu.be/" in url:                 # https://youtu.be/VIDEOID
                vid = url.split("youtu.be/")[1].split("?")[0]
                return f"https://www.youtube.com/embed/{vid}"
            if "/live/" in url:                    # https://www.youtube.com/live/VIDEOID
                vid = url.split("/live/")[1].split("?")[0]
                return f"https://www.youtube.com/embed/{vid}"
            if "/channel/" in url:                 # channel page → live embed
                channel_id = url.split("/channel/")[1].split("?")[0].strip("/")
                return f"https://www.youtube.com/embed/live_stream?channel={channel_id}"
            # Handles (@name) or other forms: can’t reliably embed → open button only
            return None

        return None

    entries = []
    parent_domain = request.host.split(":")[0]  # used by Twitch embed

    if os.path.exists(streamers_path):
        with open(streamers_path, "r", encoding="utf-8") as f:
            raw = json.load(f)

        for item in raw:
            team_name = ""
            team_id = str(item.get("teamId") or "")
            if team_id and team_id in teams:
                team_name = teams[team_id].get("name", "")

            url = item.get("url", "")
            embed_url = build_embed_url(url, parent_domain)

            entries.append({
                "name": item.get("name", "Unknown"),
                "team": team_name or item.get("team", ""),
                "platform": (item.get("platform") or
                             ("twitch" if "twitch.tv" in url else "youtube" if "youtu" in url else "link")),
                "url": url,
                "embed_url": embed_url
            })

    return render_template("streamers.html",
                           league=league,
                           entries=entries,
                           twitch_parent=parent_domain)



# --- Madden 27 Team Selection Wheel -----------------------------------------
def _read_team_draw_state():
    """Read the Discord bot's draw state without ever returning a partial file."""
    try:
        with open(TEAM_ORDER_STATE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError) as e:
        print(f"⚠️ Team draw state read failed: {e}")
        return {}


def _public_spin_event(raw):
    """Return only the fields the public wheel page needs."""
    if not isinstance(raw, dict):
        return None

    try:
        pool = sorted({int(n) for n in (raw.get("pool") or []) if 1 <= int(n) <= TEAM_DRAW_TOTAL_NUMBERS})
    except Exception:
        pool = []

    try:
        number = int(raw.get("number"))
    except Exception:
        number = None

    return {
        "seq": int(raw.get("seq") or 0),
        "display_name": str(raw.get("display_name") or raw.get("username") or "Owner"),
        "number": number,
        "remaining": int(raw.get("remaining") or 0),
        "started_at_ms": int(raw.get("started_at_ms") or 0),
        "duration_ms": int(raw.get("duration_ms") or 7000),
        "pool": pool,
    }


def _team_draw_public_payload(state):
    available = []
    for raw in state.get("available") or []:
        try:
            n = int(raw)
        except Exception:
            continue
        if 1 <= n <= TEAM_DRAW_TOTAL_NUMBERS:
            available.append(n)
    available = sorted(set(available))

    history = []
    for raw in (state.get("spin_history") or [])[-10:]:
        evt = _public_spin_event(raw)
        if evt:
            history.append(evt)

    owner_names = state.get("owner_names") or {}
    final_order = []
    for row in state.get("final_mapping") or []:
        if not isinstance(row, (list, tuple)) or len(row) != 3:
            continue
        uid, wheel_number, final_pick = row
        info = owner_names.get(str(uid)) or {}
        display = (
            info.get("display_name")
            or info.get("username")
            or f"Owner {final_pick}"
        )
        final_order.append({
            "display_name": str(display),
            "wheel_number": wheel_number,
            "final_pick": final_pick,
            "did_spin": wheel_number is not None,
        })

    final_order.sort(key=lambda r: int(r.get("final_pick") or 999))

    assigned = state.get("assigned") or {}
    last_spin = _public_spin_event(state.get("last_spin"))

    now_ms = int(time() * 1000)
    spin_active = False
    if last_spin and last_spin.get("started_at_ms"):
        spin_active = now_ms < (
            last_spin["started_at_ms"] + last_spin["duration_ms"] + 350
        )

    # Keep the initial wheel useful even before !startorder creates a state file.
    if not state:
        available = list(range(1, TEAM_DRAW_TOTAL_NUMBERS + 1))

    return {
        "ok": True,
        "closed": bool(state.get("closed", False)),
        "total_numbers": TEAM_DRAW_TOTAL_NUMBERS,
        "assigned_count": len(assigned),
        "remaining_count": len(available),
        "available": available,
        "spin_seq": int(state.get("spin_seq") or 0),
        "spin_active": spin_active,
        "last_spin": last_spin,
        "spin_history": history,
        "final_order": final_order,
    }


@app.get("/team-wheel")
def team_selection_wheel():
    return render_template("team_wheel.html")


@app.get("/api/team-draw/state")
def team_draw_state_api():
    state = _read_team_draw_state()
    response = make_response(jsonify(_team_draw_public_payload(state)))
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    return response

import os




# --- New Orleans trip weather ------------------------------------------------
# Live trip forecast from Open-Meteo plus active National Weather Service alerts.
# Results are cached for 30 minutes so every page view does not hit the providers.
from zoneinfo import ZoneInfo

NEW_ORLEANS_LAT = 29.9511
NEW_ORLEANS_LON = -90.0715
NEW_ORLEANS_TRIP_START = "2026-10-10"
NEW_ORLEANS_TRIP_END = "2026-10-14"
NEW_ORLEANS_WEATHER_CACHE_SECONDS = 30 * 60
_new_orleans_weather_cache = {"fetched_at": 0.0, "payload": None}


def _weather_code_details(code):
    mapping = {
        0: ("Clear", "☀️"),
        1: ("Mainly clear", "🌤️"),
        2: ("Partly cloudy", "⛅"),
        3: ("Overcast", "☁️"),
        45: ("Fog", "🌫️"), 48: ("Rime fog", "🌫️"),
        51: ("Light drizzle", "🌦️"), 53: ("Drizzle", "🌦️"), 55: ("Heavy drizzle", "🌧️"),
        56: ("Freezing drizzle", "🌧️"), 57: ("Freezing drizzle", "🌧️"),
        61: ("Light rain", "🌦️"), 63: ("Rain", "🌧️"), 65: ("Heavy rain", "🌧️"),
        66: ("Freezing rain", "🌧️"), 67: ("Freezing rain", "🌧️"),
        71: ("Light snow", "🌨️"), 73: ("Snow", "🌨️"), 75: ("Heavy snow", "🌨️"), 77: ("Snow grains", "🌨️"),
        80: ("Rain showers", "🌦️"), 81: ("Rain showers", "🌧️"), 82: ("Heavy showers", "🌧️"),
        85: ("Snow showers", "🌨️"), 86: ("Heavy snow showers", "🌨️"),
        95: ("Thunderstorms", "⛈️"), 96: ("Thunderstorms / hail", "⛈️"), 99: ("Severe thunderstorms / hail", "⛈️"),
    }
    try:
        return mapping.get(int(code), ("Forecast", "🌤️"))
    except Exception:
        return ("Forecast", "🌤️")


def _fetch_new_orleans_weather():
    forecast_url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": NEW_ORLEANS_LAT,
        "longitude": NEW_ORLEANS_LON,
        "daily": ",".join([
            "weather_code",
            "temperature_2m_max",
            "temperature_2m_min",
            "precipitation_probability_max",
            "wind_speed_10m_max",
        ]),
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timezone": "America/Chicago",
        "start_date": NEW_ORLEANS_TRIP_START,
        "end_date": NEW_ORLEANS_TRIP_END,
    }

    r = requests.get(forecast_url, params=params, timeout=12)
    r.raise_for_status()
    forecast = r.json()
    daily = forecast.get("daily") or {}

    dates = daily.get("time") or []
    codes = daily.get("weather_code") or []
    highs = daily.get("temperature_2m_max") or []
    lows = daily.get("temperature_2m_min") or []
    rain = daily.get("precipitation_probability_max") or []
    winds = daily.get("wind_speed_10m_max") or []

    days = []
    for i, date_s in enumerate(dates):
        try:
            date_obj = datetime.strptime(date_s, "%Y-%m-%d")
            label = date_obj.strftime("%a • %b %-d")
        except Exception:
            # %-d is not supported on every platform, though it is on Raspberry Pi/Linux.
            try:
                label = datetime.strptime(date_s, "%Y-%m-%d").strftime("%a • %b %d").replace(" 0", " ")
            except Exception:
                label = date_s

        code = codes[i] if i < len(codes) else None
        condition, icon = _weather_code_details(code)
        precip = rain[i] if i < len(rain) and rain[i] is not None else 0

        days.append({
            "date": date_s,
            "label": label,
            "weather_code": code,
            "condition": condition,
            "icon": icon,
            "high_f": highs[i] if i < len(highs) else None,
            "low_f": lows[i] if i < len(lows) else None,
            "precipitation_probability": precip,
            "wind_mph": winds[i] if i < len(winds) and winds[i] is not None else 0,
            "is_stormy": code in (95, 96, 99),
        })

    # Point-specific NWS alerts for New Orleans rather than broad statewide alerts.
    alerts = []
    try:
        nws_url = "https://api.weather.gov/alerts/active"
        nws_headers = {
            "User-Agent": "wurd-madden.com New Orleans trip weather (admin@wurd-madden.com)",
            "Accept": "application/geo+json",
        }
        ar = requests.get(
            nws_url,
            params={"point": f"{NEW_ORLEANS_LAT},{NEW_ORLEANS_LON}"},
            headers=nws_headers,
            timeout=10,
        )
        ar.raise_for_status()
        for feature in (ar.json().get("features") or [])[:5]:
            p = feature.get("properties") or {}
            alerts.append({
                "event": p.get("event") or "Weather alert",
                "headline": p.get("headline") or "",
                "severity": p.get("severity") or "",
                "urgency": p.get("urgency") or "",
                "description": p.get("description") or "",
                "instruction": p.get("instruction") or "",
                "expires": p.get("expires") or "",
            })
    except Exception as e:
        print(f"⚠️ NWS New Orleans alert lookup failed: {e}")

    trip_warning = ""
    risky = [d for d in days if d.get("is_stormy") or (d.get("precipitation_probability") or 0) >= 60]
    if risky and not alerts:
        labels = ", ".join(d["label"].split(" • ")[0] for d in risky)
        trip_warning = f"Rain or storms may affect outdoor plans on {labels}. Check the forecast again before heading out."

    now_nola = datetime.now(ZoneInfo("America/Chicago"))
    return {
        "ok": True,
        "location": "New Orleans, LA",
        "trip_dates": [NEW_ORLEANS_TRIP_START, NEW_ORLEANS_TRIP_END],
        "days": days,
        "alerts": alerts,
        "trip_warning": trip_warning,
        "updated_at": now_nola.isoformat(),
        "updated_at_display": now_nola.strftime("%b %d at %-I:%M %p CT").replace(" 0", " "),
        "sources": ["Open-Meteo", "National Weather Service"],
    }


@app.get("/api/new-orleans-weather")
def new_orleans_weather_api():
    now_ts = time()
    cached_payload = _new_orleans_weather_cache.get("payload")
    cached_at = float(_new_orleans_weather_cache.get("fetched_at") or 0)

    if cached_payload and (now_ts - cached_at) < NEW_ORLEANS_WEATHER_CACHE_SECONDS:
        response = make_response(jsonify(cached_payload))
        response.headers["Cache-Control"] = "no-store"
        return response

    try:
        payload = _fetch_new_orleans_weather()
        _new_orleans_weather_cache["fetched_at"] = now_ts
        _new_orleans_weather_cache["payload"] = payload
        response = make_response(jsonify(payload))
        response.headers["Cache-Control"] = "no-store"
        return response
    except Exception as e:
        print(f"❌ New Orleans weather refresh failed: {e}")
        if cached_payload:
            stale = dict(cached_payload)
            stale["stale"] = True
            stale["warning"] = "Live weather refresh failed; showing the most recent cached forecast."
            return jsonify(stale), 200
        return jsonify({
            "ok": False,
            "error": "Weather is temporarily unavailable.",
            "days": [],
            "alerts": [],
        }), 503


# --- Temporary New Orleans trip hub -----------------------------------------
# Public trip page for the Oct. 10-14, 2026 New Orleans group trip.
# Safe to remove after the trip along with templates/new_orleans*.html.
@app.route("/new-orleans")
@app.route("/new_orleans")
def new_orleans_trip():
    return render_template("new_orleans.html")

# --- Personal Workout Coach -----------------------------------------
# Workout schedule, exercise guides, and progress tracking.
@app.route("/workout")
@app.route("/workout.html")
def workout():
    return render_template("workout.html")

# --- Personal Typing Coach -----------------------------------------
# Learn to type faster and more accurate the best way
@app.route("/typing")
@app.route("/typing.html")
def typing():
    return render_template("typing.html")

# --- Personal Speech Coach -----------------------------------------
# Work on speech, pronunciation, etc
@app.route("/speech")
@app.route("/speech.html")
def speech():
    return render_template("speech.html")

# --- Personal Memory Coach -----------------------------------------
# Working on my memory
@app.route("/memory")
@app.route("/memory.html")
def memory():
    return render_template("memory.html")

# --- Personal Spanish Coach -----------------------------------------
# Working on my Spanish
@app.route("/spanish")
@app.route("/spanish.html")
def spanish():
    return render_template("spanish.html")

# --- Reading Speed & Comprehension ---
@app.route("/reading")
@app.route("/reading.html")
def reading():
    return render_template("reading.html")

# --- Flash Cards ---
@app.route("/flashcards")
@app.route("/flashcards.html")
def flashcards():
    return render_template("flashcards.html")

# --- Glarry Piano Academy ---
@app.route("/glarry_piano_academy")
@app.route("/glarry_piano_academy.html")
def glarry_piano_academy():
    return render_template("/glarry_piano_academy.html")


# Practice feedback (separate from league administration).
from practice_feedback import register_practice_feedback
register_practice_feedback(app, lambda: bool(KNIFE_PRACTICE_PIN) and _knife_practice_has_access())


if __name__ == '__main__':
    debug_mode = os.environ.get("FLASK_DEBUG", "0") == "1"
    app.run(host='0.0.0.0', port=5000, debug=debug_mode)
