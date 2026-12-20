"""Release dates from TMDB and catalog status for the profile's list."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import lru_cache
import time
from datetime import datetime

import requests

from ..providers import resolve_provider
from ..search import fetch_new_episodes
from . import db, tmdb


@lru_cache(maxsize=4096)
def metadata(path, bucket, **params):
    response = requests.get(
        f"https://api.themoviedb.org/3/{path}",
        params={"api_key": tmdb._token(), "language": "de-DE", **params},
        timeout=5,
    )
    if not response.ok:
        raise ValueError(f"TMDB HTTP {response.status_code}")
    return response.json()


def poster(path):
    return f"https://image.tmdb.org/t/p/w185{path}" if path else ""


def premieres(start, end, bucket, media):
    field = "first_air_date" if media == "tv" else "primary_release_date"
    params = {f"{field}.gte": start, f"{field}.lte": end, "include_adult": "false"}
    if media == "movie":
        params.update(region="DE", with_release_type="3|4", **{
            "release_date.gte": start, "release_date.lte": end,
        })
        params.pop(f"{field}.gte")
        params.pop(f"{field}.lte")
    rows = metadata(f"discover/{media}", bucket, **params, sort_by="popularity.desc")
    items = rows.get("results", [])
    movie_dates = {}
    if media == "movie":
        movie_dates = dict(zip(
            (item["id"] for item in items),
            _release_pool.map(lambda item: metadata(f"movie/{item['id']}/release_dates", bucket), items),
        ))
    for item in items:
        dates = [(item.get(field), "Serienstart")]
        if media == "movie":
            releases = movie_dates[item["id"]]
            dates = [
                (entry["release_date"][:10], "Kinostart" if entry["type"] == 3 else "Digitalstart")
                for country in releases["results"] if country["iso_3166_1"] == "DE"
                for entry in country["release_dates"] if entry["type"] in (3, 4)
            ]
        for day, label in sorted(set(dates)):
            if day and start <= day <= end:
                kind = "movie" if media == "movie" else (
                    "anime" if 16 in item.get("genre_ids", []) else "series"
                )
                yield {
                    "id": f"{media}:{item['id']}:{label}", "date": day,
                    "title": item.get("title") or item.get("name"), "kind": kind,
                    "label": label, "poster": poster(item.get("poster_path")),
                    "status": "Angekündigt", "premiere": True, "url": "",
                }


@lru_cache(maxsize=512)
def catalog_season(url, number, bucket):
    provider = resolve_provider(url)
    season = provider.season_cls(url=f"{url.rstrip('/')}/staffel-{number}")
    badges = season.episode_languages
    return {
        episode.episode_number: tuple(
            badges.get(episode.episode_number, badges.get(episode.url, ()))
        ) for episode in season.episodes
    }


def episodes(item, start, end, bucket):
    url, title = item["series_url"], item["series_title"]
    provider = resolve_provider(url)
    if provider.name not in ("AniWorld", "SerienStream"):
        return []
    kind = "anime" if provider.name == "AniWorld" else "series"
    results = metadata("search/multi", bucket, query=title).get("results", [])
    matches = [
        row for row in results if row.get("media_type") == "tv"
        and (16 in row.get("genre_ids", [])) == (kind == "anime")
        and title.strip().casefold() in [
            (row.get(field) or "").casefold() for field in ("name", "original_name")
        ]
    ]
    if len(matches) != 1:
        return []
    show = matches[0]
    details = metadata(f"tv/{show['id']}", bucket)
    seasons = sorted(
        (season for season in details.get("seasons", []) if season["season_number"] > 0),
        key=lambda season: season["season_number"],
    )
    events = []
    for index, season in enumerate(seasons):
        if (season.get("air_date") or "") > end:
            continue
        if index + 1 < len(seasons) and (seasons[index + 1].get("air_date") or "") < start:
            continue
        number = season["season_number"]
        rows = metadata(f"tv/{show['id']}/season/{number}", bucket).get("episodes", [])
        relevant = [row for row in rows if start <= (row.get("air_date") or "") <= end]
        if not relevant:
            continue
        try:
            catalog = catalog_season(url, number, int(time.time() // 1800))
        except Exception:
            catalog = {}
        for row in relevant:
            episode = row["episode_number"]
            languages = catalog.get(episode, ())
            status = "Angekündigt"
            if episode in catalog:
                status = "Im Katalog"
            if "German Sub" in languages:
                status = "DE-Sub verfügbar"
            if "German Dub" in languages:
                status = "DE-Ton verfügbar"
            events.append({
                "id": f"tv:{show['id']}:{number}:{episode}", "date": row["air_date"],
                "title": title, "kind": kind, "poster": poster(show.get("poster_path")),
                "label": f"S{number:02} E{episode:02}", "status": status, "url": url,
                "premiere": number == 1 and episode == 1,
            })
    return events


@lru_cache(maxsize=4)
def latest_anime(bucket):
    return fetch_new_episodes() or []


def catalog_releases(items, start, end, bucket):
    watched = {item["series_url"].rstrip("/"): item for item in items
               if item["series_url"].startswith("https://aniworld.to/")}
    if not watched:
        return []
    events = []
    for row in latest_anime(bucket):
        series_url = row["url"].split("/staffel-", 1)[0].rstrip("/")
        item = watched.get(series_url)
        if not item:
            continue
        try:
            day = datetime.strptime(row["date"][:10], "%d.%m.%Y").date().isoformat()
        except ValueError:
            continue
        if not start <= day <= end:
            continue
        status = "Im Katalog"
        if "japanese-german" in row["languages"]:
            status = "DE-Sub verfügbar"
        if "german" in row["languages"]:
            status = "DE-Ton verfügbar"
        events.append({
            "id": "catalog:" + row["url"], "date": day, "title": item["series_title"],
            "kind": "anime", "poster": item.get("poster_url", ""),
            "label": f"S{row['season']:02} E{row['episode']:02}", "status": status,
            "url": series_url, "premiere": False, "catalog": True,
        })
    return events


def connection():
    conn = db.get_db()
    conn.execute(
        """CREATE TABLE IF NOT EXISTS radar_follows (
           profile_id INTEGER NOT NULL, event_id TEXT NOT NULL, preference TEXT NOT NULL,
           PRIMARY KEY(profile_id, event_id))"""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS radar_changes (
           profile_id INTEGER NOT NULL, event_id TEXT NOT NULL, snapshot TEXT NOT NULL,
           message TEXT NOT NULL DEFAULT '', PRIMARY KEY(profile_id,event_id))"""
    )
    return conn


