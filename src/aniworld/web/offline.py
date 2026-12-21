"""Package an existing, local episode as an MP4 for offline playback."""

from pathlib import Path
import re
import subprocess
import tempfile
from threading import BoundedSemaphore
from urllib.parse import unquote, urlsplit

from flask import Blueprint, jsonify, request, send_file

from .share import _FILES_PREFIX, _locate

offline_bp = Blueprint("offline", __name__, url_prefix="/api/offline")
_exports = BoundedSemaphore(2)


def segments(playlist):
    lines = playlist.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0].strip() != "#EXTM3U" or "#EXT-X-ENDLIST" not in lines:
        raise ValueError("Die Folge ist noch nicht vollständig vorbereitet.")
    if any(line.startswith(("#EXT-X-KEY", "#EXT-X-MAP", "#EXT-X-BYTERANGE")) for line in lines):
        raise ValueError("Dieses Videoformat kann nicht als MP4 exportiert werden.")
    result = []
    duration = None
    for line in lines:
        name = line.strip()
        match = re.fullmatch(r"#EXTINF:(\d+(?:\.\d+)?),.*", name)
        if match:
            duration = match[1]
        if not name or name.startswith("#"):
            continue
        if duration is None or "/" in name or "\\" in name or not name.endswith(".ts"):
            raise ValueError("Die Wiedergabeliste enthält ein nicht unterstütztes Segment.")
        path = (playlist.parent / name).resolve()
        if path.parent != playlist.parent or not path.is_file():
            raise ValueError("Ein Videosegment fehlt.")
        result.append((path, duration))
        duration = None
    if not result:
        raise ValueError("Die Wiedergabeliste ist leer.")
    return result


@offline_bp.post("/file")
def export_file():
    data = request.get_json(silent=True)
    raw = data.get("path") if isinstance(data, dict) else None
    if not isinstance(raw, str) or not raw.startswith(_FILES_PREFIX):
        return jsonify(error="Ungültiger Episodenpfad."), 400
    path = urlsplit(raw).path
    if not path.startswith(_FILES_PREFIX) or not path.endswith(".m3u8"):
        return jsonify(error="Ungültiger Episodenpfad."), 400
    playlist = _locate(unquote(path[len(_FILES_PREFIX):]))
    if playlist is None:
        return jsonify(error="Folge wurde auf dem Server nicht gefunden."), 404
    if not _exports.acquire(blocking=False):
        return jsonify(error="Der Server bereitet bereits zwei Downloads vor. Versuche es gleich erneut."), 503
    scratch = None
    try:
        parts = segments(playlist)
        scratch = tempfile.TemporaryDirectory(prefix="redstream-offline-")
        folder = Path(scratch.name)
        # Generate the input ourselves. Only local, validated TS files enter ffmpeg.
        manifest = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:30"]
        for index, (part, duration) in enumerate(parts):
            name = f"segment-{index}.ts"
            (folder / name).symlink_to(part)
            manifest.extend([f"#EXTINF:{duration},", name])
        manifest.append("#EXT-X-ENDLIST")
        source = folder / "local.m3u8"
        source.write_text("\n".join(manifest) + "\n", encoding="utf-8")
        output = folder / "episode.mp4"
        subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file",
             "-i", str(source), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy",
             "-c:a", "aac", "-movflags", "+faststart", str(output)],
            check=True, timeout=180, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        media = output.open("rb")
        try:
            response = send_file(media, mimetype="video/mp4", conditional=False)
            response.content_length = output.stat().st_size
        except Exception:
            media.close()
            raise
        response.headers["Cache-Control"] = "private, no-store"
        return response
    except ValueError as error:
        return jsonify(error=str(error)), 422
    except (OSError, subprocess.SubprocessError):
        return jsonify(error="Die Folge konnte nicht für Offline-Wiedergabe vorbereitet werden."), 502
    finally:
        if scratch is not None:
            scratch.cleanup()
        _exports.release()
