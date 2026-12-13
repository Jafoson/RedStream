"""Direct streaming for the TV web app: play an episode without downloading it.

The hosters (VOE, Vidmoly, Filemoon, …) only hand out their HLS playlists /
MP4 files to clients that send the right Referer/Origin/User-Agent, some sign
the URL against the IP that resolved it, and none of them send CORS headers —
so a browser can't play them itself. Instead the backend resolves the stream
exactly like a download would (``models.common.common.resolve_live_stream``)
and relays it:

- ``POST /api/live/resolve`` → creates a short-lived *live session* (random
  id, upstream URL + headers kept in memory) and returns a same-origin URL.
- ``GET /api/live/<sid>/playlist?u=…`` fetches an upstream playlist and
  rewrites every URI in it (variants, segments, keys, init sections) to point
  back at this proxy.
- ``GET /api/live/<sid>/media?u=…`` relays a segment/key/MP4 with Range
  support, so seeking works without fetching the whole file.

The session id is an unguessable capability (the media routes are exempt from
the login wrapper, because a plain ``<video src>`` can't send an
Authorization header), and a session only ever relays hosts it has seen in
its own playlists — it can't be used as an open proxy.
"""

import base64
import re
import secrets
import threading
import time
from urllib.parse import urljoin, urlsplit

from flask import Blueprint, Response, jsonify, request, stream_with_context

from ..logger import get_logger

logger = get_logger(__name__)

live_bp = Blueprint("live", __name__, url_prefix="/api/live")


@live_bp.after_request
def _cors(resp):
    # Chromecast / Android TV fetch the relay themselves (Google Cast) and
    # their player needs CORS; the session id is the credential anyway.
    from .share import add_cors_headers

    return add_cors_headers(resp)

SESSION_IDLE_SECONDS = 4 * 3600
_MAX_SESSIONS = 200
_CHUNK = 64 * 1024
_TIMEOUT = (15, 60)

_sessions = {}
_sessions_lock = threading.Lock()

_URI_ATTR_RE = re.compile(r'URI="([^"]*)"')


# ── Sessions ─────────────────────────────────────────────────────────────────


def _prune(now):
    stale = [
        sid
        for sid, sess in _sessions.items()
        if now - sess["last_used"] > SESSION_IDLE_SECONDS
    ]
    for sid in stale:
        del _sessions[sid]
    if len(_sessions) > _MAX_SESSIONS:
        oldest = sorted(_sessions, key=lambda sid: _sessions[sid]["last_used"])
        for sid in oldest[: len(_sessions) - _MAX_SESSIONS]:
            del _sessions[sid]


def create_session(url, headers, provider=None):
    """Register an upstream stream and return its session id."""
    now = time.time()
    sid = secrets.token_urlsafe(18)
    with _sessions_lock:
        _prune(now)
        _sessions[sid] = {
            "url": url,
            "headers": dict(headers or {}),
            "provider": provider,
            "hosts": {urlsplit(url).netloc.lower()},
            "last_used": now,
        }
    return sid


def _get_session(sid):
    with _sessions_lock:
        sess = _sessions.get(sid)
        if sess:
            sess["last_used"] = time.time()
        return sess


def _allow_host(sess, url):
    with _sessions_lock:
        sess["hosts"].add(urlsplit(url).netloc.lower())


def _host_allowed(sess, url):
    parts = urlsplit(url)
    return parts.scheme in ("http", "https") and parts.netloc.lower() in sess["hosts"]


# ── URL encoding / playlist rewriting ────────────────────────────────────────


def _encode(url):
    return base64.urlsafe_b64encode(url.encode("utf-8")).decode("ascii").rstrip("=")


