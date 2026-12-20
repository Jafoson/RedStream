from aniworld.web import radar
from aniworld.web.app import create_app


def test_radar_per_profile_and_follow(monkeypatch):
    monkeypatch.setattr(radar.tmdb, "_token", lambda: "test")
    premiere = {"id": "movie:42:Digitalstart", "date": "2026-12-20",
                "title": "Film", "status": "Angekündigt", "url": ""}
    episode = {"id": "tv:27:1:2", "date": "2026-12-20",
               "title": "Meine Serie", "status": "Angekündigt", "url": "series", "premiere": False}
    monkeypatch.setattr(radar.db, "get_watchlist",
                        lambda profile_id: [{"series_url": "series"}] if profile_id == 1 else [])
    monkeypatch.setattr(radar, "premieres", lambda a, b, c, media: [premiere.copy()] if media == "movie" else [])
    monkeypatch.setattr(radar, "episodes", lambda *args: [episode.copy()])
    client = create_app().test_client()
    path = "/api/radar?start=2026-12-01&end=2026-12-31"
    def events(profile="1"):
        return client.get(path, headers={"X-Profile-ID": profile}).get_json()
    assert {row["id"] for row in events()["events"]} == {premiere["id"], episode["id"]}
    assert [row["id"] for row in events("2")["events"]] == [premiere["id"]]
    response = client.put("/api/radar/follow", json={"id": "tv:27", "preference": "dub"})
    assert response.status_code == 204
    assert not events()["notices"]
    episode["status"] = "DE-Ton verfügbar"
    assert events()["notices"][0]["message"] == "Deutsche Tonspur verfügbar"
    assert not events("2")["notices"]
    client.put("/api/radar/follow", json={"id": "tv:27", "preference": None})
    assert not events()["notices"]


def test_invalid_range():
    client = create_app().test_client()
    assert client.get("/api/radar?start=2026-12-01&end=2027-12-01").status_code == 400


def test_catalog_releases_require_watchlist_membership(monkeypatch):
    url = "https://aniworld.to/anime/stream/one-piece"
    monkeypatch.setattr(radar, "latest_anime", lambda _: [
        {"url": url + "/staffel-1/episode-2", "season": 1, "episode": 2,
         "date": "20.12.2026 16:20", "languages": ["german"]},
        {"url": url.replace("one-piece", "other") + "/staffel-1/episode-2",
         "season": 1, "episode": 2, "date": "20.12.2026 16:20", "languages": []},
    ])
    result = radar.catalog_releases(
        [{"series_url": url, "series_title": "One Piece"}],
        "2026-12-01", "2026-12-31", 1,
    )
    assert [(row["url"], row["status"]) for row in result] == [(url, "DE-Ton verfügbar")]
