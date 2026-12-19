from unittest.mock import Mock

from aniworld.web import tmdb
from aniworld.web.app import create_app


def test_one_piece_adaptations(monkeypatch):
    monkeypatch.setenv("ANIWORLD_TMDB_TOKEN", "test")
    monkeypatch.setattr(tmdb, "_cache", {})
    response = Mock()
    response.json.return_value = {"results": [
        {"media_type": "tv", "name": "One Piece", "genre_ids": [16],
         "first_air_date": "1999-10-20", "poster_path": "/anime.jpg"},
        {"media_type": "tv", "name": "ONE PIECE", "genre_ids": [12],
         "first_air_date": "2023-08-31", "poster_path": "/series.jpg"},
        {"media_type": "movie", "title": "One Piece", "release_date": "2000-03-04",
         "poster_path": "/movie.jpg"},
    ]}
    monkeypatch.setattr(tmdb.requests, "get", Mock(return_value=response))
    monkeypatch.setattr("aniworld.web.app.aniworld_query", lambda _: [
        {"title": "One Piece", "link": "/anime/stream/one-piece"}
    ])
    monkeypatch.setattr("aniworld.web.app.query_s_to", lambda _: [
        {"title": "One Piece", "link": "/serie/one-piece"}
    ])
    monkeypatch.setattr("aniworld.web.app.query_megakino", lambda _: [
        {"title": "One Piece", "url": f"https://megakino.example/{path}/one-piece.html"}
        for path in ("films", "serials")
    ])
    client = create_app().test_client()
    for site, expected in [
        ("aniworld", [("anime", "1999")]),
        ("sto", [("series", "2023")]),
        ("megakino", [("movie", "2000"), ("series", "2023")]),
    ]:
        rows = client.post("/api/search", json={"keyword": "One Piece", "site": site}).get_json()["results"]
        assert [(r["kind"], r["year"]) for r in rows] == expected
        assert all(r["source"] == site for r in rows)


def test_no_wrong_poster_for_unrelated_result():
    assert tmdb._match([{"media_type": "movie", "title": "One Piece Film Red"}],
                       "One Piece", "movie") is None