def _decode(token):
    padded = token + "=" * (-len(token) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")


def _proxy_url(sid, kind, upstream):
    return f"/api/live/{sid}/{kind}?u={_encode(upstream)}"


def rewrite_playlist(text, base_url, sid, on_url=None):
    """Point every URI of an HLS playlist at this proxy.

    Lines following ``#EXT-X-STREAM-INF`` and ``URI=`` attributes of
    ``#EXT-X-MEDIA`` / ``#EXT-X-I-FRAME-STREAM-INF`` are playlists themselves;
    everything else (segments, ``#EXT-X-KEY``, ``#EXT-X-MAP``) is media.
    ``on_url`` is called with every absolute upstream URL (to allow its host).
    """

    def absolute(uri):
        full = urljoin(base_url, uri.strip())
        if on_url:
            on_url(full)
        return full

    out = []
    next_is_playlist = False
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            out.append(raw)
            continue
        if line.startswith("#"):
            tag = line.split(":", 1)[0].upper()
            if tag == "#EXT-X-STREAM-INF":
                next_is_playlist = True
            if 'URI="' in line:
                kind = (
                    "playlist"
                    if tag in ("#EXT-X-MEDIA", "#EXT-X-I-FRAME-STREAM-INF")
                    else "media"
                )
                line = _URI_ATTR_RE.sub(
                    lambda m: f'URI="{_proxy_url(sid, kind, absolute(m.group(1)))}"', line
                )
            out.append(line)
            continue
        kind = "playlist" if next_is_playlist else "media"
        next_is_playlist = False
        out.append(_proxy_url(sid, kind, absolute(line)))
    return "\n".join(out) + "\n"


# ── Upstream access ──────────────────────────────────────────────────────────


def _http():
    from ..config import GLOBAL_SESSION

    return GLOBAL_SESSION


def _looks_like_playlist(url, content_type="", head=b""):
    path = urlsplit(url).path.lower()
    if path.endswith((".m3u8", ".m3u")):
        return True
    if "mpegurl" in (content_type or "").lower():
        return True
    return head.lstrip()[:7] == b"#EXTM3U"


def _probe_kind(url, headers):
    """'hls' or 'file' for the initial stream URL."""
    if urlsplit(url).path.lower().endswith((".m3u8", ".m3u")):
        return "hls"
    try:
        resp = _http().get(
            url,
            headers={**headers, "Range": "bytes=0-511", "Accept-Encoding": "identity"},
            timeout=_TIMEOUT,
            stream=True,
        )
        try:
            head = next(resp.iter_content(512), b"")
        finally:
            resp.close()
        content_type = resp.headers.get("Content-Type", "")
    except Exception as exc:
        logger.debug("Live stream probe failed for %s: %s", url, exc)
        return "file"
    return "hls" if _looks_like_playlist(url, content_type, head) else "file"


# ── Routes ───────────────────────────────────────────────────────────────────


def _resolve_stream(data):
    """Resolve *data* ({episode_url, language?, provider?}) to the relay payload.

    Raises ValueError for a bad request, anything else when no provider
    yields a stream.
    """
    from ..models.common.common import resolve_live_stream
    from ..providers import resolve_provider

    episode_url = (data.get("episode_url") or "").strip()
    if not episode_url:
        raise ValueError("episode_url is required")
    cache_key = (episode_url, data.get("language") or "", data.get("provider") or "")
    cached = _cached_resolve(cache_key)
    if cached is not None:
        return cached
    prov = resolve_provider(episode_url)
    kwargs = {"url": episode_url}
    if data.get("language"):
        kwargs["selected_language"] = data["language"]
    if data.get("provider"):
        kwargs["selected_provider"] = data["provider"]
    episode = prov.episode_cls(**kwargs)
    stream = resolve_live_stream(episode)

    kind = _probe_kind(stream["url"], stream["headers"])
    sid = create_session(stream["url"], stream["headers"], stream["provider"])
    endpoint = "playlist" if kind == "hls" else "media"
    result = {
        "url": _proxy_url(sid, endpoint, stream["url"]),
        "kind": kind,
        "provider": stream["provider"],
    }
    with _resolve_cache_lock:
        _resolve_cache[cache_key] = (time.time(), sid, result)
    return result


# Reopening an episode (back + play again, a language switch back, a TV taking
# over from the phone) reuses the relay session resolved a moment ago instead
# of resolving again — that skips seconds of scraping and, for S.to, another
# browser verification. Hoster URLs are signed for hours; 30 min is well
# inside that, and a cached entry is only used while its session still lives.
_RESOLVE_CACHE_SECONDS = 30 * 60
_resolve_cache: dict = {}
_resolve_cache_lock = threading.Lock()


def _forget_cached(sid):
    """The hoster stopped serving this session: resolve afresh next time."""
    with _resolve_cache_lock:
        for k in [k for k, (_, s, _) in _resolve_cache.items() if s == sid]:
            _resolve_cache.pop(k, None)


def _cached_resolve(key):
    now = time.time()
    with _resolve_cache_lock:
        for k in [k for k, (t, _, _) in _resolve_cache.items() if now - t > _RESOLVE_CACHE_SECONDS]:
            _resolve_cache.pop(k, None)
        entry = _resolve_cache.get(key)
    if entry is None:
        return None
    _, sid, result = entry
    if _get_session(sid) is None:
        with _resolve_cache_lock:
            _resolve_cache.pop(key, None)
        return None
    return result


# ── Resolve jobs ─────────────────────────────────────────────────────────────
#
# Some sites (S.to from a datacenter IP) only show the player after a
# verification in a real browser that a person has to complete. A download
# handles that through the queue's CAPTCHA viewer (/api/captcha/<queue_id>/…,
# a live screenshot plus forwarded clicks); a live resolve does the same by
# running in a background job whose id stands in for the queue id. The id
# range starts far above any queue id so the two never collide.

LIVE_JOB_ID_BASE = 1_000_000_000
_JOB_KEEP_SECONDS = 15 * 60
_jobs: dict = {}
_jobs_lock = threading.Lock()
_job_counter = [0]


def _prune_jobs(now):
    for job_id in [
        j for j, job in _jobs.items()
        if job["status"] != "resolving" and now - job["finished_at"] > _JOB_KEEP_SECONDS
    ]:
        _jobs.pop(job_id, None)


def _run_job(job_id, data):
    from ..models.common.common import LIVE_CANCELLED
    from ..playwright import captcha as _captcha_mod

    _captcha_mod._local.queue_id = job_id
    try:
        result = _resolve_stream(data)
        update = {"status": "done", **result}
    except Exception as exc:
        logger.warning(
            "Direct streaming unavailable for %s: %s", data.get("episode_url"), exc
        )
        update = {"status": "failed", "error": f"Direct streaming unavailable: {exc}"}
    finally:
        _captcha_mod._local.queue_id = None
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is not None:
            if job_id in LIVE_CANCELLED:
                update = {"status": "cancelled"}
            job.update(update, finished_at=time.time())
    LIVE_CANCELLED.discard(job_id)


def _captcha_active(job_id):
    from ..playwright.captcha import _active_sessions, _active_sessions_lock

    with _active_sessions_lock:
        session = _active_sessions.get(job_id)
    return bool(session and not session.done)


# ── Routes ───────────────────────────────────────────────────────────────────


@live_bp.route("/resolve", methods=["POST"])
def resolve():
    """Body: {episode_url, language?, provider?, async?} → {url, kind, provider}.

    With ``"async": true`` it answers ``202 {"job": id}`` at once and the
    client polls ``GET /api/live/jobs/<id>`` — needed whenever the site may
    ask for a browser verification the viewer has to complete.
    """
    data = request.get_json(silent=True) or {}
    if not (data.get("episode_url") or "").strip():
        return jsonify({"error": "episode_url is required"}), 400

    if data.get("async"):
        now = time.time()
        with _jobs_lock:
            _prune_jobs(now)
            _job_counter[0] += 1
            job_id = LIVE_JOB_ID_BASE + _job_counter[0]
            _jobs[job_id] = {"status": "resolving", "started_at": now, "finished_at": 0}
        threading.Thread(
            target=_run_job, args=(job_id, data), name=f"live-resolve-{job_id}", daemon=True
        ).start()
        return jsonify({"job": job_id}), 202

    try:
        return jsonify(_resolve_stream(data))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        logger.warning("Direct streaming unavailable for %s: %s", data.get("episode_url"), exc)
        return jsonify({"error": f"Direct streaming unavailable: {exc}"}), 502


@live_bp.route("/jobs/<int:job_id>", methods=["GET"])
def job_status(job_id):
    """{status: resolving|done|failed|cancelled, captcha, url?, kind?, provider?, error?}.

    ``captcha`` is true while a verification is waiting for the viewer: show
    /api/captcha/<job_id>/screenshot and forward clicks to /api/captcha/<job_id>/click.
    """
    with _jobs_lock:
        job = dict(_jobs.get(job_id) or {})
    if not job:
        return jsonify({"error": "Unknown job"}), 404
    job.pop("started_at", None)
    job.pop("finished_at", None)
    job["captcha"] = job["status"] == "resolving" and _captcha_active(job_id)
    return jsonify(job)


@live_bp.route("/jobs/<int:job_id>", methods=["DELETE"])
def job_cancel(job_id):
    """Give up on a resolve (viewer left): stops a waiting browser verification."""
    from ..models.common.common import LIVE_CANCELLED

    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return jsonify({"error": "Unknown job"}), 404
        if job["status"] == "resolving":
            LIVE_CANCELLED.add(job_id)
    return jsonify({"ok": True})


def _upstream_target(sid):
    sess = _get_session(sid)
    if not sess:
        return None, None, (jsonify({"error": "Stream session expired"}), 404)
    try:
        url = _decode(request.args.get("u", ""))
    except Exception:
        return None, None, (jsonify({"error": "Invalid stream URL"}), 400)
    if not _host_allowed(sess, url):
        return None, None, (jsonify({"error": "Host not part of this stream"}), 403)
    return sess, url, None


@live_bp.route("/<sid>/playlist")
def playlist(sid):
    sess, url, error = _upstream_target(sid)
    if error:
        return error
    try:
        resp = _http().get(url, headers=sess["headers"], timeout=_TIMEOUT)
    except Exception as exc:
        return jsonify({"error": f"Upstream unreachable: {exc}"}), 502
    if resp.status_code >= 400:
        _forget_cached(sid)
        return jsonify({"error": f"Upstream returned {resp.status_code}"}), 502
    final_url = str(resp.url or url)
    _allow_host(sess, final_url)
    text = resp.content.decode("utf-8", errors="replace")
    if "#EXTM3U" not in text[:1024]:
        return jsonify({"error": "Upstream did not return a playlist"}), 502
    body = rewrite_playlist(text, final_url, sid, on_url=lambda u: _allow_host(sess, u))
    return Response(
        body,
        mimetype="application/vnd.apple.mpegurl",
        headers={"Cache-Control": "no-store"},
    )


_PASS_HEADERS = ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag")


@live_bp.route("/<sid>/media")
def media(sid):
    sess, url, error = _upstream_target(sid)
    if error:
        return error
    headers = {**sess["headers"], "Accept-Encoding": "identity"}
    if request.headers.get("Range"):
        headers["Range"] = request.headers["Range"]
    try:
        resp = _http().get(url, headers=headers, timeout=_TIMEOUT, stream=True)
    except Exception as exc:
        return jsonify({"error": f"Upstream unreachable: {exc}"}), 502
    if resp.status_code >= 400:
        resp.close()
        return jsonify({"error": f"Upstream returned {resp.status_code}"}), 502

    out_headers = {k: resp.headers[k] for k in _PASS_HEADERS if resp.headers.get(k)}
    out_headers.setdefault("Accept-Ranges", "bytes")
    out_headers["Cache-Control"] = "private, max-age=3600"
    # Hosters disguise HLS segments as images (.jpg/.png); the browser only
    # cares that it gets bytes, but a wrong image/* type confuses nothing
    # worse than a generic one does.
    if out_headers.get("Content-Type", "").startswith("image/"):
        out_headers["Content-Type"] = "video/mp2t"

    def generate():
        try:
            for chunk in resp.iter_content(_CHUNK):
                if chunk:
                    yield chunk
        finally:
            resp.close()

    return Response(
        stream_with_context(generate()),
        status=resp.status_code,
        headers=out_headers,
        direct_passthrough=True,
    )
