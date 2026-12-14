from tests.fixtures import two_column_pdf


def _setup(client, name="zones.pdf"):
    # Unique bytes per test so the duplicate check doesn't return a shared document.
    data = two_column_pdf(pages=1) + f"\n% {name}\n".encode()
    doc = client.post("/api/documents/import", files={"file": (name, data)}).json()
    return doc["id"], _layout(client, doc["id"])


def _layout(client, doc_id):
    return client.get(f"/api/documents/{doc_id}/pages/0/layout").json()


def _zone(layout, prefix):
    return next(z for z in layout["zones"] if z["text"].startswith(prefix))


def _dense(layout):
    return [z["order_index"] for z in layout["zones"]] == sorted(
        z["order_index"] for z in layout["zones"]
    )


def test_toggle_behavior_updates_search(client):
    doc_id, layout = _setup(client, "behavior.pdf")
    beta = _zone(layout, "Beta")
    res = client.patch(f"/api/zones/{beta['id']}", json={"behavior": "IGNORE"})
    assert res.status_code == 200 and res.json()["behavior"] == "IGNORE"
    hits = client.get("/api/search", params={"q": "right"}).json()
    assert all(h["zone_id"] != beta["id"] for h in hits)
    client.patch(f"/api/zones/{beta['id']}", json={"behavior": "SILENT"})
    hits = client.get("/api/search", params={"q": "right"}).json()
    assert any(h["zone_id"] == beta["id"] for h in hits)


def test_merge_and_split_roundtrip(client):
    doc_id, layout = _setup(client, "merge.pdf")
    alpha, beta = _zone(layout, "Alpha"), _zone(layout, "Beta")
    merged = client.post("/api/zones/merge", json={"zone_ids": [beta["id"], alpha["id"]]})
    assert merged.status_code == 200, merged.text
    m = merged.json()
    assert m["id"] == alpha["id"]  # earliest zone in reading order survives
    assert m["text"].startswith("Alpha") and "Beta column" in m["text"]
    assert m["x0"] <= alpha["x0"] and m["x1"] >= beta["x1"]
    assert [w["order_index"] for w in m["words"]] == list(range(len(m["words"])))
    for w in m["words"]:
        assert m["text"][w["char_start"] : w["char_end"]] == w["text"]

    beta_first = next(w for w in m["words"] if w["text"] == "Beta")
    split = client.post(f"/api/zones/{m['id']}/split", json={"at_word_id": beta_first["id"]})
    assert split.status_code == 200, split.text
    first, second = split.json()
    assert first["text"] == alpha["text"]
    assert second["text"] == beta["text"]
    assert second["order_index"] == first["order_index"] + 1
    assert _dense(_layout(client, doc_id))


def test_split_rejects_first_word(client):
    _, layout = _setup(client, "split-bad.pdf")
    alpha = _zone(layout, "Alpha")
    res = client.post(
        f"/api/zones/{alpha['id']}/split", json={"at_word_id": alpha["words"][0]["id"]}
    )
    assert res.status_code == 422


def test_draw_zone_captures_words(client):
    doc_id, layout = _setup(client, "draw.pdf")
    alpha = _zone(layout, "Alpha")
    # Box around the first line of the left column only.
    first_line = [w for w in alpha["words"] if w["line_index"] == 0]
    box = [
        min(w["x0"] for w in first_line) - 2,
        min(w["y0"] for w in first_line) - 2,
        max(w["x1"] for w in first_line) + 2,
        max(w["y1"] for w in first_line) + 2,
    ]
    res = client.post(
        "/api/zones", json={"page_id": layout["page"]["id"], "bbox": box, "behavior": "SILENT"}
    )
    assert res.status_code == 201, res.text
    new = res.json()
    assert new["text"] == " ".join(w["text"] for w in first_line)
    assert new["behavior"] == "SILENT" and new["user_edited"]
    after = _layout(client, doc_id)
    rest = next(z for z in after["zones"] if z["id"] == alpha["id"])
    assert not rest["text"].startswith(first_line[0]["text"] + " " + first_line[1]["text"])
    assert new["order_index"] < rest["order_index"]
    assert _dense(after)


def test_redrawn_heading_keeps_kind(client):
    _, layout = _setup(client, "heading.pdf")
    heading = next(z for z in layout["zones"] if z["kind"] == "heading")
    box = [heading["x0"] - 5, heading["y0"] - 5, heading["x1"] + 5, heading["y1"] + 5]
    new = client.post("/api/zones", json={"page_id": layout["page"]["id"], "bbox": box}).json()
    assert new["kind"] == "heading" and new["heading_level"] == heading["heading_level"]
    assert new["text"] == heading["text"]


def test_resize_moves_words_out_into_new_zone(client):
    doc_id, layout = _setup(client, "resize.pdf")
    alpha = _zone(layout, "Alpha")
    first_line = [w for w in alpha["words"] if w["line_index"] == 0]
    box = [alpha["x0"], alpha["y0"], alpha["x1"], max(w["y1"] for w in first_line) + 1]
    res = client.patch(f"/api/zones/{alpha['id']}", json={"bbox": box})
    assert res.status_code == 200, res.text
    assert res.json()["text"] == " ".join(w["text"] for w in first_line)
    after = _layout(client, doc_id)
    idx = [z["id"] for z in after["zones"]].index(alpha["id"])
    spill = after["zones"][idx + 1]
    assert spill["text"] == alpha["text"][len(res.json()["text"]) + 1 :]


def test_reorder_and_delete(client):
    doc_id, layout = _setup(client, "reorder.pdf")
    ids = [z["id"] for z in layout["zones"]]
    reversed_ids = list(reversed(ids))
    res = client.post(
        "/api/zones/reorder", json={"page_id": layout["page"]["id"], "zone_ids": reversed_ids}
    )
    assert res.status_code == 200, res.text
    assert [z["id"] for z in res.json()] == reversed_ids
    bad = client.post(
        "/api/zones/reorder", json={"page_id": layout["page"]["id"], "zone_ids": ids[:1]}
    )
    assert bad.status_code == 422

    assert client.delete(f"/api/zones/{reversed_ids[0]}").status_code == 204
    after = _layout(client, doc_id)
    assert reversed_ids[0] not in [z["id"] for z in after["zones"]]
    assert [z["order_index"] for z in after["zones"]] == list(range(len(after["zones"])))
    assert client.patch("/api/zones/missing", json={"behavior": "SILENT"}).status_code == 404
