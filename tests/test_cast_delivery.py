from concurrent.futures import ThreadPoolExecutor
from threading import Event

from flask import Flask

from aniworld.web import cast


def test_waiting_browser_receives_command_and_unregisters(monkeypatch):
    monkeypatch.setattr(cast, "_screens", {})
    app = Flask(__name__)
    app.register_blueprint(cast.cast_bp)
    client = app.test_client()
    sid = client.post("/api/cast/heartbeat", json={}).get_json()["screen_id"]
    waiting = Event()
    original = cast._lock.wait_for

    def wait_for(predicate, timeout=None):
        waiting.set()
        return original(predicate, timeout)

    monkeypatch.setattr(cast._lock, "wait_for", wait_for)

    def heartbeat():
        return app.test_client().post(
            "/api/cast/heartbeat", json={"screen_id": sid, "wait": True}
        ).get_json()

    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(heartbeat)
        assert waiting.wait(1)
        path = f"/api/cast/screens/{sid}"
        assert client.get(path).status_code == 200
        assert client.post(f"{path}/command", json={"type": "pause"}).status_code == 200
        assert [cmd["type"] for cmd in result.result(timeout=0.8)["commands"]] == ["pause"]
        assert client.post("/api/cast/heartbeat", json={"screen_id": sid}).get_json()["commands"] == []
        assert client.delete(path).status_code == 200
        assert client.get(path).get_json()["online"] is False
