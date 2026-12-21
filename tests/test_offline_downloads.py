from pathlib import Path
import shutil
import subprocess

import pytest

from aniworld.web import offline
from aniworld.web.app import create_app


def test_rejects_remote_segments(tmp_path):
    playlist = tmp_path / "test.m3u8"
    playlist.write_text("#EXTM3U\n#EXTINF:5,\nhttps://example.com/1.ts\n#EXT-X-ENDLIST\n")
    with pytest.raises(ValueError):
        offline.segments(playlist)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg is required for the MP4 export")
def test_exports_complete_local_episode(tmp_path, monkeypatch):
    playlist = tmp_path / "Episode with spaces.m3u8"
    subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
         "color=black:s=64x64:r=10:d=1", "-c:v", "libx264", "-f", "hls", str(playlist)],
        check=True, timeout=15,
    )
    monkeypatch.setattr(offline, "_locate", lambda rel_path: tmp_path / Path(rel_path).name)
    app = create_app()
    with app.test_client() as client:
        with client.post("/api/offline/file", json={"path": "/api/stream/files/Episode%20with%20spaces.m3u8"}) as response:
            assert response.status_code == 200
            assert response.content_type == "video/mp4"
            assert response.data[4:8] == b"ftyp"
            assert response.content_length == len(response.data)
