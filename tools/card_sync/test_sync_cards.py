#!/usr/bin/env python3
"""Unit- и интеграционные тесты для tools/card_sync/sync_cards.py."""

from __future__ import annotations

import http.server
import json
import socketserver
import tempfile
import threading
import unittest
from pathlib import Path

import sync_cards

# Валидный минимальный 1x1 PNG
TINY_PNG = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
    b"\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


class _FlakyImageHandler(http.server.BaseHTTPRequestHandler):
    request_counts = {"/ok.png": 0, "/flaky.png": 0, "/broken.png": 0}

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/ok.png":
            self.request_counts["/ok.png"] += 1
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.end_headers()
            self.wfile.write(TINY_PNG)
            return

        if self.path == "/flaky.png":
            self.request_counts["/flaky.png"] += 1
            if self.request_counts["/flaky.png"] == 1:
                self.send_response(503)
                self.end_headers()
                self.wfile.write(b"Temporary unavailable")
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.end_headers()
            self.wfile.write(TINY_PNG)
            return

        self.request_counts["/broken.png"] += 1
        self.send_response(404)
        self.end_headers()
        self.wfile.write(b"<html>Not Found</html>")


class SyncCardsTests(unittest.TestCase):
    def test_converts_ea_futgg_futbin_and_assigns_tiers(self) -> None:
        sample_path = Path(__file__).resolve().parent / "sample_input.json"
        config_path = Path(__file__).resolve().parent / "tier_config.json"

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            out_path = tmp_dir / "cards_db.json"
            cards_dir = tmp_dir / "cards"

            stats = sync_cards.sync_cards(
                input_paths=[sample_path],
                config_path=config_path,
                output_path=out_path,
                cards_dir=cards_dir,
                skip_images=True,
            )

            self.assertEqual(stats["convertedCards"], 6)
            cards = json.loads(out_path.read_text(encoding="utf-8"))
            by_id = {c["id"]: c for c in cards}

            # EA Ratings API: Mbappé -> ST/LW (CF дедуплицируется в ST), 1.85M -> 15 PTS
            mbappe = by_id["231747"]
            self.assertEqual(mbappe["name"], "Kylian Mbappé")
            self.assertEqual(mbappe["positions"], ["ST", "LW"])
            self.assertEqual(mbappe["cardType"], "STANDARD")
            self.assertEqual(mbappe["tierCost"], 15)

            # FUT.GG: Bellingham TOTY -> PROMO, basePlayerId = 252371, PS price 3.4M -> 15 PTS
            jude = by_id["50583254"]
            self.assertEqual(jude["basePlayerId"], "252371")
            self.assertEqual(jude["cardType"], "PROMO")
            self.assertEqual(jude["coinPrice"], 3400000)
            self.assertEqual(jude["tierCost"], 15)

            # FUTBIN: Zidane Icon -> ICON, clubId='icon', leagueId='icons', 4.5M -> 15 PTS
            zidane = by_id["icon_zidane_94"]
            self.assertEqual(zidane["cardType"], "ICON")
            self.assertEqual(zidane["clubId"], "icon")
            self.assertEqual(zidane["leagueId"], "icons")
            self.assertEqual(zidane["positions"], ["CAM", "CM"])
            self.assertEqual(zidane["tierCost"], 15)

            # FUTBIN: Lúcio Hero -> HERO, clubId='hero_bundesliga', 950K -> 12 PTS
            lucio = by_id["hero_lucio_92"]
            self.assertEqual(lucio["cardType"], "HERO")
            self.assertEqual(lucio["clubId"], "hero_bundesliga")
            self.assertEqual(lucio["leagueId"], "bundesliga")
            self.assertEqual(lucio["tierCost"], 12)

            # Legacy позиция LWB -> LB, цена 7800 -> 1 PT
            robinson = by_id["lb-robinson-83"]
            self.assertEqual(robinson["positions"], ["LB"])
            self.assertEqual(robinson["tierCost"], 1)

            # Переключение в режим тирирования строго по OVR (88+ -> 15, 86-87 -> 12, 84-85 -> 10, 81-83 -> 5, 78-80 -> 3, 75-77 -> 1)
            out_ovr = tmp_dir / "cards_ovr.json"
            sync_cards.sync_cards(
                input_paths=[sample_path],
                config_path=config_path,
                output_path=out_ovr,
                cards_dir=cards_dir,
                tier_mode="ovr",
                skip_images=True,
            )
            ovr_cards = {c["id"]: c for c in json.loads(out_ovr.read_text(encoding="utf-8"))}
            self.assertEqual(ovr_cards["231747"]["tierCost"], 15)  # 92 OVR -> 15 PTS
            self.assertEqual(ovr_cards["gk-raya-86"]["tierCost"], 12)  # 86 OVR -> 12 PTS
            self.assertEqual(ovr_cards["lb-robinson-83"]["tierCost"], 5)  # 83 OVR -> 5 PTS

    def test_downloads_images_retries_and_skips_existing_cache(self) -> None:
        _FlakyImageHandler.request_counts = {"/ok.png": 0, "/flaky.png": 0, "/broken.png": 0}
        httpd = socketserver.TCPServer(("127.0.0.1", 0), _FlakyImageHandler)
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                tmp_dir = Path(tmp)
                input_json = tmp_dir / "input.json"
                config_json = tmp_dir / "tier_config.json"
                output_json = tmp_dir / "cards_db.json"
                cards_dir = tmp_dir / "cards"

                input_json.write_text(
                    json.dumps(
                        [
                            {
                                "id": "p-ok",
                                "name": "Player OK",
                                "ovr": 90,
                                "position": "ST",
                                "coinPrice": 700000,
                                "imageUrl": f"http://127.0.0.1:{port}/ok.png",
                            },
                            {
                                "id": "p-flaky",
                                "name": "Player Flaky",
                                "ovr": 88,
                                "position": "CB",
                                "coinPrice": 300000,
                                "imageUrl": f"http://127.0.0.1:{port}/flaky.png",
                            },
                            {
                                "id": "p-broken",
                                "name": "Player Broken",
                                "ovr": 85,
                                "position": "GK",
                                "coinPrice": 20000,
                                "imageUrl": f"http://127.0.0.1:{port}/broken.png",
                            },
                        ]
                    ),
                    encoding="utf-8",
                )

                base_cfg = json.loads(
                    (Path(__file__).resolve().parent / "tier_config.json").read_text(encoding="utf-8")
                )
                base_cfg["download"]["retryBackoffSeconds"] = 0.05
                base_cfg["download"]["maxRetries"] = 2
                config_json.write_text(json.dumps(base_cfg), encoding="utf-8")

                # Первый прогон: ok.png скачан с 1-й попытки, flaky.png со 2-й (retry!), broken.png пропущен без imageUrl
                stats1 = sync_cards.sync_cards(
                    input_paths=[input_json],
                    config_path=config_json,
                    output_path=output_json,
                    cards_dir=cards_dir,
                    workers=2,
                )
                self.assertEqual(stats1["imagesDownloaded"], 2)
                self.assertEqual(stats1["imagesFailed"], 1)
                self.assertTrue((cards_dir / "p-ok.png").exists())
                self.assertTrue((cards_dir / "p-flaky.png").exists())
                self.assertFalse((cards_dir / "p-broken.png").exists())

                saved = {c["id"]: c for c in json.loads(output_json.read_text(encoding="utf-8"))}
                self.assertEqual(saved["p-ok"]["imageUrl"], "/cards/p-ok.png")
                self.assertEqual(saved["p-flaky"]["imageUrl"], "/cards/p-flaky.png")
                self.assertNotIn("imageUrl", saved["p-broken"])

                # Повторный прогон: ok.png и flaky.png берутся из локального кэша (без повторных HTTP-запросов!)
                prev_ok_hits = _FlakyImageHandler.request_counts["/ok.png"]
                prev_flaky_hits = _FlakyImageHandler.request_counts["/flaky.png"]
                stats2 = sync_cards.sync_cards(
                    input_paths=[input_json],
                    config_path=config_json,
                    output_path=output_json,
                    cards_dir=cards_dir,
                    workers=2,
                )
                self.assertEqual(stats2["imagesSkipped"], 2)
                self.assertEqual(stats2["imagesDownloaded"], 0)
                self.assertEqual(_FlakyImageHandler.request_counts["/ok.png"], prev_ok_hits)
                self.assertEqual(_FlakyImageHandler.request_counts["/flaky.png"], prev_flaky_hits)
        finally:
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
