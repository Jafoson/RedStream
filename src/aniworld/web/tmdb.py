"""TMDB (The Movie Database) integration for poster and backdrop images."""

import logging
import os
import time
from urllib.parse import urlparse

import requests

logger = logging.getLogger(__name__)

_cache: dict = {}
_CACHE_TTL = 86400  # 24 hours

_IMAGE_BASE = "https://image.tmdb.org/t/p"
_POSTER_SIZE = "w500"
_BACKDROP_SIZE = "w1280"


def _token() -> str:
    return os.environ.get("ANIWORLD_TMDB_TOKEN", "").strip()


def catalog_kind(source: str, url: str) -> str:
    if source == "aniworld":
        return "anime"
    if source == "megakino" and not urlparse(url).path.startswith("/serials/"):
        return "movie"
    return "series"


def _match(results, title, kind):
    if not kind:
        return next(
            (r for media in ("tv", "movie") for r in results if r.get("media_type") == media),
            None,
        )
    media = "movie" if kind == "movie" else "tv"
    candidates = [r for r in results if r.get("media_type") == media]
    if kind == "anime":
        candidates = [r for r in candidates if 16 in (r.get("genre_ids") or [])]
    # Avoid borrowing art or dates from a sequel returned by fuzzy search.
    exact = [
        r for r in candidates
        if any((r.get(field) or "").casefold() == title.strip().casefold()
               for field in ("name", "title", "original_name", "original_title"))
    ]
    if kind == "series":
        # A series catalog can carry anime too. Prefer live action only
        # when both adaptations have the same title.
        exact.sort(key=lambda r: 16 in (r.get("genre_ids") or []))
    return next(iter(exact), None)


def search_tmdb(title: str, kind: str = "") -> dict:
    """Search TMDB for a title and return poster/backdrop URLs.

    Returns a dict with keys 'poster_url' and 'backdrop_url'.
    Both are absolute TMDB CDN URLs or empty strings if not found.
    """
    if not title:
        return {"poster_url": "", "backdrop_url": ""}

    token = _token()
    if not token:
        return {"poster_url": "", "backdrop_url": ""}

    now = time.time()
    key = (title, kind)
    cached = _cache.get(key)
    if cached and now - cached["ts"] < _CACHE_TTL:
        return cached["data"]

    data = _fetch(title, token, kind)
    _cache[key] = {"ts": now, "data": data}
    return data


def _fetch(title: str, token: str, kind: str = "") -> dict:
    try:
        resp = requests.get(
            "https://api.themoviedb.org/3/search/multi",
            params={"api_key": token, "query": title, "language": "de-DE", "page": 1},
            timeout=10,
        )
        resp.raise_for_status()
        results = resp.json().get("results", [])

        result = _match(results, title, kind)
        if not result:
            logger.debug(f"TMDB: no result for '{title}'")
            return {"poster_url": "", "backdrop_url": ""}

        poster = result.get("poster_path") or ""
        backdrop = result.get("backdrop_path") or ""
        data = {
            "poster_url": f"{_IMAGE_BASE}/{_POSTER_SIZE}{poster}" if poster else "",
            "backdrop_url": f"{_IMAGE_BASE}/{_BACKDROP_SIZE}{backdrop}" if backdrop else "",
        }
        if kind:
            date = result.get("first_air_date") or result.get("release_date") or ""
            data["year"] = date[:4]
            if (kind == "series" and result.get("original_language") == "ja"
                    and 16 in (result.get("genre_ids") or [])):
                data["kind"] = "anime"
        logger.debug(f"TMDB: '{title}' → poster={bool(poster)} backdrop={bool(backdrop)}")
        return data

    except Exception as e:
        logger.warning(f"TMDB lookup failed for '{title}': {e}")
        return {"poster_url": "", "backdrop_url": ""}