def follow(profile, event_id, preference):
    with closing(connection()) as conn, conn:
        if preference:
            conn.execute("INSERT OR REPLACE INTO radar_follows VALUES (?,?,?)",
                         (profile, event_id, preference))
        else:
            conn.execute("DELETE FROM radar_follows WHERE profile_id=? AND event_id=?",
                         (profile, event_id))
            conn.execute("DELETE FROM radar_changes WHERE profile_id=? AND event_id LIKE ?",
                         (profile, event_id + ":%"))


def follow_key(event):
    return ":".join(event["id"].split(":")[:2])


_pool = ThreadPoolExecutor(max_workers=8)
_release_pool = ThreadPoolExecutor(max_workers=6)


def calendar(profile, start, end):
    if not tmdb._token():
        return {"events": [], "notices": [], "partial": True}
    bucket = int(time.time() // 3600)
    jobs = [
        _pool.submit(lambda media=media: list(premieres(start, end, bucket, media)))
        for media in ("tv", "movie")
    ]
    watchlist = db.get_watchlist(profile_id=profile)
    jobs.extend(
        _pool.submit(episodes, item, start, end, bucket)
        for item in watchlist
    )
    jobs.append(_pool.submit(catalog_releases, watchlist, start, end, int(time.time() // 900)))
    events, partial = {}, False
    for job in jobs:
        try:
            for event in job.result():
                if event.get("catalog"):
                    match = next((row for row in events.values()
                                  if row["url"] == event["url"] and row.get("label") == event["label"]), None)
                    if match and match["date"] == event["date"]:
                        match["status"] = event["status"]
                        continue
                key = event["id"]
                if event["url"] and event["premiere"]:
                    events.pop(f"{follow_key(event)}:Serienstart", None)
                if key not in events or event["status"] != "Angekündigt":
                    events[key] = event
        except Exception:
            partial = True
    with closing(connection()) as conn, conn:
        prefs = dict(conn.execute(
            "SELECT event_id, preference FROM radar_follows WHERE profile_id=?", (profile,)
        ).fetchall())
        notices = []
        for event in events.values():
            key = event["id"]
            event["follow"] = prefs.get(follow_key(event))
            if not event["follow"]:
                continue
            snapshot = f"{event['date']}|{event['status']}"
            previous = conn.execute(
                "SELECT snapshot, message FROM radar_changes WHERE profile_id=? AND event_id=?",
                (profile, key),
            ).fetchone()
            message = previous["message"] if previous else ""
            if previous and previous["snapshot"] != snapshot:
                old_date, old_status = previous["snapshot"].split("|")
                if event["follow"] == "date" and old_date != event["date"]:
                    message = f"Termin verschoben vom {old_date} auf {event['date']}"
                elif event["follow"] == "dub" and event["status"] == "DE-Ton verfügbar":
                    message = "Deutsche Tonspur verfügbar"
                elif (event["follow"] == "available" and old_status == "Angekündigt"
                      and event["status"] != old_status):
                    message = "Im Katalog verfügbar"
            conn.execute("INSERT OR REPLACE INTO radar_changes VALUES (?,?,?,?)",
                         (profile, key, snapshot, message))
            if message:
                notices.append({**event, "message": message})
    return {"events": sorted(events.values(), key=lambda event: event["date"]),
            "notices": notices, "partial": partial}
